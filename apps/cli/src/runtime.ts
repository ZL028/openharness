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
  type ToolDefinition,
} from '@openharness/core'
import { DeepSeekProvider, withRetry, type ModelProvider } from '@openharness/llm'
import { DesktopHelper, desktopTools } from '@openharness/desktop'
import { loadMcpConfig, McpManager, type McpServerConfig, type McpServerStatus } from '@openharness/mcp'
import { builtinTools, detectShell, JobManager } from '@openharness/tools'
import { harnessHome, type RunConfig } from './config.ts'

export interface RuntimeOptions {
  config: RunConfig
  resume?: string
  continueLatest?: boolean
  approvalHandler?: ApprovalHandler
  interaction?: Interaction
  onEvent?: (event: AgentEvent) => void
  onRetry?: (info: { attempt: number; delayMs: number; error: unknown }) => void
  /** Injected for tests; defaults to DeepSeek. */
  provider?: ModelProvider
  /** Skip MCP servers (tests). */
  mcp?: boolean
}

export interface Runtime {
  agent: Agent
  session: Session
  permissions: PermissionGate
  resumed: boolean
  mcp: { status: McpServerStatus[]; errors: string[] }
  close(): Promise<void>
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
  let provider = options.provider
  if (!provider) {
    if (!config.apiKey) throw new Error('缺少 DEEPSEEK_API_KEY：请在环境变量、~/.openharness/.env 或当前目录的 .env 中设置')
    provider = withRetry(
      new DeepSeekProvider({ apiKey: config.apiKey, ...(config.baseURL ? { baseURL: config.baseURL } : {}) }),
      options.onRetry ? { onRetry: options.onRetry } : {},
    )
  }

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
  const permissions = new PermissionGate({
    mode: config.mode,
    policy: config.approval,
    cwd,
    ...(options.approvalHandler ? { handler: options.approvalHandler } : {}),
  })
  const agent = new Agent({
    provider,
    model: config.model,
    effort: config.effort,
    thinking: config.thinking,
    session,
    cwd,
    systemPrompt,
    tools,
    permissions,
    spillDir: join(harnessHome(), 'spill', session.id),
    compaction: { autoThresholdTokens: config.compactThreshold },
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
    async close() {
      jobs.dispose()
      desktop?.dispose()
      await mcp.close()
    },
  }
}
