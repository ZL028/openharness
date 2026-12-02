import { join } from 'node:path'
import {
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
import { loadMcpConfig, McpManager, type McpServerConfig, type McpServerStatus } from '@openharness/mcp'
import { builtinTools, detectShell, JobManager } from '@openharness/tools'
import { harnessHome, type RunConfig } from './config.ts'
import { ModelRegistry, type ModelSelection } from './models.ts'
import { readSettings } from './settings.ts'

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
  /** Skip MCP servers (tests). */
  mcp?: boolean
}

export interface Runtime {
  agent: Agent
  session: Session
  permissions: PermissionGate
  resumed: boolean
  mcp: { status: McpServerStatus[]; errors: string[] }
  selection: ModelSelection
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
    session = Session.create({ cwd: config.cwd, store })
  }
  // A resumed session keeps its original working directory and prompt date, so the cached prefix still matches.
  const cwd = session.meta.cwd

  const logged = session.events.findLast((e) => e.type === 'model_switch')
  const selection: ModelSelection =
    options.selection ??
    (logged?.type === 'model_switch'
      ? { provider: logged.provider, model: logged.model, thinking: logged.thinking, effort: logged.effort ?? config.effort, ...(logged.fast ? { fast: true } : {}) }
      : resumed
        ? { provider: config.provider, model: config.model, thinking: config.thinking, effort: config.effort }
        : registry.defaultSelection(config.modelOverride))
  const provider = options.provider ?? registry.create(selection, options.onRetry)
  const compactAt = (sel: ModelSelection) => config.compactThreshold ?? Math.round(registry.contextWindow(sel) * 0.8)
  if (!resumed) session.append({ type: 'model_switch', provider: selection.provider, model: selection.model, thinking: selection.thinking, effort: selection.effort, ...(selection.fast ? { fast: true } : {}) })

  const mcpConfig = options.mcp === false ? { servers: {}, files: [], errors: [] } : loadMcpConfig({ home: harnessHome(), cwd })
  if (config.browser && !mcpConfig.servers.browser) mcpConfig.servers.browser = BROWSER_SERVER
  const mcp = await McpManager.connect(mcpConfig.servers, { cwd })

  const desktop = config.desktop && process.platform === 'win32' ? new DesktopHelper() : undefined
  const shell = detectShell()
  const jobs = new JobManager()
  const baseTools: ToolDefinition[] = [...builtinTools(shell, { jobs }), ...(desktop ? desktopTools(desktop) : []), ...mcp.tools()]
  const tools: ToolDefinition[] = [...baseTools, createRunCodeTool(baseTools.map((t) => t.name))]
  const systemPrompt = buildSystemPrompt({
    cwd,
    platform: process.platform,
    shellTool: `${shell.toolName} (${shell.executable})`,
    toolNames: tools.map((t) => t.name),
    date: session.meta.createdAt.slice(0, 10),
    projectInstructions: loadProjectInstructions(cwd, harnessHome()),
  })
  // The permission mode is part of the session: a resumed session keeps the mode it last had.
  const loggedMode = session.events.findLast((e) => e.type === 'permission_mode')
  const permissions = new PermissionGate({
    mode: loggedMode?.type === 'permission_mode' ? loggedMode.mode : config.mode,
    policy: config.approval,
    cwd,
    trustAll: () => readSettings().fullAccessNoConfirm,
    ...(options.approvalHandler ? { handler: options.approvalHandler } : {}),
  })
  if (!loggedMode) session.append({ type: 'permission_mode', mode: permissions.mode })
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
    compaction: { autoThresholdTokens: compactAt(selection) },
    ...(options.interaction ? { interaction: options.interaction } : {}),
    ...(options.onEvent ? { onEvent: options.onEvent } : {}),
  })
  jobs.onExit = (job) =>
    agent.notify(`Background job ${job.id} (${job.command}) exited with code ${job.exitCode ?? 'unknown'}. Use job_output to read its remaining output.`)
  return {
    agent,
    session,
    permissions,
    resumed,
    mcp: { status: mcp.status(), errors: mcpConfig.errors },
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
