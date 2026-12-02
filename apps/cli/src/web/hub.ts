import { randomUUID } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { costWithoutCache, estimateCostUsd, sessionStats, sessionTitle, type ApprovalAnswer, type ApprovalRequest, type Interaction, type PermissionMode } from '@openharness/core'
import type { ModelProvider } from '@openharness/llm'
import type {
  InteractionRequest,
  InteractionResponse,
  McpServerView,
  ModelSelectionView,
  NotificationName,
  Notifications,
  PermissionModeName,
  SessionOpened,
  SessionStatsView,
  SessionStatus,
  SessionSummaryView,
  WireEvent,
} from '@openharness/protocol'
import type { RunConfig } from '../config.ts'
import type { ModelRegistry } from '../models.ts'
import { createRuntime, modelRegistry, sessionStore, type Runtime } from '../runtime.ts'
import { snapshotEvents, toWire } from './wire.ts'

export type Broadcast = <N extends NotificationName>(method: N, params: Notifications[N]) => void

interface LiveSession {
  runtime: Runtime
  controller?: AbortController
  turn?: Promise<unknown>
  /** Wire events of the running turn, so a client opening mid-turn also sees partial output. */
  turnEvents: WireEvent[]
}

interface Pending {
  request: InteractionRequest
  resolve: (response: InteractionResponse) => void
}

export class HubError extends Error {
  constructor(
    message: string,
    readonly code: 'not_found' | 'conflict' | 'invalid',
  ) {
    super(message)
  }
}

/**
 * Owns the live sessions of a web server process: one agent runtime per open
 * session, fan-out of their events, and the human-in-the-loop requests that
 * any connected client may answer.
 */
export class SessionHub {
  readonly #config: RunConfig
  readonly #provider: ModelProvider | undefined
  readonly #broadcast: Broadcast
  readonly #live = new Map<string, LiveSession>()
  readonly #opening = new Map<string, Promise<LiveSession>>()
  readonly #pending = new Map<string, Pending>()
  readonly registry: ModelRegistry

  constructor(options: { config: RunConfig; broadcast: Broadcast; provider?: ModelProvider; registry?: ModelRegistry }) {
    this.#config = options.config
    this.#broadcast = options.broadcast
    this.#provider = options.provider
    this.registry = options.registry ?? modelRegistry(options.config)
  }

  async setModel(sessionId: string, selection: ModelSelectionView): Promise<SessionStatus> {
    const live = await this.#ensure(sessionId)
    try {
      live.runtime.switchModel(selection)
    } catch (error) {
      throw new HubError(error instanceof Error ? error.message : String(error), 'invalid')
    }
    return this.#status(sessionId)
  }

