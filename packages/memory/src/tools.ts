import { defineTool, type ToolDefinition } from '@openharness/core'
import { z } from 'zod'
import type { MemoryStore } from './store.ts'

/**
 * Tools the model uses to read and write long-term memory. They only touch the local memory
 * database, so they need no approval; secrets are refused by the store.
 */
export function memoryTools(store: MemoryStore, options: { project: string | null; enabled: () => boolean }): ToolDefinition[] {
  return [
    defineTool({
      name: 'memory_save',
      description:
        'Save a durable fact about the user or this project to long-term memory, so future sessions know it (preferences, standing facts, project conventions). Keep it to one short sentence in the user\'s language. Never save secrets (passwords, keys, ID or card numbers).',
      schema: z.object({
        content: z.string().min(2).max(300).describe('One self-contained sentence, e.g. "Prefers hotels with breakfast included"'),
        kind: z.enum(['profile', 'fact', 'project']).optional().describe('profile: about the user; fact: other durable facts; project: conventions of the current workspace'),
        category: z.enum(['basic', 'life', 'tech', 'people', 'project']).optional().describe('basic: job, city, places; life: interests, habits, diet, travel; tech: languages, stack, tools, coding style; people: people in their life; project: this workspace'),
        until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('For temporary facts (a trip next week): the date after which it no longer applies'),
      }),
      label: (input) => input.content,
      async execute(input, context) {
        if (!options.enabled()) return { content: 'Long-term memory is turned off for this session; nothing was saved.', isError: true }
        const kind = input.category === 'project' ? 'project' : (input.kind ?? (input.category ? 'profile' : 'fact'))
        const memory = store.add({
          content: input.content,
          kind,
          ...(input.category ? { category: input.category } : {}),
          ...(input.until ? { expiresAt: `${input.until}T23:59:59.999Z` } : {}),
          project: kind === 'project' ? options.project : null,
          origin: 'model',
          sourceSession: context.sessionId,
        })
        return memory ? { content: `Saved memory #${memory.id}.` } : { content: 'Not saved: empty, too long, or looks like sensitive data.', isError: true }
      },
    }),
    defineTool({
      name: 'memory_search',
      description: 'Search long-term memory and summaries of past sessions, e.g. user preferences or what was decided last time.',
      schema: z.object({ query: z.string().min(1).describe('Keywords in the user\'s language') }),
      concurrencySafe: true,
      label: (input) => input.query,
      async execute(input) {
        const memories = store.search(input.query, { limit: 10, project: options.project })
        const sessions = store.searchSummaries(input.query, 5)
        if (!memories.length && !sessions.length) return { content: 'No matching memories.' }
        const lines = [
          ...memories.map((m) => `#${m.id} [${m.category}] ${m.content}`),
          ...sessions.map((s) => `session ${s.sessionId}: ${s.summary}`),
        ]
        store.touch(memories.map((m) => m.id))
        return { content: lines.join('\n') }
      },
    }),
    defineTool({
      name: 'memory_forget',
      description: 'Delete a memory that is wrong or that the user asked to forget (use the #id from memory_search).',
      schema: z.object({ id: z.number().int().positive() }),
      label: (input) => `#${input.id}`,
      async execute(input) {
        return store.delete(input.id, true) ? { content: `Forgot memory #${input.id}.` } : { content: `No memory #${input.id}.`, isError: true }
      },
    }),
  ]
}
