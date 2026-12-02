import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { looksSensitive } from './sensitive.ts'

export type MemoryKind = 'profile' | 'fact' | 'project'
export type MemoryOrigin = 'auto' | 'user' | 'model'

export interface Memory {
  id: number
  kind: MemoryKind
  content: string
  /** Workspace path for project memories. */
  project: string | null
  origin: MemoryOrigin
  pinned: boolean
  sourceSession: string | null
  createdAt: string
  updatedAt: string
  lastUsedAt: string | null
}

export interface SessionHit {
  sessionId: string
  snippet: string
}

interface MemoryRow {
  id: number
  kind: MemoryKind
  content: string
  project: string | null
  origin: MemoryOrigin
  pinned: number
  source_session: string | null
  created_at: string
  updated_at: string
  last_used_at: string | null
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS memories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  content TEXT NOT NULL,
  project TEXT,
  origin TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  source_session TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_used_at TEXT
);
CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(content, content='memories', content_rowid='id', tokenize='trigram');
CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
  INSERT INTO memories_fts(rowid, content) VALUES (new.id, new.content);
END;
CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
  INSERT INTO memories_fts(memories_fts, rowid, content) VALUES ('delete', old.id, old.content);
END;
CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE OF content ON memories BEGIN
  INSERT INTO memories_fts(memories_fts, rowid, content) VALUES ('delete', old.id, old.content);
  INSERT INTO memories_fts(rowid, content) VALUES (new.id, new.content);
END;
CREATE TABLE IF NOT EXISTS rejected (hash TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS summaries (session_id TEXT PRIMARY KEY, summary TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE VIRTUAL TABLE IF NOT EXISTS session_text USING fts5(session_id UNINDEXED, text, tokenize='trigram');
CREATE TABLE IF NOT EXISTS indexed (session_id TEXT PRIMARY KEY, seq INTEGER NOT NULL);
`

function now(): string {
  return new Date().toISOString()
}

/** Normalised fingerprint, so a memory the user undid is not extracted again. */
function fingerprint(content: string): string {
  return createHash('sha256').update(content.replace(/\s+/g, '').toLowerCase()).digest('hex').slice(0, 32)
}

function toMemory(row: MemoryRow): Memory {
  return {
    id: row.id,
    kind: row.kind,
    content: row.content,
    project: row.project,
    origin: row.origin,
    pinned: row.pinned === 1,
    sourceSession: row.source_session,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastUsedAt: row.last_used_at,
  }
}

/**
 * FTS5 query for free text. The index uses trigrams, so Chinese runs (written without spaces)
 * become overlapping three-character windows: "帮我订酒店" matches "订酒店要含早" via "订酒店".
 */
function ftsQuery(query: string): string | null {
  const grams = new Set<string>()
  for (const term of query.split(/[\s,，。；;、？?！!：:（）()]+/).filter(Boolean)) {
    const chars = [...term]
    if (/[\u3400-\u9fff]/.test(term) && chars.length > 3) for (let i = 0; i + 3 <= chars.length; i++) grams.add(chars.slice(i, i + 3).join(''))
    else if (chars.length >= 3) grams.add(term)
  }
  const list = [...grams].slice(0, 32)
  return list.length ? list.map((t) => `"${t.replace(/"/g, '""')}"`).join(' OR ') : null
}

/**
 * Long-term memory in ~/.openharness/memory.db (Node's built-in SQLite). Session logs stay the
 * source of truth for conversations; this file holds distilled memories, session summaries and
 * a full-text index of conversation text, all rebuildable except memories edited by hand.
 */
