# OpenHarness

[![CI](https://github.com/ZL028/openharness/actions/workflows/ci.yml/badge.svg)](https://github.com/ZL028/openharness/actions/workflows/ci.yml) [![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE) ![Node](https://img.shields.io/badge/node-%3E%3D24-green.svg)

一个在你电脑上干活的通用智能体：读写文件、执行命令、搜索代码、调用 MCP 工具，把任务从头做到尾。由 DeepSeek 驱动，Windows 优先。

> 状态：P4（智能体内核 + 命令行 + Web 界面 + 浏览器与 Windows 桌面操作 + 程序化工具调用 / 长任务 / 后台任务 / 统计）。

## 特性

- **程序化工具调用 `run_code`**：模型写一段 JavaScript，在一次调用里循环、串联多个工具（如 glob 后逐个 read 再汇总），中间结果不进上下文。程序在开启 Node 权限模型（`--permission`）的独立子进程中运行，无法直接读写文件或启动进程；所有副作用都经过工具管线和审批。实测一个程序完成 43 次工具调用，只消耗约 1.5 万输入 token。
- **长任务目标**（`--goal` / `/goal`）：外层循环按轮次推进，模型用 `update_goal` 标记完成或受阻；有轮数上限。
- **后台任务**：命令可 `run_in_background`，用 `job_output` / `job_kill` / `job_list` 管理；任务结束时自动通知模型。适合开发服务器、监听进程、长时间构建。
- **统计**（`openharness stats`）：从事件日志计算轮次、token、缓存命中率、估算费用（含- **浏览器操作**（`--browser`）：内置 [Playwright MCP](https://github.com/microsoft/playwright-mcp)，Windows 上直接使用系统自带的 Edge，无需额外下载浏览器；模型基于页面无障碍快照点击、输入、导航，也能截图。
- **Windows 桌面操作**（`--desktop`）：`desktop_windows` / `desktop_inspect` / `desktop_screenshot` / `desktop_click` / `desktop_type` / `desktop_key` / `desktop_launch`。以 UI 自动化（无障碍树）为主、截图（DeepSeek 视觉）兜底；读取类免审批，操作类需要审批（完全放开模式除外）。辅助进程基于 Windows 自带的 PowerShell 5.1 与 .NET Framework，无需安装任何东西；中文等非 ASCII 文本通过剪贴板粘贴（避开输入法干扰），粘贴后恢复原剪贴板。
- **截图卸载**：上下文里的图片超过 8 张时，批量把较早的截图替换为占位文字、只保留最新 4 张，既控制 token，又让缓存前缀很少变化。

- **Web 界面**：`openharness web` 启动本机服务并打开浏览器。克制的毛玻璃风格（玻璃只用于侧栏、输入框、菜单等悬浮层，阅读区保持实底；Windows 11 桌面版直接用系统亚克力材质）。新对话是居中的输入框，发出第一条消息后平滑移到底部；工作区、权限、计划模式都在输入框里选。思考和工具调用以“活动流”呈现：一行一个动作（运行、读取、修改、搜索、打开网页……），连续的只读操作合并为“已探索”，执行中有流光，失败自动展开；展开后是终端样式的命令输出、带行号的 diff、截图缩略图。右侧对话导航条可跳到任意一轮；会话支持搜索、置顶、重命名、删除；输入框旁的上下文圆环显示离自动压缩还有多远；审批有固定提示条和 Y / A / N 快捷键。多个标签页同步，任一标签页都能答复审批。
- **助手 / 工程两种模式 + 长期记忆**：新对话时选择模式。助手模式面向日常事务（出行、酒店、地点、资料、日程），不绑项目、不开命令行，系统提示词要求像真人助手一样推断隐含需求、比价找优惠、注明来源与时间，付款和提交表单一律先确认；工程模式就是原来的编程智能体。长期记忆保存在本机 `~/.openharness/memory.db`（Node 自带的 SQLite，中文全文检索）：每轮结束后自动提取值得记住的偏好和事实（界面提示「已记住」并可撤销），新对话按需召回；还可在「设置 → 记忆」里查看、编辑、置顶、删除、导出或关闭；无痕对话不读也不写记忆。侧栏搜索支持按对话内容查找。
- **多模型**：内置 DeepSeek、Claude、OpenAI、Gemini、通义千问、Kimi、智谱 GLM、豆包、MiniMax、硅基流动、OpenRouter、Ollama，也可添加任意自定义接入。按协议实现四个适配器（Anthropic Messages、OpenAI Chat Completions、OpenAI Responses、Gemini），输入框里的模型面板参考 Codex：模型列表 + 推理等级滑块（档位跟着模型变，只列出该模型支持的级别，`Alt+,` / `Alt+.` 逐级调整）+ 快速模式开关（只在 Claude、OpenAI 这类提供该功能的模型上出现）。会话中途可换模型，记为 `model_switch` 事件；换到别家服务商时，旧的思考签名不再发送。

- **ReAct 主循环**：原生工具调用 + 思考模式；一步可并行多个只读工具调用；执行中可插话（steer）。
- **只追加的事件日志**：每个会话一个 JSONL 文件，是唯一数据来源。模型看到的每次请求都能从日志完整还原，支持恢复、继续、审计。
- **缓存友好的上下文**：系统提示词和工具定义整个会话不变，模式切换等动态信息以 `<system-reminder>` 追加在历史末尾，最大化 DeepSeek 前缀缓存命中（每轮结束显示命中率，实测 75%～95%）。
- **计划**：`todo_write` 待办清单；**计划模式**（`--plan` 或 `/plan`）下只允许只读调研，模型用 `exit_plan_mode` 提交计划，你批准后才开始修改。
- **子智能体**：`subagent` 工具把独立任务交给拥有全新上下文的子智能体；`explore` 型只读、可并行，`general` 型继承权限。子会话单独存档并关联父会话。
- **上下文压缩**：上下文超过阈值时自动用模型生成结构化摘要并从摘要继续（`/compact [重点]` 手动触发）；摘要请求复用原前缀，同样命中缓存。
- **MCP**：兼容 Claude Code / Cursor 的 `mcp.json`，支持 stdio 与 Streamable HTTP；工具按 `readOnlyHint` 标注决定是否需要审批。
- **审批与权限**：三档权限模式 `read-only` / `workspace-write` / `full-access`，审批策略 `ask` / `never`；任何异常一律拒绝（fail closed）。高风险命令（`rm -rf`、`git push --force`、`Invoke-Expression` 等）即使在完全放开模式下也必须确认。
- **护栏**：同一工具同参数重复调用 3/5/8 次时提醒模型换思路；超长输出只保留首尾，完整内容落盘供模型再读；中断或崩溃后补齐每个工具调用的结果。
- **Windows 一等公民**：PowerShell 通过 `-EncodedCommand` 传参（无引号转义问题），强制 UTF-8 输出（中文不乱码），超时/取消时杀掉整个进程树。
- **内置工具**：`powershell`/`bash`、`read`、`write`、`edit`（自动处理 CRLF 与 BOM）、`glob`、`grep`（随包分发 ripgrep）、`todo_write`、`ask_user_question`、`subagent`、`exit_plan_mode`。

## 快速开始

需要 Node.js 24+ 与 pnpm。

```powershell
git clone <repo-url> openharness
cd openharness
pnpm install
copy .env.example .env   # 填入 DEEPSEEK_API_KEY
```

```powershell
# Web 界面：先构建一次前端，再启动（会自动打开浏览器）
pnpm build:web
pnpm web -C D:\projects\demo

# 无界面执行一个任务
pnpm oh run "统计当前目录下各类文件的数量"

# 桌面版（Electron 窗口，内部复用同一个本机服务和 Web 界面）
pnpm build:web
pnpm desktop

# 打包 Windows 安装包（输出 apps/app/release/OpenHarness-Setup-<版本>.exe）
pnpm dist:desktop

# 浏览器 / 桌面操作（可与 web、chat 一起用）
pnpm oh run --browser "打开 https://example.com 并总结页面内容"
pnpm oh chat --desktop
pnpm web --browser --desktop

# 长任务：自动多轮推进直到完成；查看统计
pnpm oh run --goal --max-rounds 5 -C D:\projects\demo "把所有单元测试修到通过"
pnpm oh stats --all

# 先出计划、批准后再改
pnpm oh run --plan -C D:\projects\demo "把日志模块换成结构化日志"

# 交互式多轮对话（/help 查看命令）
pnpm oh chat

# 继续最近的会话 / 恢复指定会话 / 列出会话
pnpm oh run -c "接着把测试补上"
pnpm oh run -r 20261130-223654-8601d0 "再检查一遍"
pnpm oh sessions
```

API Key 也可以放在 `~/.openharness/.env`。会话保存在 `~/.openharness/sessions/`（可用 `OPENHARNESS_HOME` 修改）。

### 模型与密钥

在界面左下角“设置 → 模型与密钥”里给各服务商填 API Key（或设置对应环境变量，例如 `DEEPSEEK_API_KEY`、`OPENAI_API_KEY`、`ANTHROPIC_API_KEY`、`GEMINI_API_KEY`、`DASHSCOPE_API_KEY`），也可以修改接口地址、添加自定义接入（选择协议 + 地址 + Key）。Key 只保存在本机 `~/.openharness/models.json`：不写进会话日志，也不回传浏览器，界面上只显示 `sk-…abcd` 这样的掩码。配置好 Key 后，模型列表从各家接口实时获取，也可以直接输入模型 ID。

在“设置 → 模型与密钥”里还可以给服务商添加模型 ID，并按模型修改推理档位、能否关闭思考、是否支持快速模式（接口不提供能力信息时按模型名推断）。

“设置 → 权限”里有一个默认关闭的开关：打开后，完全放开模式下连高风险命令也不再确认。权限模式会写进会话记录，重新打开会话时保持不变。

自动压缩阈值默认是所选模型上下文窗口的 80%，可用 `OPENHARNESS_COMPACT_TOKENS` 固定。命令行可用 `--provider` / `--model` 指定模型。

除 DeepSeek 外，其余服务商按官方文档实现，并用离线模拟测试覆盖了请求格式、流式解析和多轮工具调用，还没有接真实接口验证。
### Windows 安装包

`pnpm dist:desktop` 会把服务端用 esbuild 打成单个文件，连同 Web 前端、ripgrep、桌面辅助脚本和 `run_code` 运行器一起放进 NSIS 安装包，由 Electron 自带的 Node 运行，**安装后不需要另装 Node**（只有 `--browser` 的 Playwright MCP 需要 `npx`）。首次启动若没有 API Key，会自动创建并打开 `~/.openharness/.env` 供填写。国内网络可先设置 `ELECTRON_MIRROR` 与 `ELECTRON_BUILDER_BINARIES_MIRROR` 为 npmmirror 镜像。

### Web 界面与安全

服务默认只监听 `127.0.0.1:4517`（`--port`、`--host` 可改）。因为智能体能在这台电脑上执行命令，RPC 连接需要启动时随机生成的令牌（放在 URL 的 `#token=` 片段中，不会发给服务器日志或第三方），并校验浏览器的 Origin，防止其他网页借你的浏览器连上来。

前后端通过一个 WebSocket 上的 JSON-RPC 2.0 通信（协议定义见 `packages/protocol`）；历史会话和实时事件用同一个 reducer 渲染，所以刷新页面、换标签页看到的内容一致。

### chat 命令

| 命令 | 作用 |
|---|---|
| `/plan`、`/plan off` | 进入 / 退出计划模式 |
| `/mode <模式>` | 切换权限模式 |
| `/compact [重点]` | 压缩上下文 |
| `/help`、`/exit` | 帮助 / 退出 |

### MCP

在 `~/.openharness/mcp.json`（全局）或 `<项目>/.openharness/mcp.json`（项目，同名覆盖全局）中配置：

```json
{
  "mcpServers": {
    "fs": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "."] },
    "remote": { "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer ..." } }
  }
}
```

可选字段：`env`、`cwd`、`timeout`（单次调用超时，毫秒）、`startupTimeout`（启动超时，默认 60 秒）、`disabled`。用 `pnpm oh mcp -C <目录>` 检查连接与工具列表。

## 权限模式

| 模式 | 读文件 / 只读命令 | 写工作区内文件 | 写工作区外文件 | 其他命令 / 有副作用的 MCP 工具 | 高风险命令 |
|---|---|---|---|---|---|
| `read-only` | 直接执行 | 需确认 | 需确认 | 需确认 | 需确认 |
| `workspace-write`（默认） | 直接执行 | 直接执行 | 需确认 | 需确认 | 需确认 |
| `full-access` | 直接执行 | 直接执行 | 直接执行 | 直接执行 | 需确认 |

"其他命令"一列也包括桌面操作（点击、输入、按键、启动程序）和浏览器里有副作用的动作。对 MCP 服务器选"本会话内始终允许"时，信任的是整个服务器（例如整个浏览器会话）。

确认时可选"允许一次"、"本会话内始终允许"（按命令前缀记忆，如 `npm test`）或"拒绝"（可附理由，理由会反馈给模型）。非交互环境默认 `--approval never`：需要确认的操作直接拒绝。计划模式在此之上只放行只读操作。

## 架构

设计决策与原理详见 [docs/architecture.md](docs/architecture.md)。

```
apps/app            Electron 桌面版：启动本机服务并在加固的窗口中加载（禁用 Node 集成、沙箱、外部链接交给系统浏览器）
apps/web            Web 客户端：React 19、Zustand + Immer、CSS Modules、micromark + shiki、xterm.js
apps/cli            命令行：run / chat / web / sessions / mcp；web 子命令内含本机 HTTP + WebSocket 服务与会话中枢
packages/protocol   前后端协议：JSON-RPC 方法与通知、事件与交互类型、时间线 reducer（不依赖 Node）
packages/core       主循环、事件日志、历史投影、工具管线、权限与护栏、计划模式、子智能体、上下文压缩
packages/tools      内置工具：shell、read/write/edit、glob/grep、todo_write、ask_user_question
packages/mcp        MCP 配置加载、连接管理、把服务器工具包装为智能体工具
packages/desktop    Windows 桌面操作工具与 PowerShell 辅助进程（UI 自动化、SendInput、GDI 截图）
packages/llm        与模型无关的消息类型、DeepSeek（Anthropic 格式）流式适配、重试、录制/回放
```

一个 **turn**（用户的一次输入）由若干 **step** 组成；一个 step 是一次模型请求加上它要求的全部工具调用：

```
取输入（用户消息 + 执行中插话）→ 超过阈值则先压缩上下文
  → 从事件日志投影出历史 → 流式调用模型（思考 / 正文 / 工具调用）
  → 工具管线：参数校验 → 计划模式拦截 → 权限审批 → 执行（只读并发、写操作串行）→ 截断与落盘 → 重复调用提醒
  → 结果写入日志；还有工具调用或插话就进入下一个 step，否则本轮结束
```

## 开发

```powershell
pnpm test        # 单元测试 + 真实会话回放测试，无需 API Key
pnpm typecheck
pnpm lint
pnpm check       # 以上全部
pnpm record      # 用真实 DeepSeek 重新录制回放用例（需要 API Key）

# 前端开发：两个终端分别运行，然后打开后端打印的 localhost:5173 链接（支持热更新）
pnpm web --dev --no-open
pnpm dev:web
```

回放测试（`apps/cli/test/cassettes/`）离线重放录制的真实会话，经过真实的适配器、主循环和文件工具，并逐条比对每次请求的历史。改动了历史投影或工具输出格式时，这里会直接显示差异；确认是预期变化后用 `pnpm record` 重新录制。

## 路线图

- [x] P0 内核：主循环、事件日志、审批、内置工具、命令行
- [x] P1 计划（todo / 计划模式）、子智能体、上下文压缩、MCP、录制回放测试
- [x] P2 Web 界面（WebSocket + JSON-RPC，React 19）
- [x] P3 浏览器（Playwright MCP）与 Windows 桌面操作
- [x] P4 `run_code`、长任务外层循环、后台任务、会话统计（定时任务与 OpenTelemetry 导出待做）
- [x] P5 Electron 桌面版、设计文档、CI（演示视频待录制）

## 致谢

设计上参考了 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)、Codex 与 Claude Code 的公开设计（事件日志、step/turn 循环、权限模式、计划模式等），代码为独立实现。

## 许可证

[Apache-2.0](LICENSE)