  list(): SessionSummaryView[] {
    return sessionStore()
      .list()
      .map((s) => ({ ...s, running: this.#live.get(s.id)?.runtime.agent.running ?? false }))
  }

  async create(params: { cwd?: string; mode?: PermissionModeName; plan?: boolean; model?: ModelSelectionView }): Promise<SessionOpened> {
    const cwd = resolve(params.cwd?.trim() || this.#config.cwd)
    if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw new HubError(`目录不存在：${cwd}`, 'invalid')
    let live: LiveSession
    try {
      live = await this.#start({ ...this.#config, cwd, mode: params.mode ?? this.#config.mode, plan: false }, undefined, params.model)
    } catch (error) {
      throw new HubError(error instanceof Error ? error.message : String(error), 'invalid')
    }
    if (params.plan) live.runtime.agent.setPlanMode(true)
    this.#broadcast('session/listChanged', {})
    return this.#opened(live)
  }

  async open(sessionId: string): Promise<SessionOpened> {
    return this.#opened(await this.#ensure(sessionId))
  }

  async send(sessionId: string, text: string): Promise<{ steered: boolean }> {
    const live = await this.#ensure(sessionId)
    const { agent } = live.runtime
    if (agent.running) {
      agent.steer(text)
      this.#event(sessionId, { type: 'user_message', text, source: 'steer' })
      return { steered: true }
    }
    const controller = new AbortController()
    live.controller = controller
    live.turnEvents = []
    this.#event(sessionId, { type: 'user_message', text, source: 'user' })
    live.turn = agent
      .runTurn(text, { signal: controller.signal })
      .catch(() => undefined)
      .finally(() => {
        live.controller = undefined
        live.turnEvents = []
        this.#status(sessionId)
        this.#broadcast('session/listChanged', {})
      })
    this.#status(sessionId)
    return { steered: false }
  }

  cancel(sessionId: string): { cancelled: boolean } {
    const live = this.#live.get(sessionId)
    if (!live?.controller || live.controller.signal.aborted) return { cancelled: false }
    live.controller.abort()
    return { cancelled: true }
  }

  async setMode(sessionId: string, mode: PermissionModeName): Promise<SessionStatus> {
    const live = await this.#ensure(sessionId)
    live.runtime.setMode(mode as PermissionMode)
    return this.#status(sessionId)
  }

  async setPlanMode(sessionId: string, active: boolean): Promise<SessionStatus> {
    const live = await this.#ensure(sessionId)
    live.runtime.agent.setPlanMode(active)
    return this.#status(sessionId)
  }

  async compact(sessionId: string, focus?: string): Promise<SessionStatus> {
    const live = await this.#ensure(sessionId)
    if (live.runtime.agent.running) throw new HubError('会话正在执行，请稍后再压缩', 'conflict')
    await live.runtime.agent.compact(focus ? { focus } : {})
    return this.#status(sessionId)
  }

  async mcp(sessionId: string): Promise<McpServerView[]> {
    const live = await this.#ensure(sessionId)
    return live.runtime.mcp.status.map((s) => ({ name: s.name, connected: s.connected, tools: s.tools.length, ...(s.error ? { error: s.error } : {}) }))
  }

  async rename(sessionId: string, title: string): Promise<{ title: string }> {
    const live = await this.#ensure(sessionId)
    const clean = title.replace(/\s+/g, ' ').trim().slice(0, 80)
    if (!clean) throw new HubError('标题不能为空', 'invalid')
    live.runtime.session.append({ type: 'session_title', title: clean })
    this.#broadcast('session/listChanged', {})
    return { title: clean }
  }

  async pin(sessionId: string, pinned: boolean): Promise<{ pinned: boolean }> {
    const live = await this.#ensure(sessionId)
    live.runtime.session.append({ type: 'session_pinned', pinned })
    this.#broadcast('session/listChanged', {})
    return { pinned }
  }

  async delete(sessionId: string): Promise<{ deleted: boolean }> {
    const live = this.#live.get(sessionId)
    if (live?.runtime.agent.running) throw new HubError('会话正在执行，请先停止再删除', 'conflict')
    if (live) {
      await live.runtime.close()
      this.#live.delete(sessionId)
    }
    const deleted = sessionStore().delete(sessionId)
    this.#broadcast('session/listChanged', {})
    return { deleted }
  }

  async stats(sessionId: string): Promise<SessionStatsView> {
    const live = await this.#ensure(sessionId)
    const stats = sessionStats(live.runtime.session.events)
    return {
      turns: stats.turns,
      steps: stats.steps,
      usage: stats.usage,
      cacheHitRate: stats.cacheHitRate,
      costUsd: estimateCostUsd(stats.usage),
      costWithoutCacheUsd: costWithoutCache(stats.usage),
      toolCalls: stats.toolCalls,
      toolErrors: stats.toolErrors,
      byTool: Object.entries(stats.byTool)
        .map(([name, t]) => ({ name, calls: t.calls, errors: t.errors, avgMs: Math.round(t.totalMs / t.calls) }))
        .toSorted((a, b) => b.calls - a.calls),
      approvals: { allowed: stats.approvals.allowed, rejected: stats.approvals.rejected },
      compactions: stats.compactions,
    }
  }

  respond(requestId: string, response: InteractionResponse): { accepted: boolean } {
    const pending = this.#pending.get(requestId)
    if (!pending || pending.request.kind !== response.kind) return { accepted: false }
    this.#pending.delete(requestId)
    this.#broadcast('interaction/resolved', { requestId, sessionId: pending.request.sessionId })
    pending.resolve(response)
    return { accepted: true }
  }

  async close(): Promise<void> {
    for (const live of this.#live.values()) live.controller?.abort()
    await Promise.all([...this.#live.values()].map(async (live) => {
      await live.turn
      await live.runtime.close()
    }))
    this.#live.clear()
  }

  async #ensure(sessionId: string): Promise<LiveSession> {
    const live = this.#live.get(sessionId)
    if (live) return live
    const opening = this.#opening.get(sessionId)
    if (opening) return opening
    if (!sessionStore().list().some((s) => s.id === sessionId)) throw new HubError(`会话不存在：${sessionId}`, 'not_found')
    const promise = this.#start(this.#config, sessionId).finally(() => this.#opening.delete(sessionId))
    this.#opening.set(sessionId, promise)
    return promise
  }

  async #start(config: RunConfig, resume?: string, selection?: ModelSelectionView): Promise<LiveSession> {
    let sessionId = resume ?? ''
    const runtime = await createRuntime({
      config,
      registry: this.registry,
      ...(resume ? { resume } : {}),
      ...(selection ? { selection } : {}),
      ...(this.#provider ? { provider: this.#provider } : {}),
      approvalHandler: (request, signal) => this.#approval(sessionId, request, signal),
      interaction: this.#interaction(() => sessionId),
      onEvent: (event) => {
        const wire = toWire(event)
        if (wire) this.#event(sessionId, wire)
        if (event.type === 'turn_start' || event.type === 'assistant_message' || event.type === 'plan_mode' || event.type === 'compaction') this.#status(sessionId)
      },
    })
    sessionId = runtime.session.id
    const live: LiveSession = { runtime, turnEvents: [] }
    this.#live.set(sessionId, live)
    return live
  }

  #opened(live: LiveSession): SessionOpened {
    const { session, agent } = live.runtime
    const id = session.id
    const labels = new Map(agent.tools.map((tool) => [tool.name, tool]))
    const labelOf = (name: string, input: unknown) => {
      const tool = labels.get(name)
      const parsed = tool?.schema.safeParse(input)
      return tool?.label && parsed?.success ? tool.label(parsed.data) : ''
    }
    // Mid-turn: completed history from the log, then the running turn exactly as live clients saw it.
    let snapshot: WireEvent[]
    const turnStart = session.events.findLastIndex((e) => e.type === 'turn_start')
    if (agent.running && live.turnEvents.length > 0 && turnStart >= 0) {
      snapshot = [...snapshotEvents(session.events.slice(0, turnStart), labelOf), ...live.turnEvents]
    } else snapshot = snapshotEvents(session.events, labelOf)
    return {
      sessionId: id,
      cwd: session.meta.cwd,
      title: sessionTitle(session.events),
      status: this.#statusOf(live),
      snapshot,
      pending: [...this.#pending.values()].map((p) => p.request).filter((r) => r.sessionId === id),
    }
  }

  #statusOf(live: LiveSession): SessionStatus {
    const { agent, permissions } = live.runtime
    return {
      running: agent.running,
      planMode: agent.planMode,
      mode: permissions.mode,
      provider: live.runtime.selection.provider,
      model: agent.model,
      effort: agent.thinking ? (agent.effort ?? 'high') : 'off',
      fast: agent.fast,
      contextTokens: agent.contextTokens(),
      compactAt: agent.compactAt ?? 0,
    }
  }

  #status(sessionId: string): SessionStatus {
    const live = this.#live.get(sessionId)
    if (!live) throw new HubError(`会话不存在：${sessionId}`, 'not_found')
    const status = this.#statusOf(live)
    this.#broadcast('session/status', { sessionId, status })
    return status
  }

  #event(sessionId: string, event: WireEvent): void {
    const live = this.#live.get(sessionId)
    if (live?.controller) live.turnEvents.push(event)
    this.#broadcast('session/event', { sessionId, event })
  }

