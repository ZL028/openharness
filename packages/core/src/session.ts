import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { SESSION_FORMAT_VERSION, type SessionEvent, type SessionEventBody, type SessionEventOf } from './events.ts'

export interface SessionStore {
  append(sessionId: string, event: SessionEvent): void
  load(sessionId: string): SessionEvent[]
  list(): SessionSummary[]
  /** Removes a session and the subagent sessions it started. Returns false if it did not exist. */
  delete?(sessionId: string): boolean
}

/** The user-chosen title if any, else the first user message. */
export function sessionTitle(events: readonly SessionEvent[]): string {
  const custom = events.findLast((event) => event.type === 'session_title')
  if (custom?.type === 'session_title') return custom.title
  const firstUser = events.find((event) => event.type === 'user_message' && event.source === 'user')
  const text = firstUser?.type === 'user_message' ? (firstUser.content.find((b) => b.type === 'text')?.text ?? '') : ''
  return text.replace(/\s+/g, ' ').slice(0, 80)
}

export interface SessionSummary {
  id: string
  cwd: string
  createdAt: string
  updatedAt: string
  title: string
  pinned: boolean
  profile: 'engineering' | 'assistant'
  /** Segment of the assistant's main conversation (hidden from session lists). */
  thread?: 'main'
  previous?: string
  incognito?: boolean
}

const summaryExtras = (meta: SessionEventOf<'session_meta'>) => ({
  ...(meta.thread ? { thread: meta.thread } : {}),
  ...(meta.previous ? { previous: meta.previous } : {}),
  ...(meta.incognito ? { incognito: true } : {}),
})

const ACTIVITY = new Set<SessionEvent['type']>(['user_message', 'assistant_message', 'tool_result', 'turn_end'])

/** Last conversational activity, so merely opening or renaming a session does not reorder the list. */
export function sessionUpdatedAt(events: readonly SessionEvent[], fallback: string): string {
  return events.findLast((event) => ACTIVITY.has(event.type))?.ts ?? fallback
}

export function sessionPinned(events: readonly SessionEvent[]): boolean {
  const last = events.findLast((event) => event.type === 'session_pinned')
  return last?.type === 'session_pinned' && last.pinned
}

export class Session {
  readonly id: string
  readonly #events: SessionEvent[]
  readonly #store: SessionStore | undefined

  private constructor(id: string, events: SessionEvent[], store: SessionStore | undefined) {
    this.id = id
    this.#events = events
    this.#store = store
  }

  static create(options: { cwd: string; store?: SessionStore; id?: string; parent?: { sessionId: string; callId: string }; profile?: 'engineering' | 'assistant'; incognito?: boolean; thread?: 'main'; previous?: string }): Session {
    const id = options.id ?? newSessionId()
    const session = new Session(id, [], options.store)
    session.append({
      type: 'session_meta',
      version: SESSION_FORMAT_VERSION,
      sessionId: id,
      cwd: options.cwd,
      createdAt: new Date().toISOString(),
      ...(options.parent ? { parent: options.parent } : {}),
      ...(options.profile === 'assistant' ? { profile: 'assistant' as const } : {}),
      ...(options.incognito ? { incognito: true } : {}),
      ...(options.thread ? { thread: options.thread } : {}),
      ...(options.previous ? { previous: options.previous } : {}),
    })
    return session
  }

  get store(): SessionStore | undefined {
    return this.#store
  }

  static load(store: SessionStore, id: string): Session {
    const events = store.load(id)
    const meta = events[0]
    if (meta?.type !== 'session_meta') throw new Error(`Session ${id} has no metadata`)
    if (meta.version > SESSION_FORMAT_VERSION) throw new Error(`Session ${id} uses a newer format (v${meta.version})`)
    return new Session(id, events, store)
  }

  get events(): readonly SessionEvent[] {
    return this.#events
  }

  get meta(): SessionEventOf<'session_meta'> {
    return this.#events[0] as SessionEventOf<'session_meta'>
  }

  get turnCount(): number {
    return this.#events.filter((event) => event.type === 'turn_start').length
  }

