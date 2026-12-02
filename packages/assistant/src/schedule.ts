import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { defineTool, type ToolDefinition } from '@openharness/core'
import { z } from 'zod'

export interface ScheduleEntry {
  id: string
  /** reminder: just notify; task: run `prompt` in a new assistant conversation (watches, follow-ups). */
  kind: 'reminder' | 'task'
  title: string
  prompt?: string
  /** Next run, ISO time. */
  at: string
  /** Repeat interval in minutes; absent = once. */
  every?: number
  enabled: boolean
  createdAt: string
  lastRun?: string
  runs: number
}

export type Notify = (notice: { title: string; body: string }) => void

/** Reminders and scheduled tasks in ~/.openharness/schedules.json; the web server checks them every 30 s. */
export class ScheduleStore {
  constructor(readonly file: string) {}

  list(): ScheduleEntry[] {
    if (!existsSync(this.file)) return []
    try {
      return (JSON.parse(readFileSync(this.file, 'utf8')) as { entries?: ScheduleEntry[] }).entries ?? []
    } catch {
      return []
    }
  }

  #write(entries: ScheduleEntry[]): void {
    mkdirSync(dirname(this.file), { recursive: true })
    writeFileSync(this.file, `${JSON.stringify({ entries }, null, 2)}\n`, 'utf8')
  }

  add(entry: Omit<ScheduleEntry, 'id' | 'enabled' | 'createdAt' | 'runs'>): ScheduleEntry {
    const created: ScheduleEntry = { ...entry, id: randomUUID().slice(0, 8), enabled: true, createdAt: new Date().toISOString(), runs: 0 }
    this.#write([...this.list(), created])
    return created
  }

  cancel(id: string): boolean {
    const entries = this.list()
    const next = entries.filter((e) => e.id !== id)
    if (next.length === entries.length) return false
    this.#write(next)
    return true
  }

  /** Entries due at `now`; each is advanced (repeating) or disabled (one-off) before being returned, so it runs once. */
  takeDue(now = new Date()): ScheduleEntry[] {
    const entries = this.list()
    const due: ScheduleEntry[] = []
    for (const entry of entries) {
      if (!entry.enabled || Date.parse(entry.at) > now.getTime()) continue
      due.push({ ...entry })
      entry.lastRun = now.toISOString()
      entry.runs++
      if (entry.every) {
        let next = Date.parse(entry.at)
        while (next <= now.getTime()) next += entry.every * 60_000
        entry.at = new Date(next).toISOString()
      } else entry.enabled = false
    }
    if (due.length) this.#write(entries.filter((e) => e.enabled || Date.now() - Date.parse(e.lastRun ?? e.createdAt) < 7 * 86_400_000))
    return due
  }
}

const describeEntry = (e: ScheduleEntry) =>
  `${e.id}: [${e.kind}] ${e.title} — ${e.enabled ? `next ${new Date(e.at).toLocaleString('zh-CN')}` : 'done'}${e.every ? `, every ${e.every} min` : ''}${e.prompt ? `\n    prompt: ${e.prompt.slice(0, 160)}` : ''}`

export function scheduleTools(store: ScheduleStore, notify: Notify): ToolDefinition[] {
  return [
    defineTool({
      name: 'schedule_add',
      description:
        'Schedule a reminder (just a notification) or a task (at that time a new conversation runs your prompt — use it for follow-ups and watches, e.g. check a hotel price every 6 hours and notify the user when it drops below a threshold). Resolve the time from the current local time note; for watches write a self-contained prompt that says when to call notify_user.',
      schema: z.object({
        kind: z.enum(['reminder', 'task']),
        title: z.string().min(2).max(80),
        at: z.string().describe('Local or ISO time of the first run, e.g. "2026-12-04T08:00:00+08:00"'),
        every: z.number().int().min(15).max(43_200).optional().describe('Repeat interval in minutes (min 15)'),
        prompt: z.string().max(4000).optional().describe('task: the full instruction for the future run; reminder: optional detail'),
      }),
      label: (input) => input.title,
      async execute(input) {
        const at = Date.parse(input.at)
        if (Number.isNaN(at)) return { content: `Cannot parse time "${input.at}"; use ISO 8601 with offset.`, isError: true }
        if (input.kind === 'task' && !input.prompt) return { content: 'A task needs a prompt.', isError: true }
        const entry = store.add({ kind: input.kind, title: input.title, at: new Date(at).toISOString(), ...(input.every ? { every: input.every } : {}), ...(input.prompt ? { prompt: input.prompt } : {}) })
        return { content: `Scheduled ${describeEntry(entry)}. It runs while OpenHarness is open (the desktop app keeps running in the tray).` }
      },
    }),
    defineTool({
      name: 'schedule_list',
      description: 'List reminders and scheduled tasks.',
      schema: z.object({}),
      concurrencySafe: true,
      async execute() {
        const entries = store.list()
        return { content: entries.length ? entries.map(describeEntry).join('\n') : '(nothing scheduled)' }
      },
    }),
    defineTool({
      name: 'schedule_cancel',
      description: 'Cancel a reminder or scheduled task by id.',
      schema: z.object({ id: z.string().min(1).max(40) }),
      async execute(input) {
        return store.cancel(input.id) ? { content: `Cancelled ${input.id}.` } : { content: `No schedule ${input.id}.`, isError: true }
      },
    }),
    defineTool({
      name: 'notify_user',
      description: 'Send the user a desktop notification — for results of scheduled tasks and watches (e.g. the price dropped), or when a long task finishes. Keep it short and specific.',
      schema: z.object({ title: z.string().min(2).max(60), body: z.string().min(2).max(300) }),
      label: (input) => input.title,
      async execute(input) {
        notify(input)
        return { content: 'Notification sent.' }
      },
    }),
  ]
}
