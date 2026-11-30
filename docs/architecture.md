# OpenHarness 架构与设计决策

本文说明 OpenHarness 的整体结构，以及每个关键设计"为什么这样做"。代码细节以源码为准。

## 1. 总览

```mermaid
flowchart LR
  subgraph Clients
    CLI["CLI: run / chat"]
    WEB["Web 客户端 (React 19)"]
  end
  subgraph Server["openharness web"]
    WS["HTTP + WebSocket\n令牌 + Origin 校验"]
    HUB["SessionHub\n每会话一个 Agent"]
  end
  subgraph Core["packages/core"]
    LOOP["Agent 主循环\nstep / turn"]
    LOG[("事件日志\nJSONL")]
    PIPE["工具管线\n校验 → 计划模式 → 审批 → 执行 → 截断"]
  end
  LLM["DeepSeek\nAnthropic 格式 Messages API"]
  TOOLS["内置工具 / MCP / 桌面 / 浏览器 / run_code"]

  CLI --> LOOP
  WEB <-->|JSON-RPC 2.0| WS --> HUB --> LOOP
  LOOP <-->|流式| LLM
  LOOP --> PIPE --> TOOLS
  LOOP <--> LOG
```

| 包 | 职责 |
|---|---|
| `packages/llm` | 与模型无关的消息类型；DeepSeek 流式适配器（SSE 解析）、重试、录制 / 回放 |
| `packages/core` | 主循环、事件日志、历史投影、工具管线、权限、计划模式、子智能体、压缩、run_code、目标循环、统计 |
| `packages/tools` | shell、文件读写编辑、glob / grep、待办、提问、后台任务 |
| `packages/mcp` | MCP 配置、连接管理、把 MCP 工具包装为智能体工具 |
| `packages/desktop` | Windows 桌面操作（PowerShell 辅助进程 + UI 自动化） |
| `packages/protocol` | 前后端协议与时间线 reducer（不依赖 Node） |
| `apps/cli` | 命令行与 Web 服务端 |
| `apps/web` | Web 客户端 |

## 2. 主循环：ReAct + 原生工具调用

一个 **turn** 是用户的一次输入，由若干 **step** 组成；一个 step 是一次模型请求加上它要求的全部工具调用。模型不再调用工具、且没有排队的插话时，turn 结束。

```
for step in turn:
  取输入（插话、后台任务通知）→ 必要时压缩上下文 / 卸载旧截图
  从日志投影历史 → 流式请求模型
  有工具调用：工具管线执行（只读并发、写操作串行）→ 结果写日志 → 下一个 step
  否则：结束
```

**为什么不用 LangGraph 等编排框架**：主流智能体（Codex、Claude Code、DeepSeek Harness）都是自研循环。循环本身很短，难点在上下文、工具管线、取消与恢复；而且需要精确控制每次请求的字节（缓存命中、`thinking` 块回传规则），框架的消息抽象会碍事。审批时"挂起等用户"在自研循环里只是一个 `await`，状态从日志恢复。

**为什么不做前置意图路由**：通用智能体的意图是开放的，前置分类既多一次调用又可能分错。判断交给主模型：计划、委派、查资料、提问都做成工具，由模型自己选；需要人工把关的是"动作"（审批），而不是"意图"。

## 3. 事件日志是唯一数据来源

每个会话一个只追加的 JSONL 文件（`~/.openharness/sessions/<id>.jsonl`）。**模型看到的任何内容都必须来自日志**：用户消息、模型输出（含 thinking 块）、工具结果、模式切换提醒、压缩摘要、截图卸载决定。

收益：

- **恢复 / 继续**：重新加载日志，投影出完全相同的历史，缓存依旧命中。
- **崩溃一致性**：`deriveMessages` 会给没有结果的工具调用补上"已中断"结果，并保证 `tool_result` 排在用户文字之前（API 硬性要求）。
- **一份数据多处使用**：Web 历史回放、`stats` 统计、回放测试都读同一份日志。

## 4. 缓存友好的上下文工程

