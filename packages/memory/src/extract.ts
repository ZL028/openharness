import type { ModelProvider } from '@openharness/llm'
import type { Memory, MemoryKind, MemoryStore } from './store.ts'

const EXTRACT_PROMPT = `You maintain the long-term memory of a personal assistant. From the latest exchange, decide what is worth remembering across future conversations, and update a one-paragraph summary of this conversation.

Remember only durable, reusable information about the user or their projects:
- profile: who the user is and stable preferences (home city, travel and lodging preferences, diet, how they like answers, loyalty memberships, which bank issues their cards)
- fact: other lasting facts (deadlines, appointments, plans, important decisions and their outcome)
- project: conventions of the current workspace (tools, commands, rules, decisions)
Do NOT remember: one-off task details, things only true for this moment, anything already in the existing memories, the user's current position or coordinates (a home city is fine), and never secrets (passwords, keys, tokens, ID / passport / card numbers, verification codes).
If the user corrects or revokes something in the existing memories, list its id in "forget".
Write memories as short standalone sentences in the user's language.

Reply with JSON only:
{"save":[{"content":"...","kind":"profile|fact|project"}],"forget":[ids],"summary":"..."}`

export interface Extraction {
  save: Array<{ content: string; kind: MemoryKind }>
  forget: number[]
  summary: string
}

function parse(text: string): Extraction | null {
  const json = /\{[\s\S]*\}/.exec(text.replace(/```(?:json)?/g, ''))?.[0]
  if (!json) return null
  try {
    const value = JSON.parse(json) as Partial<Extraction>
    const kinds = new Set<MemoryKind>(['profile', 'fact', 'project'])
    return {
      save: (value.save ?? []).filter((s) => s && typeof s.content === 'string' && kinds.has(s.kind)).slice(0, 8),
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
  const existing = input.existing.map((m) => `#${m.id} [${m.kind}] ${m.content}`).join('\n') || '(none)'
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
    const memory = store.add({ content: item.content, kind: item.kind, project: item.kind === 'project' ? context.project : null, origin: 'auto', sourceSession: context.sessionId })
    if (memory) added.push(memory)
  }
  return added
}

/**
 * Memory context appended to the conversation as a system note (never in the system prompt,
 * so the cached prefix is unchanged): the briefing on the first turn, then only memories
 * relevant to the new message that have not been shown yet.
 */
export function recallNote(store: MemoryStore, input: { text: string; project: string | null; first: boolean; shown: Set<number> }): string | undefined {
  const picked = input.first ? store.briefing({ project: input.project }) : []
  for (const m of store.search(input.text, { limit: 6, project: input.project })) if (!picked.some((p) => p.id === m.id)) picked.push(m)
  const fresh = picked.filter((m) => !input.shown.has(m.id))
  const related = input.first ? [] : store.searchSummaries(input.text, 2)
  if (!fresh.length && !related.length) return undefined
  for (const m of fresh) input.shown.add(m.id)
  store.touch(fresh.map((m) => m.id))
  const lines = [
    input.first ? 'Long-term memory about the user (from earlier conversations; use it, but the current message wins if they conflict):' : 'Possibly relevant long-term memory:',
    ...fresh.map((m) => `- #${m.id} [${m.kind}] ${m.content}`),
    ...related.map((s) => `- earlier conversation ${s.sessionId}: ${s.summary}`),
  ]
  return lines.join('\n')
}
