#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { styleText } from 'node:util'
import { costWithoutCache, estimateCostUsd, sessionStats, type PermissionMode } from '@openharness/core'
import { loadMcpConfig, McpManager } from '@openharness/mcp'
import { Command } from 'commander'
import { harnessHome, loadEnvFiles, resolveConfig, type CliOptions, type RunConfig } from './config.ts'
import { askLine, createTerminalApprover, createTerminalInteraction } from './interaction.ts'
import { formatUsage, TerminalRenderer } from './render.ts'
import { createRuntime, sessionStore, type Runtime } from './runtime.ts'
import { startWebServer } from './web/server.ts'

interface SessionOptions extends CliOptions {
  resume?: string
  continue?: boolean
}

const CHAT_HELP = `命令：
  /plan            进入计划模式（只调研，计划经你批准后再执行）
  /plan off        退出计划模式
  /goal <目标>     长期目标：自动多轮推进直到完成
  /mode <模式>     切换权限模式：read-only | workspace-write | full-access
  /compact [重点]  压缩上下文
  /help            显示帮助
  /exit            退出`

loadEnvFiles()

const program = new Command()
  .name('openharness')
  .description('OpenHarness — a general-purpose agent that works on your computer, powered by DeepSeek')
  .version('0.1.0')

function withRunOptions(command: Command): Command {
  return command
    .option('-C, --cwd <dir>', '工作目录（默认当前目录）')
    .option('--provider <id>', '模型服务商：deepseek | openai | anthropic | gemini | qwen | moonshot | zhipu | doubao | ollama …（默认 deepseek，或界面中保存的默认值）')
  .option('-m, --model <model>', '模型（默认 deepseek-flash）')
    .option('-e, --effort <effort>', '思考强度：low | high | max（默认 high）')
    .option('--no-thinking', '关闭思考模式')
    .option('--mode <mode>', '权限模式：read-only | workspace-write | full-access（默认 workspace-write）')
    .option('--approval <policy>', '审批策略：ask | never（交互终端默认 ask，否则 never）')
    .option('--plan', '以计划模式开始：先调研并提交计划，批准后再执行')
    .option('--browser', '启用浏览器操作（Playwright MCP，Windows 上使用 Edge）')
    .option('--desktop', '启用 Windows 桌面操作（UI 自动化、键鼠、截图）')
    .option('--hide-thinking', '不显示思考过程')
    .option('-r, --resume <id>', '恢复指定会话')
    .option('-c, --continue', '继续当前目录下最近的会话')
}

withRunOptions(program.command('run'))
  .description('无界面执行一个任务，完成后退出')
  .argument('[prompt...]', '任务描述；省略时从标准输入读取')
  .option('--goal', '把任务当作长期目标：自动多轮推进，直到模型确认完成或受阻')
  .option('--max-rounds <n>', '目标模式的最多轮数（默认 10）', '10')
  .action(async (parts: string[], options: SessionOptions & { goal?: boolean; maxRounds: string }) => {
    const prompt = parts.join(' ').trim() || (process.stdin.isTTY ? '' : (await readStdin()).trim())
    if (!prompt) throw new Error('请提供任务描述，例如：openharness run "列出当前目录的文件"')
    const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY)
    const config = resolveConfig(options, interactive)
    const { runtime, renderer, setController } = await start(config, options, interactive)
    const controller = new AbortController()
    setController(controller)
    try {
      if (options.goal) {
        const result = await runtime.agent.runGoal(prompt, { maxRounds: Number(options.maxRounds) || 10, signal: controller.signal })
        renderer.notice(styleText('gray', `目标结束：${result.status} · ${result.rounds} 轮 · ${formatUsage(result.usage)}`))
        process.exitCode = result.status === 'complete' ? 0 : 1
      } else {
        const result = await runtime.agent.runTurn(prompt, { signal: controller.signal })
        process.exitCode = result.reason === 'completed' ? 0 : 1
      }
    } finally {
      await runtime.close()
    }
    renderer.notice(styleText('gray', `会话 ${runtime.session.id} · 继续对话：openharness run -r ${runtime.session.id} "..."`))
  })

