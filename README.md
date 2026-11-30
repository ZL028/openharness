# OpenHarness

一个在你电脑上干活的通用智能体：读写文件、执行命令、搜索代码，把任务从头做到尾。由 DeepSeek 驱动，Windows 优先。

> 状态：P0（智能体内核 + 命令行）。Web 界面、浏览器与桌面操作等在路线图中。

## 特性

- **ReAct 主循环**：原生工具调用 + 思考模式，一步可并行多个只读工具调用；执行中可插话（steer）。
- **只追加的事件日志**：每个会话一个 JSONL 文件，是唯一数据来源。模型看到的每次请求都能从日志完整还原，支持恢复、继续、审计。
- **缓存友好的上下文**：系统提示词和工具定义整个会话不变，动态信息只追加在末尾，最大化 DeepSeek 前缀缓存命中（命令行每轮结束显示命中率）。
- **审批与权限**：三档权限模式 `read-only` / `workspace-write` / `full-access`，审批策略 `ask` / `never`；任何异常一律拒绝（fail closed）。高风险命令（`rm -rf`、`git push --force`、`Invoke-Expression` 等）即使在完全放开模式下也必须确认。
- **护栏**：同一工具同参数重复调用 3/5/8 次时提醒模型换思路；超长输出只保留首尾，完整内容落盘供模型再读；中断时补齐每个工具调用的结果。
- **Windows 一等公民**：PowerShell 通过 `-EncodedCommand` 传参（无引号转义问题），强制 UTF-8 输出（中文不乱码），超时/取消时杀掉整个进程树。
- **内置工具**：`powershell`/`bash`、`read`、`write`、`edit`（自动处理 CRLF 与 BOM）、`glob`、`grep`（随包分发 ripgrep，无需安装）。

## 快速开始

需要 Node.js 24+ 与 pnpm。

```powershell
git clone <repo-url> openharness
cd openharness
pnpm install
copy .env.example .env   # 填入 DEEPSEEK_API_KEY
```

```powershell
# 无界面执行一个任务
pnpm oh run "统计当前目录下各类文件的数量"

# 交互式多轮对话
pnpm oh chat

# 指定工作目录、思考强度和权限模式
pnpm oh run -C D:\projects\demo -e max --mode read-only "分析这个项目的结构"

# 继续最近的会话 / 恢复指定会话
pnpm oh run -c "接着把测试补上"
pnpm oh run -r 20261130-223654-8601d0 "再检查一遍"

# 列出会话
pnpm oh sessions
```

API Key 也可以放在 `~/.openharness/.env`。会话保存在 `~/.openharness/sessions/`（可用 `OPENHARNESS_HOME` 修改）。

## 权限模式

| 模式 | 读文件 / 只读命令 | 写工作区内文件 | 写工作区外文件 | 其他命令 | 高风险命令 |
|---|---|---|---|---|---|
| `read-only` | 直接执行 | 需确认 | 需确认 | 需确认 | 需确认 |
| `workspace-write`（默认） | 直接执行 | 直接执行 | 需确认 | 需确认 | 需确认 |
| `full-access` | 直接执行 | 直接执行 | 直接执行 | 直接执行 | 需确认 |

确认时可选"允许一次"、"本会话内始终允许"（按命令前缀记忆，如 `npm test`）或"拒绝"（可附理由，理由会反馈给模型）。非交互环境默认 `--approval never`：需要确认的操作直接拒绝。

## 架构

```
apps/cli            命令行：run / chat / sessions，终端渲染与审批交互
packages/core       主循环、事件日志、历史投影、工具管线、权限与护栏、系统提示词
packages/tools      内置工具：shell、read/write/edit、glob/grep
packages/llm        与模型无关的消息类型、DeepSeek（Anthropic 格式）流式适配、重试、脚本化测试模型
```

一个 **turn**（用户的一次输入）由若干 **step** 组成；一个 step 是一次模型请求加上它要求的全部工具调用：

```
取输入（用户消息 + 执行中插话）
  → 从事件日志投影出历史 → 流式调用模型（思考 / 正文 / 工具调用）
  → 工具管线：参数校验 → 权限审批 → 执行（只读并发、写操作串行）→ 截断与落盘 → 重复调用提醒
  → 结果写入日志；还有工具调用或插话就进入下一个 step，否则本轮结束
```

## 开发

```powershell
pnpm test        # 单元测试（脚本化模型，无需 API Key）
pnpm typecheck
pnpm lint
pnpm check       # 以上全部
```

## 路线图

- [x] P0 内核：主循环、事件日志、审批、内置工具、命令行
- [ ] P1 计划（todo / 计划模式）、子智能体、上下文压缩、MCP、录制回放测试
- [ ] P2 Web 界面（WebSocket + JSON-RPC，React 19）
- [ ] P3 浏览器（Playwright MCP）与 Windows 桌面操作
- [ ] P4 `run_code`、长任务外层循环、后台与定时任务、OpenTelemetry
- [ ] P5 Electron 桌面版、文档站

## 致谢

设计上参考了 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)、Codex 与 Claude Code 的公开设计（事件日志、step/turn 循环、权限模式等），代码为独立实现。

## 许可证

[Apache-2.0](LICENSE)
