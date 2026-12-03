import { isAbsolute, relative, resolve } from 'node:path'
import { commandPrefix, dangerousReason, isReadOnlyCommand } from './command-safety.ts'
import type { PermissionRequest } from './tool.ts'

/** What the agent may do without asking. Mirrors the Codex / DeepSeek Harness modes. */
export type PermissionMode = 'read-only' | 'workspace-write' | 'full-access'

/** `ask` prompts a human; `never` rejects everything that would need a prompt (CI, unattended runs). */
export type ApprovalPolicy = 'ask' | 'never'

export type ApprovalDecision = 'allow_once' | 'allow_always' | 'reject'

export interface ApprovalRequest {
  callId: string
  tool: string
  reason: string
  request: PermissionRequest
  /** Whether "always allow" may be offered for this request. */
  rememberable: boolean
}

export interface ApprovalAnswer {
  decision: ApprovalDecision
  feedback?: string
}

export type ApprovalHandler = (request: ApprovalRequest, signal: AbortSignal) => Promise<ApprovalAnswer>

export type PermissionVerdict =
  | { allowed: true; by: 'policy' | 'user' | 'session-rule' }
  | { allowed: false; by: 'policy' | 'user'; message: string }

export interface PermissionGateOptions {
  mode: PermissionMode
  policy: ApprovalPolicy
  cwd: string
  handler?: ApprovalHandler
  /** In full-access mode, also run high-risk commands without asking (an explicit user setting). */
  trustAll?: () => boolean
  /** Largest amount a single sensitive action may involve; larger ones are denied without asking. */
  spendLimit?: () => number | null | undefined
}

/** Browser / desktop actions whose target looks like paying, ordering, transferring or sending as the user. */
export const SENSITIVE_ACTION = /支付|付款|付钱|下单|提交订单|确认订单|立即购买|立即预订|确认预订|买入|卖出|委托|转账|汇款|提现|充值|发送|发布|删除账号|注销|修改密码|\b(pay|checkout|place order|buy now|book now|purchase|transfer|withdraw|send|publish|delete account)\b/i

type Evaluation = { action: 'allow' } | { action: 'ask'; reason: string; rememberKey: string | null } | { action: 'deny'; reason: string }

/**
 * Decides whether a tool call may proceed. Fails closed: with no handler, a
 * `never` policy, a rejection or an aborted prompt, the call is denied.
 */
export class PermissionGate {
  mode: PermissionMode
  policy: ApprovalPolicy
  readonly #cwd: string
  readonly #handler: ApprovalHandler | undefined
  readonly #sessionRules = new Set<string>()
  readonly #trustAll: () => boolean
  readonly #spendLimit: () => number | null | undefined

  constructor(options: PermissionGateOptions) {
    this.mode = options.mode
    this.policy = options.policy
    this.#cwd = resolve(options.cwd)
    this.#handler = options.handler
    this.#trustAll = options.trustAll ?? (() => false)
    this.#spendLimit = options.spendLimit ?? (() => undefined)
  }

  evaluate(request: PermissionRequest): Evaluation {
    if (request.kind === 'write') {
      if (this.mode === 'read-only') return { action: 'ask', reason: 'writes a file while the session is read-only', rememberKey: 'write:any' }
      if (this.mode === 'full-access') return { action: 'allow' }
      const outside = request.paths.filter((p) => !isInside(this.#cwd, p))
      if (outside.length === 0) return { action: 'allow' }
      return { action: 'ask', reason: `writes outside the workspace: ${outside.join(', ')}`, rememberKey: 'write:outside' }
    }
    if (request.kind === 'sensitive') {
      const limit = this.#spendLimit()
      if (request.amount != null && limit != null && request.amount > limit) return { action: 'deny', reason: `exceeds the user's spending limit (${request.amount} > ${limit})` }
      return { action: 'ask', reason: `is a sensitive action (${request.category}): ${request.summary}`, rememberKey: null }
    }
    const words = request.kind === 'desktop' ? request.summary : request.kind === 'mcp' && !request.readOnly ? request.target : undefined
    if (words && SENSITIVE_ACTION.test(words)) {
      return { action: 'ask', reason: `may pay, order, transfer or send on the user's behalf (${request.summary.slice(0, 160)})`, rememberKey: null }
    }
    if (request.kind === 'desktop') {
      if (this.mode === 'full-access') return { action: 'allow' }
      return { action: 'ask', reason: `controls the desktop (${request.action})`, rememberKey: 'desktop' }
    }
    if (request.kind === 'mcp') {
      if (request.readOnly || this.mode === 'full-access') return { action: 'allow' }
      return { action: 'ask', reason: `calls MCP tool ${request.tool} on server ${request.server}, which may have side effects`, rememberKey: `mcp:${request.server}` }
    }
    const danger = dangerousReason(request.command)
    if (danger && !(this.mode === 'full-access' && this.#trustAll())) return { action: 'ask', reason: `is a high-risk command (${danger})`, rememberKey: null }
    if (this.mode === 'full-access' || isReadOnlyCommand(request.command)) return { action: 'allow' }
    return { action: 'ask', reason: 'runs a command that may change the system', rememberKey: `exec:${commandPrefix(request.command)}` }
  }

  async check(tool: string, callId: string, request: PermissionRequest, signal: AbortSignal): Promise<PermissionVerdict> {
    const evaluation = this.evaluate(request)
    if (evaluation.action === 'allow') return { allowed: true, by: 'policy' }
    if (evaluation.action === 'deny') return { allowed: false, by: 'policy', message: `Denied: this action ${evaluation.reason}. Tell the user; do not retry, split it into smaller amounts or find a workaround.` }
    if (evaluation.rememberKey && this.#sessionRules.has(evaluation.rememberKey)) return { allowed: true, by: 'session-rule' }
    if (this.policy === 'never') {
      return {
        allowed: false,
        by: 'policy',
        message: `Denied without asking: this session runs with approval policy "never" and permission mode "${this.mode}", and this action needs approval because it ${evaluation.reason}. Read-only actions (reading files, searching, read-only commands such as git status or Get-ChildItem) still work. Do not retry variations of this action; finish what you can and tell the user ${this.mode === 'full-access' ? 'it needs an interactive session where a human can approve it' : 'it can be re-run interactively or with a broader permission mode (e.g. --mode full-access)'}.`,
      }
    }
    if (!this.#handler) return { allowed: false, by: 'policy', message: `No approval channel is available (${evaluation.reason}).` }

    let answer: ApprovalAnswer
    try {
      answer = await this.#handler({ callId, tool, reason: evaluation.reason, request, rememberable: evaluation.rememberKey !== null }, signal)
    } catch {
      return { allowed: false, by: 'user', message: 'The approval prompt was cancelled.' }
    }
    if (answer.decision === 'reject') {
      const feedback = answer.feedback?.trim()
      return { allowed: false, by: 'user', message: `The user rejected this action.${feedback ? ` User feedback: ${feedback}` : ''}` }
    }
    if (answer.decision === 'allow_always' && evaluation.rememberKey) this.#sessionRules.add(evaluation.rememberKey)
    return { allowed: true, by: 'user' }
  }
}

function isInside(root: string, target: string): boolean {
  const rel = relative(root, resolve(root, target))
  if (rel === '') return true
  const normalized = process.platform === 'win32' ? rel.toLowerCase() : rel
  return !normalized.startsWith('..') && !isAbsolute(normalized)
}