  append(body: SessionEventBody): SessionEvent {
    const event = { ...body, seq: this.#events.length, ts: new Date().toISOString() } as SessionEvent
    this.#events.push(event)
    this.#store?.append(this.id, event)
    return event
  }
}

const pad = (n: number) => String(n).padStart(2, '0')

export function newSessionId(now = new Date()): string {
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  return `${stamp}-${randomBytes(3).toString('hex')}`
}

/** One JSONL file per session; each line is one event, appended synchronously so order survives crashes. */
export class JsonlSessionStore implements SessionStore {
  readonly dir: string

  constructor(dir: string) {
    this.dir = dir
  }

  path(sessionId: string): string {
    return join(this.dir, `${sessionId}.jsonl`)
  }

  append(sessionId: string, event: SessionEvent): void {
    mkdirSync(this.dir, { recursive: true })
    appendFileSync(this.path(sessionId), `${JSON.stringify(event)}\n`, 'utf8')
  }

  load(sessionId: string): SessionEvent[] {
    const file = this.path(sessionId)
    if (!existsSync(file)) throw new Error(`Session not found: ${sessionId}`)
    const events: SessionEvent[] = []
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue
      try {
        events.push(JSON.parse(line) as SessionEvent)
      } catch {
        // A torn final line from a crash is dropped; everything before it is intact.
        break
      }
    }
    return events
  }

  list(): SessionSummary[] {
    if (!existsSync(this.dir)) return []
    const summaries: SessionSummary[] = []
    for (const name of readdirSync(this.dir)) {
      if (!name.endsWith('.jsonl')) continue
      const id = name.slice(0, -'.jsonl'.length)
      try {
        const events = this.load(id)
        const meta = events[0]
        // Subagent sessions are reached through their parent, not listed on their own.
        if (meta?.type !== 'session_meta' || meta.parent) continue
        summaries.push({
          id,
          cwd: meta.cwd,
          createdAt: meta.createdAt,
          updatedAt: sessionUpdatedAt(events, meta.createdAt),
          title: sessionTitle(events),
          pinned: sessionPinned(events),
          profile: meta.profile ?? 'engineering',
          ...summaryExtras(meta),
        })
      } catch {
        // skip unreadable sessions
      }
    }
    return summaries.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  delete(sessionId: string): boolean {
    const file = this.path(sessionId)
    if (!existsSync(file)) return false
    // Child (subagent) sessions only make sense with their parent.
    for (const name of readdirSync(this.dir)) {
      if (!name.endsWith('.jsonl') || name === `${sessionId}.jsonl`) continue
      try {
        const first = readFileSync(join(this.dir, name), 'utf8').split('\n', 1)[0] ?? ''
        const meta = JSON.parse(first) as { type?: string; parent?: { sessionId?: string } }
        if (meta.type === 'session_meta' && meta.parent?.sessionId === sessionId) rmSync(join(this.dir, name), { force: true })
      } catch {
        // ignore unreadable files
      }
    }
    rmSync(file, { force: true })
    return true
  }
}

export class MemorySessionStore implements SessionStore {
  readonly sessions = new Map<string, SessionEvent[]>()

  append(sessionId: string, event: SessionEvent): void {
    const events = this.sessions.get(sessionId) ?? []
    events.push(structuredClone(event))
    this.sessions.set(sessionId, events)
  }

  load(sessionId: string): SessionEvent[] {
    const events = this.sessions.get(sessionId)
    if (!events) throw new Error(`Session not found: ${sessionId}`)
    return structuredClone(events)
  }

  list(): SessionSummary[] {
    return [...this.sessions.entries()].map(([id, events]) => {
      const meta = events[0] as SessionEventOf<'session_meta'>
      return { id, cwd: meta.cwd, createdAt: meta.createdAt, updatedAt: sessionUpdatedAt(events, meta.createdAt), title: sessionTitle(events), pinned: sessionPinned(events), profile: meta.profile ?? 'engineering', ...summaryExtras(meta) }
    })
  }
}
