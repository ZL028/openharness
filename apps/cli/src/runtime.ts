import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  CheckpointStore,
  Agent,
  buildSystemPrompt,
  createRunCodeTool,
  JsonlSessionStore,
  loadProjectInstructions,
  PermissionGate,
  Session,
  type AgentEvent,
  type ApprovalHandler,
  type Interaction,
  type PermissionMode,
  type ToolDefinition,
} from '@openharness/core'
import type { ModelProvider } from '@openharness/llm'
import { DesktopHelper, desktopTools } from '@openharness/desktop'
import { connectorTools, ConnectorStore, loadMcpConfig, McpManager, type McpServerConfig, type McpServerStatus } from '@openharness/mcp'
import { builtinTools, detectShell, JobManager } from '@openharness/tools'
import { harnessHome, type RunConfig } from './config.ts'
import { ModelRegistry, type ModelSelection } from './models.ts'
import { readSettings } from './settings.ts'
import { lifeTools, locationTools, type Notify, safetyTools, ScheduleStore, scheduleTools, SkillLibrary, skillTools, webTools } from '@openharness/assistant'
import { embedPending, embedQuery, memoryTools, MemoryStore, recallNote } from '@openharness/memory'

export interface RuntimeOptions {
  config: RunConfig
  resume?: string
  continueLatest?: boolean
  approvalHandler?: ApprovalHandler
  interaction?: Interaction
  onEvent?: (event: AgentEvent) => void
  onRetry?: (info: { attempt: number; delayMs: number; error: unknown }) => void
  /** Injected for tests; otherwise created from the model selection. */
  provider?: ModelProvider
  /** Model for a new session (defaults to the saved default / configuration). */
  selection?: ModelSelection
  registry?: ModelRegistry
  /** New sessions only: assistant (personal tasks, private folder, no shell) or engineering. */
  profile?: 'engineering' | 'assistant'
  /** New sessions only: keep this session out of long-term memory. */
  incognito?: boolean
  /** New sessions only: a segment of the assistant's main conversation, continuing `previous`. */
  thread?: 'main'
  previous?: string
  /** Long-term memory store (defaults to ~/.openharness/memory.db; tests pass their own or null). */
  memory?: MemoryStore | null
  /** Skip MCP servers (tests). */
  mcp?: boolean
  /** Desktop notifications from notify_user (the web hub broadcasts them). */
  notify?: Notify
}

export interface Runtime {
  agent: Agent
  session: Session
  /** File snapshots taken before each turn's first write of a file. */
  checkpoints: CheckpointStore
  permissions: PermissionGate
  resumed: boolean
  mcp: { status: McpServerStatus[]; errors: string[] }
  selection: ModelSelection
  profile: 'engineering' | 'assistant'
  /** Memory store used by this session, or null when memory is off for it (incognito / disabled). */
  memory: MemoryStore | null
  /** Switches the session's model from the next request on (logged as model_switch). */
  switchModel(selection: ModelSelection): void
  /** Changes the permission mode and logs it, so it survives resume. */
  setMode(mode: PermissionMode): void
  close(): Promise<void>
}

export function modelRegistry(config: RunConfig): ModelRegistry {
  return new ModelRegistry({ provider: config.provider, model: config.model, thinking: config.thinking, effort: config.effort })
}

/** Built-in browser control through the Playwright MCP server; Windows uses the preinstalled Edge. */
export const BROWSER_SERVER: McpServerConfig = {
  command: 'npx',
  args: ['-y', '@playwright/mcp@0.0.86', '--browser', process.platform === 'win32' ? 'msedge' : 'chrome'],
  startupTimeout: 180_000,
}

export function sessionStore(): JsonlSessionStore {
  return new JsonlSessionStore(join(harnessHome(), 'sessions'))
}

const memoryStores = new Map<string, MemoryStore>()

/** One shared store per memory.db path (SQLite connection reused across sessions). */
export function memoryStore(): MemoryStore {
  const path = join(harnessHome(), 'memory.db')
  let store = memoryStores.get(path)
  if (!store) {
    store = new MemoryStore(path)
    memoryStores.set(path, store)
  }
  return store
}

/** Current local date and time, so relative dates (tomorrow, this weekend) are resolved correctly. */
export function nowNote(date = new Date()): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const offset = -date.getTimezoneOffset() / 60
  const local = date.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'long', hour: '2-digit', minute: '2-digit', hour12: false })
  return `Current local time: ${local} (${zone}, UTC${offset >= 0 ? '+' : ''}${offset}). Resolve relative dates like today/tomorrow/this weekend from this.`
}