withRunOptions(program.command('chat'))
  .description('交互式多轮对话（输入 /help 查看命令）')
  .action(async (options: SessionOptions) => {
    if (!process.stdin.isTTY) throw new Error('chat 需要交互式终端；非交互场景请使用 run')
    const config = resolveConfig(options, true)
    const { runtime, renderer, setController } = await start(config, options, true)
    renderer.notice(styleText('gray', '输入任务开始对话，/help 查看命令；执行中按 Ctrl+C 取消本轮，空闲时按 Ctrl+C 退出。'))
    try {
      for (;;) {
        const line = await askLine(styleText(runtime.agent.planMode ? 'magenta' : 'green', runtime.agent.planMode ? '计划 › ' : '› '), new AbortController().signal).catch(() => null)
        if (line === null) break
        const text = line.trim()
        if (!text) continue
        if (text === '/exit' || text === '/quit') break
        if (text.startsWith('/')) {
          await slashCommand(text, runtime, renderer, setController)
          continue
        }
        const controller = new AbortController()
        setController(controller)
        await runtime.agent.runTurn(text, { signal: controller.signal })
        setController(undefined)
      }
    } finally {
      await runtime.close()
    }
    renderer.notice(styleText('gray', `会话 ${runtime.session.id} 已保存`))
  })

program
  .command('sessions')
  .description('列出最近的会话')
  .option('-n, --limit <n>', '显示数量', '20')
  .action((options: { limit: string }) => {
    const sessions = sessionStore().list().slice(0, Number(options.limit) || 20)
    if (sessions.length === 0) return console.log('还没有会话。')
    for (const s of sessions) {
      console.log(`${styleText('cyan', s.id)}  ${styleText('gray', new Date(s.updatedAt).toLocaleString('zh-CN', { hour12: false }))}  ${s.title || '(无标题)'}`)
      console.log(styleText('gray', `    ${s.cwd}`))
    }
  })

program
  .command('stats')
  .description('会话统计：轮次、token、缓存命中率、估算费用、工具调用与审批')
  .argument('[sessionId]', '会话 ID（默认最近一次会话）')
  .option('--all', '汇总全部会话')
  .action((sessionId: string | undefined, options: { all?: boolean }) => {
    const store = sessionStore()
    const ids = options.all ? store.list().map((s) => s.id) : [sessionId ?? store.list()[0]?.id].filter((id): id is string => Boolean(id))
    if (ids.length === 0) return console.log('还没有会话。')
    const events = ids.flatMap((id) => store.load(id))
    const stats = sessionStats(events)
    const tools = Object.entries(stats.byTool).toSorted(([, a], [, b]) => b.calls - a.calls)
    const lines = [
      styleText('bold', options.all ? `全部会话（${ids.length} 个）` : `会话 ${ids[0]}`),
      `轮次 ${stats.turns} · 模型请求 ${stats.steps} · 模型耗时 ${(stats.modelMs / 1000).toFixed(1)}s · 压缩 ${stats.compactions} 次 · 模型错误 ${stats.modelErrors} 次`,
      formatUsage(stats.usage),
      `估算费用（deepseek-flash 高峰价）$${estimateCostUsd(stats.usage).toFixed(4)}，若无缓存为 $${costWithoutCache(stats.usage).toFixed(4)}`,
      `工具调用 ${stats.toolCalls} 次，失败 ${stats.toolErrors} 次（${stats.toolCalls ? Math.round((stats.toolErrors / stats.toolCalls) * 100) : 0}%）`,
      ...tools.map(([name, t]) => styleText('gray', `  ${name.padEnd(34)} ${String(t.calls).padStart(4)} 次  失败 ${t.errors}  平均 ${Math.round(t.totalMs / t.calls)}ms`)),
      `审批：放行 ${stats.approvals.allowed}、拒绝 ${stats.approvals.rejected}（其中询问用户 ${stats.approvals.askedUser} 次）`,
      `结束原因：${Object.entries(stats.turnsByReason).map(([k, v]) => `${k} ${v}`).join('，') || '无'}`,
    ]
    console.log(lines.join('\n'))
  })

