import type { Message, ModelProvider, ToolSpec, Usage } from '@openharness/llm'
import { emptyUsage } from '@openharness/llm'

export interface CompactionOptions {
  /** Compact automatically before a step once the previous request used this many input tokens. */
  autoThresholdTokens: number
}

export const DEFAULT_COMPACTION: CompactionOptions = { autoThresholdTokens: 200_000 }

const SUMMARY_INSTRUCTIONS = `Write a summary of the conversation so far so that work can continue in a fresh context without the original messages. The next reader is you, with no other memory of this session.

Include, in this order:
1. The user's requests and goals, quoting the most recent request verbatim.
2. Key decisions, constraints and user preferences (including anything the user rejected).
3. Files read or changed, with paths and what matters about them; important commands and their outcomes.
4. Current state: what is done, what is in progress, the latest todo list if any.
5. The exact next step.

Be concrete and complete; omit pleasantries. Do not call tools. Write in the user's language.`

/**
 * Summarises the current history with one model call. The request reuses the
 * conversation's system prompt, tool definitions and history (so its prefix hits
 * the cache; tool_use blocks also require the definitions), forbids tool calls,
 * and appends the instruction as a final user message.
 */
export async function summarizeHistory(options: {
  provider: ModelProvider
  model: string
  system: string
  messages: Message[]
  tools: ToolSpec[]
  signal: AbortSignal
  focus?: string
}): Promise<{ summary: string; usage: Usage }> {
  const messages: Message[] = [...options.messages]
  const instruction = options.focus ? `${SUMMARY_INSTRUCTIONS}\n\nPay particular attention to: ${options.focus}` : SUMMARY_INSTRUCTIONS
  const last = messages.at(-1)
  if (last?.role === 'user') messages[messages.length - 1] = { role: 'user', content: [...last.content, { type: 'text', text: instruction }] }
  else messages.push({ role: 'user', content: [{ type: 'text', text: instruction }] })

  let summary = ''
  let usage = emptyUsage()
  for await (const event of options.provider.stream({ model: options.model, system: options.system, messages, tools: options.tools, toolChoice: 'none', thinking: false, signal: options.signal })) {
    if (event.type === 'done') {
      usage = event.response.usage
      summary = event.response.content.map((block) => (block.type === 'text' ? block.text : '')).join('')
    }
  }
  if (!summary.trim()) throw new Error('Compaction produced an empty summary')
  return { summary: summary.trim(), usage }
}