/** The assistant's private working folder (assistant-mode sessions are not tied to a project). */
export function assistantHome(): string {
  const dir = join(harnessHome(), 'assistant')
  mkdirSync(dir, { recursive: true })
  return dir
}

export async function createRuntime(options: RuntimeOptions): Promise<Runtime> {
  const { config } = options
  const registry = options.registry ?? modelRegistry(config)
  const store = sessionStore()
  let session: Session
  let resumed = false
  if (options.resume) {
    session = Session.load(store, options.resume)
    resumed = true
  } else if (options.continueLatest) {
    const latest = store.list().find((s) => s.cwd.toLowerCase() === config.cwd.toLowerCase())
    if (!latest) throw new Error(`没有找到目录 ${config.cwd} 下的历史会话`)
    session = Session.load(store, latest.id)
    resumed = true
  } else {
    const profile = options.profile ?? 'engineering'
    session = Session.create({ cwd: profile === 'assistant' ? assistantHome() : config.cwd, store, profile, ...(options.incognito ? { incognito: true } : {}), ...(options.thread ? { thread: options.thread } : {}), ...(options.previous ? { previous: options.previous } : {}) })
  }
  const profile = session.meta.profile ?? 'engineering'
  const memory = options.memory === null || session.meta.incognito || !readSettings().memoryEnabled ? null : (options.memory ?? memoryStore())
  const project = profile === 'engineering' ? session.meta.cwd : null
  // A resumed session keeps its original working directory and prompt date, so the cached prefix still matches.
  const cwd = session.meta.cwd

  const logged = session.events.findLast((e) => e.type === 'model_switch')
  const selection: ModelSelection =
    options.selection ??
    (logged?.type === 'model_switch'
      ? { provider: logged.provider, model: logged.model, thinking: logged.thinking, effort: logged.effort ?? config.effort, ...(logged.fast ? { fast: true } : {}) }
      : resumed
        ? { provider: config.provider, model: config.model, thinking: config.thinking, effort: config.effort }
        : assistantDefault(registry.defaultSelection(config.modelOverride), profile, registry))
  const provider = options.provider ?? registry.create(selection, options.onRetry)
  const compactAt = (sel: ModelSelection) => config.compactThreshold ?? Math.round(registry.contextWindow(sel) * 0.8)
  if (!resumed) session.append({ type: 'model_switch', provider: selection.provider, model: selection.model, thinking: selection.thinking, effort: selection.effort, ...(selection.fast ? { fast: true } : {}) })

  const mcpConfig = options.mcp === false ? { servers: {}, files: [], errors: [] } : loadMcpConfig({ home: harnessHome(), cwd })
  // Assistant sessions always get the browser, with a persistent profile so the user's logins (OTA sites, coupons) survive.
  if ((config.browser || profile === 'assistant') && !mcpConfig.servers.browser) {
    mcpConfig.servers.browser = { ...BROWSER_SERVER, args: [...('args' in BROWSER_SERVER ? (BROWSER_SERVER.args ?? []) : []), '--user-data-dir', join(harnessHome(), 'browser-profile')] } as McpServerConfig
  }
  const mcp = await McpManager.connect(mcpConfig.servers, { cwd })

  const desktop = config.desktop && process.platform === 'win32' ? new DesktopHelper() : undefined
  const shell = detectShell()
  const jobs = new JobManager()
  // Assistant sessions get no shell (and so no background jobs); the file tools stay in their private folder.
  const builtin = builtinTools(shell, { jobs }).filter((t) => profile === 'engineering' || (t.name !== shell.toolName && !t.name.startsWith('job_')))
  const memoryToolset = memory ? memoryTools(memory, { project, enabled: () => readSettings().memoryEnabled }) : []
  const web = [...webTools({ searchKey: () => registry.searchKey() }), ...safetyTools(), ...connectorTools(new ConnectorStore(harnessHome()))]
  const skillDir = join(harnessHome(), 'skills')
  const life = profile === 'assistant' ? [...lifeTools({ checklistDir: skillDir }), ...locationTools(), ...skillTools(new SkillLibrary(skillDir)), ...scheduleTools(new ScheduleStore(join(harnessHome(), 'schedules.json')), options.notify ?? (() => undefined))] : []
  const baseTools: ToolDefinition[] = [...builtin, ...web, ...life, ...memoryToolset, ...(desktop ? desktopTools(desktop) : []), ...mcp.tools()]
  const tools: ToolDefinition[] = [...baseTools, createRunCodeTool(baseTools.map((t) => t.name))]
  const systemPrompt = buildSystemPrompt({
    cwd,
    platform: process.platform,
    shellTool: `${shell.toolName} (${shell.executable})`,
    toolNames: tools.map((t) => t.name),
    date: session.meta.createdAt.slice(0, 10),
    projectInstructions: loadProjectInstructions(cwd, harnessHome()),
    profile,
  })
  const shownMemories = new Set<number>()
  // The permission mode is part of the session: a resumed session keeps the mode it last had.
  const loggedMode = session.events.findLast((e) => e.type === 'permission_mode')
  const permissions = new PermissionGate({
    mode: loggedMode?.type === 'permission_mode' ? loggedMode.mode : config.mode,
    policy: config.approval,
    cwd,
    trustAll: () => readSettings().fullAccessNoConfirm,
    spendLimit: () => readSettings().spendLimit,
    ...(options.approvalHandler ? { handler: options.approvalHandler } : {}),
  })
  if (!loggedMode) session.append({ type: 'permission_mode', mode: permissions.mode })
  const checkpoints = new CheckpointStore(join(harnessHome(), 'checkpoints', session.id))
  const agent = new Agent({
    provider,
    model: selection.model,
    effort: selection.effort,
    thinking: selection.thinking,
    ...(selection.fast ? { fast: true } : {}),
    session,
    cwd,
    systemPrompt,
    tools,
    permissions,
    spillDir: join(harnessHome(), 'spill', session.id),
    beforeWrite: (paths, turn) => checkpoints.snapshot(turn, paths),
    compaction: { autoThresholdTokens: compactAt(selection) },
    recall: async ({ text, first }: { text: string; first: boolean }) => {
      let recalled: string | undefined
      if (memory && readSettings().memoryEnabled) {
        const models = join(harnessHome(), 'models')
        void embedPending(memory, models)
        recalled = recallNote(memory, {
          text,
          project,
          first,
          shown: shownMemories,
          vector: await embedQuery(text, models),
          // Both modes share one memory; each leans on the categories that matter to it.
          prefer: profile === 'assistant' ? ['basic', 'life', 'people'] : ['basic', 'tech', 'project'],
          getToKnow: session.meta.thread === 'main',
        })
      }
      return [nowNote(), recalled].filter(Boolean).join('\n\n')
    },
    ...(options.interaction ? { interaction: options.interaction } : {}),
    ...(options.onEvent ? { onEvent: options.onEvent } : {}),
  })
  jobs.onExit = (job) =>
    agent.notify(`Background job ${job.id} (${job.command}) exited with code ${job.exitCode ?? 'unknown'}. Use job_output to read its remaining output.`)
  return {
    agent,
    session,
    checkpoints,
    permissions,
    resumed,
    mcp: { status: mcp.status(), errors: mcpConfig.errors },
    profile,
    memory,
    get selection() {
      const last = session.events.findLast((e) => e.type === 'model_switch')
      return last?.type === 'model_switch' ? { provider: last.provider, model: last.model, thinking: last.thinking, effort: last.effort ?? config.effort, ...(last.fast ? { fast: true } : {}) } : selection
    },
    setMode(mode) {
      if (permissions.mode === mode) return
      permissions.mode = mode
      session.append({ type: 'permission_mode', mode })
    },
    switchModel(next) {
      agent.setModel({ providerId: next.provider, provider: registry.create(next, options.onRetry), model: next.model, thinking: next.thinking, effort: next.effort, fast: next.fast ?? false, compactAt: compactAt(next) })
    },
    async close() {
      jobs.dispose()
      desktop?.dispose()
      await mcp.close()
    },
  }
}

/**
 * Assistant sessions favour quick answers: unless the user picked a model for this conversation, the
 * default reasoning effort is lowered to the model's lightest thinking level. The picker can raise it.
 */
function assistantDefault(selection: ModelSelection, profile: string, registry: ModelRegistry): ModelSelection {
  if (profile !== 'assistant' || !selection.thinking) return selection
  const efforts = registry.capabilities(selection).efforts
  const light = efforts.find((e) => e === 'low') ?? efforts[0]
  return light && efforts.indexOf(light) < efforts.indexOf(selection.effort) ? { ...selection, effort: light } : selection
}