program
  .command('web')
  .description('启动 Web 界面（本机服务 + 浏览器）')
  .option('-C, --cwd <dir>', '新会话的默认工作目录（默认当前目录）')
  .option('--provider <id>', '模型服务商：deepseek | openai | anthropic | gemini | qwen | moonshot | zhipu | doubao | ollama …（默认 deepseek，或界面中保存的默认值）')
  .option('-m, --model <model>', '模型（默认 deepseek-flash）')
  .option('-e, --effort <effort>', '思考强度：low | high | max（默认 high）')
  .option('--no-thinking', '关闭思考模式')
  .option('--mode <mode>', '新会话的默认权限模式（默认 workspace-write）')
  .option('--browser', '启用浏览器操作（Playwright MCP）')
  .option('--desktop', '启用 Windows 桌面操作')
  .option('-p, --port <port>', '端口（默认 4517，0 表示随机）', '4517')
  .option('--host <host>', '监听地址（默认 127.0.0.1，仅本机可访问）', '127.0.0.1')
  .option('--no-open', '不自动打开浏览器')
  .option('--dev', '允许 Vite 开发服务器（http://localhost:5173）连接')
  .action(async (options: CliOptions & { port: string; host: string; open: boolean; dev?: boolean }) => {
    const config = { ...resolveConfig(options, true), approval: 'ask' as const }
    const devOrigins = ['http://localhost:5173', 'http://127.0.0.1:5173']
    const server = await startWebServer({
      config,
      host: options.host,
      port: Number(options.port),
      staticDir: process.env.OPENHARNESS_WEB_DIST || join(import.meta.dirname, '..', '..', 'web', 'dist'),
      ...(options.dev ? { allowedOrigins: devOrigins } : {}),
    })
    const url = options.dev ? `http://localhost:5173/#token=${server.token}` : server.url
    console.log(`${styleText('green', 'OpenHarness Web 已启动')}  ${styleText('bold', url)}`)
    console.log(styleText('gray', `模型 ${config.model} · 默认目录 ${config.cwd} · Ctrl+C 停止`))
    if (options.host !== '127.0.0.1' && options.host !== 'localhost') console.log(styleText('yellow', '注意：服务监听在非本机地址，任何拿到链接的人都能在这台电脑上执行命令。'))
    if (options.open) openBrowser(url)
    process.on('SIGINT', () => {
      console.log(styleText('gray', '正在停止…'))
      void server.close().finally(() => process.exit(0))
    })
  })

program
  .command('mcp')
  .description('检查 MCP 服务器配置与连接（~/.openharness/mcp.json 与 <目录>/.openharness/mcp.json）')
  .option('-C, --cwd <dir>', '工作目录（默认当前目录）')
  .action(async (options: { cwd?: string }) => {
    const cwd = options.cwd ?? process.cwd()
    const config = loadMcpConfig({ home: harnessHome(), cwd })
    for (const error of config.errors) console.log(styleText('red', `配置错误：${error}`))
    if (Object.keys(config.servers).length === 0) {
      console.log('没有配置 MCP 服务器。示例：{ "mcpServers": { "fs": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "."] } } }')
      return
    }
    console.log(styleText('gray', `配置文件：${config.files.join(', ')}`))
    const manager = await McpManager.connect(config.servers, { cwd })
    for (const server of manager.status()) {
      const head = server.connected ? styleText('green', '✔') : styleText('red', '✘')
      console.log(`${head} ${styleText('bold', server.name)} (${server.transport})${server.error ? styleText('red', ` ${server.error}`) : styleText('gray', ` ${server.tools.length} 个工具`)}`)
      for (const tool of server.tools) console.log(styleText('gray', `    ${tool}`))
    }
    await manager.close()
  })