export class MemoryStore {
  readonly #db: DatabaseSync

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
    this.#db = new DatabaseSync(path)
    this.#db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000;')
    this.#db.exec(SCHEMA)
  }

  close(): void {
    this.#db.close()
  }

  /** Adds a memory unless it is sensitive, previously undone, or a duplicate. Returns it, or null. */
  add(input: { content: string; kind?: MemoryKind; project?: string | null; origin: MemoryOrigin; sourceSession?: string | null; pinned?: boolean }): Memory | null {
    const content = input.content.replace(/\s+/g, ' ').trim()
    if (!content || content.length > 500 || looksSensitive(content)) return null
    if (input.origin === 'auto' && this.#db.prepare('SELECT 1 FROM rejected WHERE hash = ?').get(fingerprint(content))) return null
    const duplicate = this.#db.prepare('SELECT id FROM memories WHERE content = ?').get(content) as { id: number } | undefined
    if (duplicate) return this.get(duplicate.id)
    const t = now()
    const result = this.#db
      .prepare('INSERT INTO memories (kind, content, project, origin, pinned, source_session, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(input.kind ?? 'fact', content, input.project ?? null, input.origin, input.pinned ? 1 : 0, input.sourceSession ?? null, t, t)
    return this.get(Number(result.lastInsertRowid))
  }

  exists(content: string): boolean {
    return !!this.#db.prepare('SELECT 1 FROM memories WHERE content = ?').get(content.replace(/\s+/g, ' ').trim())
  }

  get(id: number): Memory | null {
    const row = this.#db.prepare('SELECT * FROM memories WHERE id = ?').get(id) as MemoryRow | undefined
    return row ? toMemory(row) : null
  }

  update(id: number, patch: { content?: string; kind?: MemoryKind; pinned?: boolean }): Memory | null {
    const current = this.get(id)
    if (!current) return null
    const content = patch.content?.replace(/\s+/g, ' ').trim() ?? current.content
    if (!content || looksSensitive(content)) return current
    this.#db
      .prepare('UPDATE memories SET content = ?, kind = ?, pinned = ?, updated_at = ? WHERE id = ?')
      .run(content, patch.kind ?? current.kind, (patch.pinned ?? current.pinned) ? 1 : 0, now(), id)
    return this.get(id)
  }

  /** Deletes a memory; with `reject`, automatic extraction will not add it again. */
  delete(id: number, reject = false): boolean {
    const current = this.get(id)
    if (!current) return false
    if (reject) this.#db.prepare('INSERT OR IGNORE INTO rejected (hash) VALUES (?)').run(fingerprint(current.content))
    this.#db.prepare('DELETE FROM memories WHERE id = ?').run(id)
    return true
  }

  clear(): void {
    this.#db.exec('DELETE FROM memories; DELETE FROM rejected;')
  }

  list(options: { query?: string; kind?: MemoryKind; limit?: number } = {}): Memory[] {
    const limit = options.limit ?? 500
    if (options.query?.trim()) return this.search(options.query, { limit, ...(options.kind ? { kind: options.kind } : {}) })
    const rows = (
      options.kind
        ? this.#db.prepare('SELECT * FROM memories WHERE kind = ? ORDER BY pinned DESC, updated_at DESC LIMIT ?').all(options.kind, limit)
        : this.#db.prepare('SELECT * FROM memories ORDER BY pinned DESC, updated_at DESC LIMIT ?').all(limit)
    ) as unknown as MemoryRow[]
    return rows.map(toMemory)
  }

  /** Full-text search (trigram), with a substring fallback for short Chinese queries. */
  search(query: string, options: { limit?: number; kind?: MemoryKind; project?: string | null } = {}): Memory[] {
    const limit = options.limit ?? 10
    const fts = ftsQuery(query)
    let rows: MemoryRow[] = []
    if (fts) {
      rows = this.#db
        .prepare('SELECT m.* FROM memories_fts f JOIN memories m ON m.id = f.rowid WHERE memories_fts MATCH ? ORDER BY bm25(memories_fts) LIMIT ?')
        .all(fts, limit * 3) as unknown as MemoryRow[]
    }
    if (rows.length === 0) {
      const terms = query.split(/\s+/).filter(Boolean).slice(0, 5)
      if (terms.length) {
        rows = this.#db
          .prepare(`SELECT * FROM memories WHERE ${terms.map(() => 'content LIKE ?').join(' OR ')} ORDER BY updated_at DESC LIMIT ?`)
          .all(...terms.map((t) => `%${t}%`), limit * 3) as unknown as MemoryRow[]
      }
    }
    return rows
      .map(toMemory)
      .filter((m) => (!options.kind || m.kind === options.kind) && (m.kind !== 'project' || options.project === undefined || m.project === options.project))
      .slice(0, limit)
  }

  /** What every new session starts with: profile and pinned memories, then the most recent facts. */
  briefing(options: { project?: string | null; limit?: number } = {}): Memory[] {
    const limit = options.limit ?? 30
    const rows = this.#db
      .prepare(
        `SELECT * FROM memories
         WHERE kind != 'project' OR project = ?
         ORDER BY pinned DESC, (kind = 'profile') DESC, (kind = 'project') DESC, updated_at DESC
         LIMIT ?`,
      )
      .all(options.project ?? '', limit) as unknown as MemoryRow[]
    return rows.map(toMemory)
  }

  touch(ids: number[]): void {
    const statement = this.#db.prepare('UPDATE memories SET last_used_at = ? WHERE id = ?')
    const t = now()
    for (const id of ids) statement.run(t, id)
  }

  setSummary(sessionId: string, summary: string): void {
    this.#db
      .prepare('INSERT INTO summaries (session_id, summary, updated_at) VALUES (?, ?, ?) ON CONFLICT(session_id) DO UPDATE SET summary = excluded.summary, updated_at = excluded.updated_at')
      .run(sessionId, summary.trim(), now())
  }

  summary(sessionId: string): string | null {
    const row = this.#db.prepare('SELECT summary FROM summaries WHERE session_id = ?').get(sessionId) as { summary: string } | undefined
    return row?.summary ?? null
  }

  /** Summaries of other sessions related to a query ("the hotel we picked last time"). */
  searchSummaries(query: string, limit = 3): Array<{ sessionId: string; summary: string }> {
    const terms = query.split(/[\s,，。？?]+/).filter((t) => [...t].length >= 2).slice(0, 6)
    if (!terms.length) return []
    const rows = this.#db
      .prepare(`SELECT session_id, summary FROM summaries WHERE ${terms.map(() => 'summary LIKE ?').join(' OR ')} ORDER BY updated_at DESC LIMIT ?`)
      .all(...terms.map((t) => `%${t}%`), limit) as Array<{ session_id: string; summary: string }>
    return rows.map((r) => ({ sessionId: r.session_id, summary: r.summary }))
  }

  /** Last indexed event seq of a session (for incremental indexing). */
  indexedSeq(sessionId: string): number {
    const row = this.#db.prepare('SELECT seq FROM indexed WHERE session_id = ?').get(sessionId) as { seq: number } | undefined
    return row?.seq ?? -1
  }

  indexText(sessionId: string, texts: string[], upToSeq: number): void {
    const insert = this.#db.prepare('INSERT INTO session_text (session_id, text) VALUES (?, ?)')
    for (const text of texts) if (text.trim()) insert.run(sessionId, text.slice(0, 20_000))
    this.#db.prepare('INSERT INTO indexed (session_id, seq) VALUES (?, ?) ON CONFLICT(session_id) DO UPDATE SET seq = excluded.seq').run(sessionId, upToSeq)
  }

  forgetSession(sessionId: string): void {
    this.#db.prepare('DELETE FROM session_text WHERE session_id = ?').run(sessionId)
    this.#db.prepare('DELETE FROM indexed WHERE session_id = ?').run(sessionId)
    this.#db.prepare('DELETE FROM summaries WHERE session_id = ?').run(sessionId)
  }

  /** Sessions whose conversation text matches, with a short snippet around the hit. */
  searchSessions(query: string, limit = 20): SessionHit[] {
    const q = query.trim()
    if (!q) return []
    const fts = ftsQuery(q)
    const rows = (
      fts
        ? this.#db.prepare("SELECT session_id, snippet(session_text, 1, '[', ']', '…', 16) AS snippet FROM session_text WHERE session_text MATCH ? ORDER BY bm25(session_text) LIMIT ?").all(fts, limit * 4)
        : this.#db.prepare('SELECT session_id, substr(text, max(1, instr(text, ?) - 20), 60) AS snippet FROM session_text WHERE text LIKE ? LIMIT ?').all(q, `%${q}%`, limit * 4)
    ) as Array<{ session_id: string; snippet: string }>
    const seen = new Set<string>()
    const hits: SessionHit[] = []
    for (const row of rows) {
      if (seen.has(row.session_id)) continue
      seen.add(row.session_id)
      hits.push({ sessionId: row.session_id, snippet: row.snippet.replace(/\s+/g, ' ').trim() })
      if (hits.length >= limit) break
    }
    return hits
  }

  /** Markdown export of all memories, for backup or review. */
  exportMarkdown(): string {
    const labels: Record<MemoryKind, string> = { profile: '关于我', fact: '事实与笔记', project: '项目' }
    const all = this.list({ limit: 100_000 })
    const lines = ['# OpenHarness 长期记忆', '', `导出时间：${new Date().toLocaleString('zh-CN')}`, '']
    for (const kind of ['profile', 'fact', 'project'] as const) {
      const items = all.filter((m) => m.kind === kind)
      if (!items.length) continue
      lines.push(`## ${labels[kind]}`, '')
      for (const m of items) lines.push(`- ${m.content}${m.project ? `（${m.project}）` : ''}${m.pinned ? '（置顶）' : ''}`)
      lines.push('')
    }
    return lines.join('\n')
  }
}