  #ask<K extends InteractionRequest['kind']>(request: InteractionRequest & { kind: K }, signal: AbortSignal): Promise<Extract<InteractionResponse, { kind: K }>> {
    return new Promise((resolvePromise, reject) => {
      const onAbort = () => {
        if (!this.#pending.delete(request.requestId)) return
        this.#broadcast('interaction/resolved', { requestId: request.requestId, sessionId: request.sessionId })
        reject(signal.reason ?? new Error('cancelled'))
      }
      if (signal.aborted) return onAbort()
      signal.addEventListener('abort', onAbort, { once: true })
      this.#pending.set(request.requestId, {
        request,
        resolve: (response) => {
          signal.removeEventListener('abort', onAbort)
          resolvePromise(response as Extract<InteractionResponse, { kind: K }>)
        },
      })
      this.#broadcast('interaction/request', request)
    })
  }

  async #approval(sessionId: string, request: ApprovalRequest, signal: AbortSignal): Promise<ApprovalAnswer> {
    const target = request.request.kind === 'execute' ? request.request.command : request.request.kind === 'write' ? request.request.paths.join('\n') : request.request.summary
    const response = await this.#ask(
      { requestId: randomUUID(), sessionId, kind: 'approval', callId: request.callId, tool: request.tool, reason: request.reason, target, rememberable: request.rememberable },
      signal,
    )
    return { decision: response.decision, ...(response.feedback ? { feedback: response.feedback } : {}) }
  }

  #interaction(sessionId: () => string): Interaction {
    return {
      reviewPlan: async (plan, signal) => {
        const response = await this.#ask({ requestId: randomUUID(), sessionId: sessionId(), kind: 'plan', plan }, signal)
        return { approved: response.approved, ...(response.feedback ? { feedback: response.feedback } : {}) }
      },
      askQuestions: async (questions, signal) => {
        const response = await this.#ask({ requestId: randomUUID(), sessionId: sessionId(), kind: 'questions', questions }, signal)
        return response.answers
      },
    }
  }
}
