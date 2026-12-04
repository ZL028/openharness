import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { ScheduleStore } from '@openharness/assistant'
import { CheckpointStore, costWithoutCache, estimateCostUsd, sessionStats, sessionTitle, type ApprovalAnswer, type ApprovalRequest, type Interaction, type PermissionMode, type SessionEvent } from '@openharness/core'
import type { ModelProvider } from '@openharness/llm'
import type {
  InteractionRequest,
  InteractionResponse,
  McpServerView,
  MemoryView,
  ProfileName,
  SessionHitView,
  CheckpointView,
  SessionHistoryView,
  GitChangesView,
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
import { harnessHome, type RunConfig } from '../config.ts'
import type { ModelRegistry } from '../models.ts'
import { applyExtraction, embedPending, extractMemories } from '@openharness/memory'
import { createRuntime, memoryStore, modelRegistry, sessionStore, type Runtime } from '../runtime.ts'
import { readSettings } from '../settings.ts'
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
  readonly schedules = new ScheduleStore(join(harnessHome(), 'schedules.json'))
  #timer: ReturnType<typeof setInterval> | undefined

  constructor(options: { config: RunConfig; broadcast: Broadcast; provider?: ModelProvider; registry?: ModelRegistry }) {
    this.#config = options.config
    this.#broadcast = options.broadcast
    this.#provider = options.provider
    this.registry = options.registry ?? modelRegistry(options.config)
    this.#backfill()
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

  async create(params: { cwd?: string; mode?: PermissionModeName; plan?: boolean; model?: ModelSelectionView; profile?: ProfileName; incognito?: boolean; thread?: 'main'; previous?: string }): Promise<SessionOpened> {
    const cwd = resolve(params.cwd?.trim() || this.#config.cwd)
    if (params.profile !== 'assistant' && (!existsSync(cwd) || !statSync(cwd).isDirectory())) throw new HubError(`目录不存在：${cwd}`, 'invalid')
    let live: LiveSession
    try {
      live = await this.#start({ ...this.#config, cwd, mode: params.mode ?? this.#config.mode, plan: false }, undefined, params.model, {
        ...(params.profile ? { profile: params.profile } : {}),
        ...(params.incognito ? { incognito: true } : {}),
        ...(params.thread ? { thread: params.thread } : {}),
        ...(params.previous ? { previous: params.previous } : {}),
      })
    } catch (error) {
      throw new HubError(error instanceof Error ? error.message : String(error), 'invalid')
    }
    if (params.plan) live.runtime.agent.setPlanMode(true)
    this.#broadcast('session/listChanged', {})
    return this.#opened(live)
  }

  /** Segments of the assistant's single main conversation, oldest first. */
  mainSegments(): SessionSummaryView[] {
    return this.list()
      .filter((s) => s.thread === 'main')
      .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  /** The current (newest) segment of the main conversation, created on first use. */
  async main(): Promise<SessionOpened> {
    const segments = this.mainSegments()
    const tip = segments.findLast((s) => !segments.some((o) => o.previous === s.id))
    return tip ? this.open(tip.id) : this.create({ profile: 'assistant', thread: 'main' })
  }

  /** A main-conversation segment is full when it was compacted and is still over 60% of the window. */
  #shouldRoll(live: LiveSession): boolean {
    const { session, agent, selection } = live.runtime
    if (session.meta.thread !== 'main' || !session.events.some((e) => e.type === 'compaction')) return false
    return agent.contextTokens() > this.registry.contextWindow(selection) * 0.6
  }

  /**
   * Continues the main conversation in a fresh segment: same thread, a recap of the previous segment
   * as the first system note (memories carry over through recall). The old runtime is released.
   */
  async rollMain(sessionId: string): Promise<SessionOpened> {
    const live = await this.#ensure(sessionId)
    const previous = live.runtime.session
    if (previous.meta.thread !== 'main') throw new HubError('只有助手主对话可以换段', 'invalid')
    if (live.runtime.agent.running) throw new HubError('正在执行，稍后再试', 'conflict')
    const compaction = previous.events.findLast((e) => e.type === 'compaction')
    const recap = [compaction?.type === 'compaction' ? compaction.summary : memoryStore().summary(sessionId), lastExchanges(previous.events.slice(compaction ? previous.events.lastIndexOf(compaction) : 0))]
      .filter(Boolean)
      .join('\n\nMost recent messages:\n')
    const opened = await this.create({ profile: 'assistant', thread: 'main', previous: sessionId })
    const next = this.#live.get(opened.sessionId)
    next?.runtime.session.append({
      type: 'user_message',
      source: 'system',
      content: [
        {
          type: 'text',
          text: `<conversation-continued>\nThis is the same ongoing conversation with the user, continued in a fresh context window. Carry on naturally; do not mention the switch. What came before:\n${recap || '(no recap available; rely on long-term memory)'}\n</conversation-continued>`,
        },
      ],
    })
    this.#broadcast('assistant/rolled', { from: sessionId, to: opened.sessionId })
    await live.runtime.close()
    this.#live.delete(sessionId)
    return opened
  }

  /** Read-only history of a session straight from its log (no runtime, no MCP servers started). */
  history(sessionId: string): SessionHistoryView {
    const summary = sessionStore().list().find((s) => s.id === sessionId)
    if (!summary) throw new HubError(`会话不存在：${sessionId}`, 'not_found')
    const live = this.#live.get(sessionId)
    const events = live ? live.runtime.session.events : sessionStore().load(sessionId)
    return { sessionId, title: summary.title, createdAt: summary.createdAt, updatedAt: summary.updatedAt, snapshot: snapshotEvents(events, () => '') }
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
    let roll = false
    live.turn = agent
      .runTurn(text, { signal: controller.signal })
      .then(async (result) => {
        if (result.reason !== 'completed') return
        const remembered = this.#remember(sessionId, live, text, result.text)
        if (this.#shouldRoll(live)) {
          // Memories from this segment must be saved before the next one starts recalling.
          await remembered
          roll = true
        }
      })
      .catch(() => undefined)
      .finally(() => {
        live.controller = undefined
        live.turnEvents = []
        this.#index(sessionId, live.runtime.session.events)
        this.#status(sessionId)
        this.#broadcast('session/listChanged', {})
        if (roll) void this.rollMain(sessionId).catch(() => undefined)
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
    memoryStore().forgetSession(sessionId)
    new CheckpointStore(join(harnessHome(), 'checkpoints', sessionId)).clear()
    this.#broadcast('session/listChanged', {})
    return { deleted }
  }

  /** Files each turn changed through file tools (snapshots taken before the first write). */
  async checkpoints(sessionId: string): Promise<CheckpointView[]> {
    return (await this.#ensure(sessionId)).runtime.checkpoints.list()
  }

  /** Puts files back as they were before 	urn (all files touched since, or one), and tells the model. */
  async restore(sessionId: string, turn: number | undefined, path?: string): Promise<{ restored: string[]; skipped: string[] }> {
    const live = await this.#ensure(sessionId)
    if (live.runtime.agent.running) throw new HubError('会话正在执行，请先停止再撤销', 'conflict')
    const store = live.runtime.checkpoints
    const from = turn ?? (path ? store.firstTurn(path) : undefined)
    if (from === undefined) throw new HubError('没有可恢复的检查点', 'invalid')
    const result = store.restore(from, path)
    if (result.restored.length) {
      live.runtime.session.append({
        type: 'user_message',
        source: 'system',
        content: [{ type: 'text', text: `The user reverted these files to their state before turn ${from}: ${result.restored.join(', ')}. Re-read them before any further edit.` }],
      })
    }
    return result
  }

  /** git status of the session folder plus, when asked, one file's diff against HEAD. */
  async changes(sessionId: string, path?: string): Promise<GitChangesView> {
    const cwd = sessionStore().list().find((s) => s.id === sessionId)?.cwd
    if (!cwd) throw new HubError(`会话不存在：${sessionId}`, 'not_found')
    const run = (dir: string, args: string[]) => new Promise<string>((ok, fail) => execFile('git', args, { cwd: dir, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (error, stdout) => (error ? fail(Object.assign(error, { stdout })) : ok(stdout))))
    let root: string
    try {
      root = resolve((await run(cwd, ['rev-parse', '--show-toplevel'])).trim())
    } catch {
      return { repo: false, files: [] }
    }
    // Porcelain paths are relative to the top level, so every command runs there.
    const git = (args: string[]) => run(root, args)
    const status = await git(['status', '--porcelain=v1', '-uall'])
    const files = status
      .split('\n')
      .filter(Boolean)
      .map((line) => ({ status: line.slice(0, 2).trim() || 'M', path: line.slice(3).replace(/^.* -> /, '').replace(/^"|"$/g, '') }))
    let diff: string | undefined
    if (path) {
      const entry = files.find((f) => f.path === path)
      diff = entry?.status === '??' ? (await git(['diff', '--no-index', '--', process.platform === 'win32' ? 'NUL' : '/dev/null', path]).catch((e: { stdout?: string }) => e.stdout ?? '')) : await git(['diff', 'HEAD', '--', path]).catch(() => git(['diff', '--', path]))
    }
    return { repo: true, root, files, ...(diff !== undefined ? { diff } : {}) }
  }

  /** Sidebar content search over the full-text index of conversations. */
  searchSessions(query: string): SessionHitView[] {
    const titles = new Map(sessionStore().list().map((s) => [s.id, s.title]))
    return memoryStore()
      .searchSessions(query)
      .filter((hit) => titles.has(hit.sessionId))
      .map((hit) => ({ ...hit, title: titles.get(hit.sessionId) ?? '' }))
  }

  /** Indexes conversation text written since the last call (user messages and replies). */
  #index(sessionId: string, events: readonly SessionEvent[]): void {
    try {
      const store = memoryStore()
      const from = store.indexedSeq(sessionId)
      const texts: string[] = []
      for (const event of events) {
        if (event.seq <= from) continue
        if (event.type === 'user_message' && event.source === 'user') texts.push(...event.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])))
        if (event.type === 'assistant_message') texts.push(...event.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])))
      }
      const last = events.at(-1)?.seq ?? from
      if (last > from) store.indexText(sessionId, texts, last)
    } catch {
      // the index is rebuildable; never fail a turn over it
    }
  }

  /** Index sessions written before this server started (and by the CLI). */
  #backfill(): void {
    setTimeout(() => {
      const store = sessionStore()
      for (const summary of store.list()) {
        try {
          if (memoryStore().indexedSeq(summary.id) < 0) this.#index(summary.id, store.load(summary.id))
        } catch {
          // skip unreadable sessions
        }
      }
    }, 0).unref()
  }

  /**
   * After a completed turn: one cheap model call (thinking off) extracts durable memories and
   * updates the session summary. Runs in the background; failures only skip memory.
   */
  async #remember(sessionId: string, live: LiveSession, userText: string, assistantText: string): Promise<void> {
    const memory = live.runtime.memory
    // An injected provider means a scripted test run: no side calls.
    if (!memory || this.#provider || !readSettings().memoryEnabled) return
    try {
      const selection = live.runtime.selection
      const project = live.runtime.profile === 'engineering' ? live.runtime.session.meta.cwd : null
      const extraction = await extractMemories({
        provider: this.registry.create(selection),
        model: selection.model,
        userText,
        assistantText,
        existing: [...memory.briefing({ project, limit: 40 }), ...memory.search(userText, { limit: 10, project })],
        previousSummary: memory.summary(sessionId),
        signal: AbortSignal.timeout(60_000),
      })
      if (!extraction) return
      const added = applyExtraction(memory, extraction, { sessionId, project })
      if (added.length) this.#broadcast('memory/saved', { sessionId, memories: added })
      void embedPending(memory, join(harnessHome(), 'models'))
    } catch {
      // best-effort: no key for the side call, network error, unparseable reply
    }
  }

  memories(query?: string, kind?: MemoryView['kind']): MemoryView[] {
    return memoryStore().list({ ...(query ? { query } : {}), ...(kind ? { kind } : {}) })
  }

  addMemory(content: string, kind: MemoryView['kind'], project?: string | null, category?: MemoryView['category']): MemoryView | null {
    const store = memoryStore()
    const added = store.add({ content, kind, ...(category ? { category } : {}), project: kind === 'project' || category === 'project' ? (project ?? null) : null, origin: 'user' })
    void embedPending(store, join(harnessHome(), 'models'))
    return added
  }

  updateMemory(id: number, patch: { content?: string; kind?: MemoryView['kind']; category?: MemoryView['category']; expiresAt?: string | null; pinned?: boolean }): MemoryView | null {
    const store = memoryStore()
    const updated = store.update(id, patch)
    void embedPending(store, join(harnessHome(), 'models'))
    return updated
  }

  deleteMemory(id: number, undo = false): { deleted: boolean } {
    return { deleted: memoryStore().delete(id, undo) }
  }

  clearMemories(): { cleared: boolean } {
    memoryStore().clear()
    return { cleared: true }
  }

  exportMemories(): { markdown: string } {
    return { markdown: memoryStore().exportMarkdown() }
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

  /** Runs due reminders and scheduled tasks every 30 s (only the long-running web server calls this). */
  startScheduler(intervalMs = 30_000): void {
    this.#timer ??= setInterval(() => void this.tick(), intervalMs)
    this.#timer.unref?.()
  }

  async tick(now = new Date()): Promise<void> {
    for (const entry of this.schedules.takeDue(now)) {
      if (entry.kind === 'reminder') {
        this.#broadcast('app/notify', { title: `提醒：${entry.title}`, body: entry.prompt ?? entry.title })
        continue
      }
      try {
        const opened = await this.create({ profile: 'assistant' })
        await this.send(opened.sessionId, `[定时任务：${entry.title}，第 ${entry.runs + 1} 次运行，${now.toLocaleString('zh-CN')}]\n${entry.prompt ?? entry.title}\n\n这是后台自动运行的任务，用户可能不在电脑前：需要告诉用户的结果用 notify_user 发送；需要用户操作的步骤（登录、付款等）不要执行，在通知里说明。`)
        this.#broadcast('app/notify', { title: `定时任务开始：${entry.title}`, body: '在新对话中运行，结果会另行通知', sessionId: opened.sessionId })
      } catch (error) {
        this.#broadcast('app/notify', { title: `定时任务失败：${entry.title}`, body: error instanceof Error ? error.message : String(error) })
      }
    }
  }

  async close(): Promise<void> {
    if (this.#timer) clearInterval(this.#timer)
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

  async #start(config: RunConfig, resume?: string, selection?: ModelSelectionView, extra: { profile?: ProfileName; incognito?: boolean; thread?: 'main'; previous?: string } = {}): Promise<LiveSession> {
    let sessionId = resume ?? ''
    const runtime = await createRuntime({
      config,
      registry: this.registry,
      ...extra,
      ...(resume ? { resume } : {}),
      ...(selection ? { selection } : {}),
      ...(this.#provider ? { provider: this.#provider } : {}),
      approvalHandler: (request, signal) => this.#approval(sessionId, request, signal),
      interaction: this.#interaction(() => sessionId),
      notify: (notice) => this.#broadcast('app/notify', { ...notice, sessionId }),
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
      profile: session.meta.profile ?? 'engineering',
      incognito: !!session.meta.incognito,
      ...(session.meta.thread ? { thread: session.meta.thread } : {}),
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
      locate: async (reason, signal) => {
        const response = await this.#ask({ requestId: randomUUID(), sessionId: sessionId(), kind: 'location', reason }, signal)
        return response.position
      },
    }
  }
}

/** The last few user / assistant messages of a segment, verbatim but trimmed, for the next segment's recap. */
function lastExchanges(events: readonly SessionEvent[], maxChars = 4000): string {
  const lines: string[] = []
  for (const event of events) {
    if (event.type === 'user_message' && event.source === 'user') lines.push(`USER: ${event.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join(' ')}`)
    if (event.type === 'assistant_message') {
      const text = event.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join(' ').trim()
      if (text) lines.push(`ASSISTANT: ${text}`)
    }
  }
  const out: string[] = []
  let size = 0
  for (const line of lines.toReversed()) {
    const clipped = line.length > 1200 ? `${line.slice(0, 1200)}…` : line
    if (size + clipped.length > maxChars) break
    out.unshift(clipped)
    size += clipped.length
  }
  return out.join('\n')
}