DeepSeek 前缀缓存命中价约为未命中的 1/50。设计原则：**请求开头一个字节都不变，只在末尾追加**。

- 系统提示词在会话开始时生成（日期、目录都固定），之后不再改变。
- 工具定义一次性计算、顺序固定；计划模式不增删工具，而是在执行层拦截。
- 模式切换、后台任务通知等动态信息以 `<system-reminder>` 追加到历史末尾。
- 压缩摘要请求复用原有系统提示词、工具定义和历史，自身也命中缓存。
- 截图卸载按批进行（超过 8 张时一次性只保留最新 4 张），前缀很少变化。

实测（`openharness stats --all`）：缓存命中率约 82%，估算费用比无缓存低约 70%。回放测试会断言"每次请求的历史都是上一次的追加"。

## 5. 工具管线与权限

```
参数校验（zod） → 计划模式拦截 → 权限判定 → 执行 → 截断与落盘 → 重复调用提醒
```

- **权限模式**：`read-only` / `workspace-write` / `full-access`，审批策略 `ask` / `never`。
- **命令分级**：只读命令（`git status`、`Get-ChildItem`）直接放行；高风险命令（`rm -rf`、`git push --force`、`Invoke-Expression`）即使完全放开也必须确认，且不能"始终允许"。
- **失败即拒绝**：没有审批渠道、渠道出错、用户取消，一律视为拒绝；拒绝理由反馈给模型。
- **护栏**：同参数重复调用 3/5/8 次时提醒换思路；超长输出保留首尾并落盘，模型可再读。

## 6. 计划、委派与长任务

- **计划模式**：只读调研，`exit_plan_mode` 提交计划，用户批准后自动退出。
- **子智能体**：全新上下文、单独日志并关联父会话；`explore` 只读可并行，`general` 继承权限；不允许递归。
- **run_code**：模型写 JavaScript 在一次调用里循环 / 串联工具，中间结果不进上下文。程序运行在 `node --permission` 子进程中（只能读取运行器脚本自身），不能直接读写文件或启动进程；工具调用经 IPC 回到父进程，走完整管线和审批。
- **目标循环**：`runGoal` 按轮次推进，模型用 `update_goal` 标记完成或受阻，有轮数上限。
- **后台任务**：`run_in_background` 启动，结束时作为系统提醒通知模型。

## 7. Web 界面

- 一个 WebSocket 上的 JSON-RPC 2.0。客户端调用方法；服务端推送事件和交互请求（审批、计划评审、提问），任意标签页都能答复，先到先得。
- **同一个 reducer**：服务端把日志转换成"实时客户端会看到的事件序列"作为快照，浏览器用同一个 `applyEvent` 折叠历史和实时事件，刷新或换标签页内容一致（有测试保证）。
- **安全**：默认只监听 `127.0.0.1`；连接需要启动时生成的随机令牌（放在 URL 片段里）并校验 Origin，阻止其他网页借用浏览器连接本机智能体。

## 8. 电脑操作

- **浏览器**：内置 Playwright MCP，Windows 用系统自带 Edge，基于无障碍快照操作。
- **桌面**：常驻的 Windows PowerShell 5.1 辅助进程，通过 JSON 行协议通信；UI 自动化树（带元素引用）为主、截图（DeepSeek 视觉）兜底；中文通过剪贴板粘贴以绕开输入法，并恢复原剪贴板。无需安装任何依赖。

## 9. 测试策略

- **单元测试**：脚本化模型（`ScriptedProvider`）驱动主循环，覆盖审批、取消、插话、重试、压缩、子智能体、计划模式、run_code 沙箱等。
- **回放测试**：`pnpm record` 用真实 DeepSeek 录制会话（路径脱敏、增量合并），测试时离线重放真实适配器 + 主循环 + 文件工具，并逐条比对请求历史。
- **服务端集成测试**：真实 WebSocket，覆盖鉴权、快照一致性、审批路由、参数校验。
- **CI**：Ubuntu + Windows 双平台运行类型检查、lint、测试与前端构建。