async function slashCommand(text: string, runtime: Runtime, renderer: TerminalRenderer, setController: (c: AbortController | undefined) => void): Promise<void> {
  const [command, ...rest] = text.split(/\s+/)
  const arg = rest.join(' ')
  switch (command) {
    case '/help':
      renderer.notice(CHAT_HELP)
      return
    case '/plan':
      runtime.agent.setPlanMode(arg !== 'off')
      return
    case '/goal': {
      if (!arg) {
        renderer.notice(styleText('yellow', '用法：/goal <目标描述>'))
        return
      }
      const controller = new AbortController()
      setController(controller)
      const result = await runtime.agent.runGoal(arg, { signal: controller.signal })
      setController(undefined)
      renderer.notice(styleText('gray', `目标结束：${result.status} · ${result.rounds} 轮 · ${formatUsage(result.usage)}`))
      return
    }
    case '/mode':
      if (arg === 'read-only' || arg === 'workspace-write' || arg === 'full-access') {
        runtime.permissions.mode = arg as PermissionMode
        renderer.notice(styleText('gray', `权限模式：${arg}`))
      } else renderer.notice(styleText('yellow', '用法：/mode read-only | workspace-write | full-access'))
      return
    case '/compact': {
      const controller = new AbortController()
      setController(controller)
      try {
        await runtime.agent.compact({ signal: controller.signal, ...(arg ? { focus: arg } : {}) })
      } catch (error) {
        renderer.notice(styleText('red', `压缩失败：${error instanceof Error ? error.message : String(error)}`))
      } finally {
        setController(undefined)
      }
      return
    }
    default:
      renderer.notice(styleText('yellow', `未知命令 ${command}，输入 /help 查看命令`))
  }
}

async function start(config: RunConfig, options: SessionOptions, interactive: boolean) {
  const renderer = new TerminalRenderer({ showThinking: config.showThinking })
  let controller: AbortController | undefined
  let interrupts = 0
  const cancel = () => controller?.abort()
  process.on('SIGINT', () => {
    if (!controller || controller.signal.aborted || ++interrupts > 1) process.exit(130)
    renderer.notice(styleText('yellow', '正在取消…（再按一次 Ctrl+C 强制退出）'))
    cancel()
  })
  const runtime = await createRuntime({
    config,
    ...(options.resume ? { resume: options.resume } : {}),
    ...(options.continue ? { continueLatest: true } : {}),
    ...(interactive && config.approval === 'ask' ? { approvalHandler: createTerminalApprover(renderer, cancel) } : {}),
    ...(interactive ? { interaction: createTerminalInteraction(renderer, cancel) } : {}),
    onEvent: (event) => renderer.handle(event),
    onRetry: ({ attempt, delayMs, error }) =>
      renderer.notice(styleText('yellow', `请求失败，${Math.round(delayMs / 1000)}s 后重试（第 ${attempt} 次）：${error instanceof Error ? error.message : String(error)}`)),
  })
  renderer.notice(
    styleText('gray', `${runtime.resumed ? '恢复会话' : '新会话'} ${runtime.session.id} · ${runtime.selection.provider}/${runtime.selection.model} · 思考 ${runtime.selection.thinking ? runtime.selection.effort : '关'} · ${config.mode} · 审批 ${config.approval}\n目录 ${runtime.session.meta.cwd}`),
  )
  if (config.plan) runtime.agent.setPlanMode(true)
  for (const error of runtime.mcp.errors) renderer.notice(styleText('red', `MCP 配置错误：${error}`))
  for (const server of runtime.mcp.status) {
    renderer.notice(server.connected ? styleText('gray', `MCP ${server.name}：${server.tools.length} 个工具`) : styleText('red', `MCP ${server.name} 连接失败：${server.error}`))
  }
  return {
    runtime,
    renderer,
    setController(next: AbortController | undefined) {
      controller = next
      interrupts = 0
    },
  }
}

function openBrowser(url: string): void {
  const [command, args] =
    process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]]
  spawn(command, args as string[], { detached: true, stdio: 'ignore', windowsHide: true }).on('error', () => {}).unref()
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}

// `from: 'node'` keeps argv parsing identical when the bundled server runs inside Electron (ELECTRON_RUN_AS_NODE).
program.parseAsync(process.argv, { from: 'node' }).catch((error: unknown) => {
  console.error(styleText('red', error instanceof Error ? error.message : String(error)))
  process.exit(1)
})
