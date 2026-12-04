import type { ModelProvider } from '@openharness/llm'
import type { Memory, MemoryCategory, MemoryKind, MemoryStore } from './store.ts'

const EXTRACT_PROMPT = `You maintain the long-term memory of a personal assistant. From the latest exchange, decide what is worth remembering across future conversations, and update a one-paragraph summary of this conversation.

Remember only durable, reusable information about the user or their projects, in one of these categories:
- basic: who the user is (job and role, employer type, home city, usual places such as home or office, languages)
- life: interests and habits (hobbies, diet, travel and lodging preferences, memberships, routines, how they like answers)
- tech: technical background (languages, stack, tools, editor, coding conventions they prefer anywhere)
- people: people in their life (family members, colleagues: how the user refers to them and the relationship; no contact details)
- project: conventions of the current workspace only (tools, commands, rules, decisions)
For something only true for a while (a trip next week, a deadline), add "until": the last date it applies (YYYY-MM-DD).
If it updates an existing memory (the user changed jobs, moved, changed a preference), put that memory's id in "replaces" instead of adding a contradiction.
Do NOT remember: one-off task details, things only true for this moment, anything already in the existing memories, the user's current position or coordinates (a home city is fine), and never secrets (passwords, keys, tokens, ID / passport / card numbers, verification codes).
If the user corrects or revokes something in the existing memories, list its id in "forget".
Write memories as short standalone sentences in the user's language.

Reply with JSON only:
{"save":[{"content":"...","category":"basic|life|tech|people|project","until":"YYYY-MM-DD (optional)","replaces":id (optional)}],"forget":[ids],"summary":"..."}`

export interface Extraction {
  save: Array<{ content: string; kind: MemoryKind; category: MemoryCategory; until?: string; replaces?: number }>
  forget: number[]
  summary: string
}

function parse(text: string): Extraction | null {
  const json = /\{[\s\S]*\}/.exec(text.replace(/```(?:json)?/g, ''))?.[0]
  if (!json) return null
  try {
    const value = JSON.parse(json) as { save?: Array<Record<string, unknown>>; forget?: unknown[]; summary?: unknown }
    const categories = new Set<string>(['basic', 'life', 'tech', 'people', 'project'])
    const legacy: Record<string, MemoryCategory> = { profile: 'basic', fact: 'life', project: 'project' }
    const save: Extraction['save'] = []
    for (const s of value.save ?? []) {
      if (!s || typeof s.content !== 'string') continue
      const category = (categories.has(String(s.category)) ? s.category : legacy[String(s.kind)]) as MemoryCategory | undefined
      if (!category) continue
      const until = typeof s.until === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s.until) ? s.until : undefined
      const kind: MemoryKind = category === 'project' ? 'project' : until ? 'fact' : 'profile'
      save.push({ content: s.content, kind, category, ...(until ? { until } : {}), ...(Number.isInteger(s.replaces) ? { replaces: s.replaces as number } : {}) })
    }
    return {
      save: save.slice(0, 8),
      forget: (value.forget ?? []).filter((id): id is number => Number.isInteger(id)),
      summary: typeof value.summary === 'string' ? value.summary.slice(0, 1200) : '',
    }
  } catch {
    return null
  }
}

/**
 * One cheap model call after a turn (thinking off, no tools). The call is not part of the
 * session log: it reads the exchange and only writes to the memory store.
 */
export async function extractMemories(input: {
  provider: ModelProvider
  model: string
  userText: string
  assistantText: string
  existing: Memory[]
  previousSummary: string | null
  signal?: AbortSignal
}): Promise<Extraction | null> {
  const existing = input.existing.map((m) => `#${m.id} [${m.category}] ${m.content}`).join('\n') || '(none)'
  const body = [
    `Existing memories:\n${existing}`,
    `Conversation summary so far:\n${input.previousSummary ?? '(none)'}`,
    `Latest exchange:\nUSER: ${input.userText.slice(0, 6000)}\nASSISTANT: ${input.assistantText.slice(0, 6000)}`,
  ].join('\n\n')
  let text = ''
  for await (const event of input.provider.stream({
    model: input.model,
    system: EXTRACT_PROMPT,
    messages: [{ role: 'user', content: [{ type: 'text', text: body }] }],
    thinking: false,
    maxTokens: 1200,
    ...(input.signal ? { signal: input.signal } : {}),
  })) {
    if (event.type === 'done') text = event.response.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('')
  }
  return parse(text)
}

/** Applies an extraction; returns the memories that were actually added (for the "remembered" notice). */
export function applyExtraction(store: MemoryStore, extraction: Extraction, context: { sessionId: string; project: string | null }): Memory[] {
  for (const id of extraction.forget) store.delete(id)
  if (extraction.summary) store.setSummary(context.sessionId, extraction.summary)
  const added: Memory[] = []
  for (const item of extraction.save) {
    if (store.exists(item.content)) continue
    // An update replaces the old memory instead of leaving two contradicting ones.
    if (item.replaces !== undefined && store.get(item.replaces)) store.delete(item.replaces)
    const memory = store.add({
      content: item.content,
      kind: item.kind,
      category: item.category,
      ...(item.until ? { expiresAt: `${item.until}T23:59:59.999Z` } : {}),
      project: item.category === 'project' ? context.project : null,
      origin: 'auto',
      sourceSession: context.sessionId,
    })
    if (memory) added.push(memory)
  }
  return added
}

/**
 * Memory context appended to the conversation as a system note (never in the system prompt,
 * so the cached prefix is unchanged): the briefing on the first turn, then only memories
 * relevant to the new message that have not been shown yet.
 */
export function recallNote(
  store: MemoryStore,
  input: { text: string; project: string | null; first: boolean; shown: Set<number>; vector?: Float32Array | null; prefer?: MemoryCategory[]; getToKnow?: boolean },
): string | undefined {
  const picked = input.first ? store.briefing({ project: input.project }) : []
  for (const m of store.recall(input.text, { limit: 6, project: input.project, vector: input.vector ?? null, ...(input.prefer ? { prefer: input.prefer } : {}) }))
    if (!picked.some((p) => p.id === m.id)) picked.push(m)
  const fresh = picked.filter((m) => !input.shown.has(m.id))
  const related = input.first ? [] : store.searchSummaries(input.text, 2)
  // A personal assistant that knows almost nothing about the user should get to know them, lightly.
  const getToKnow = input.first && input.getToKnow && store.profileSize() < 3
  if (!fresh.length && !related.length && !getToKnow) return undefined
  for (const m of fresh) input.shown.add(m.id)
  store.touch(fresh.map((m) => m.id))
  const lines = [
    input.first ? 'Long-term memory about the user (from earlier conversations; use it, but the current message wins if they conflict):' : 'Possibly relevant long-term memory:',
    ...fresh.map((m) => `- #${m.id} [${m.category}] ${m.content}`),
    ...related.map((s) => `- earlier conversation ${s.sessionId}: ${s.summary}`),
    ...(getToKnow
      ? ['You still know little about the user. Help with what they asked first; then, only if it fits naturally, ask one light question about their work, city or interests (never a questionnaire), and remember the answer.']
      : []),
  ]
  return lines.join('\n')
}
