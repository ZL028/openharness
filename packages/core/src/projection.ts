import type { Message, ToolUseBlock, UserBlock } from '@openharness/llm'
import type { SessionEvent } from './events.ts'

export const MISSING_RESULT_TEXT = 'Tool call was interrupted before it produced a result.'

export function systemReminder(text: string): string {
  return `<system-reminder>\n${text}\n</system-reminder>`
}

export function compactionPreamble(summary: string): string {
  return `This conversation continues from an earlier part that was compacted to save context. Summary of everything before this point:\n\n${summary}`
}

/**
 * Projects the session log into the message history the model sees.
 *
 * Invariants the API requires and this projection guarantees:
 * - every assistant `tool_use` is answered by a `tool_result` in the next user message
 *   (missing ones, e.g. after a crash, are filled with an "interrupted" result);
 * - tool results come before any text in that user message;
 * - consecutive user-side events merge into one user message;
 * - a compaction event replaces everything before it with its summary.
 */
export function deriveMessages(events: readonly SessionEvent[]): Message[] {
  let messages: Message[] = []
  let pending: UserBlock[] = []
  let open: ToolUseBlock[] = []
  const answered = new Set<string>()

  const repair = () => {
    for (const call of open) {
      if (!answered.has(call.id)) pending.push({ type: 'tool_result', tool_use_id: call.id, content: MISSING_RESULT_TEXT, is_error: true })
    }
    open = []
  }
  const flush = () => {
    if (pending.length === 0) return
    const results = pending.filter((block) => block.type === 'tool_result')
    const rest = pending.filter((block) => block.type !== 'tool_result')
    messages.push({ role: 'user', content: [...results, ...rest] })
    pending = []
  }

  for (const event of events) {
    switch (event.type) {
      case 'user_message':
        if (event.source === 'system') {
          pending.push(...event.content.map((block) => (block.type === 'text' ? { ...block, text: systemReminder(block.text) } : block)))
        } else pending.push(...event.content)
        break
      case 'tool_result':
        answered.add(event.callId)
        pending.push({
          type: 'tool_result',
          tool_use_id: event.callId,
          content: event.content,
          ...(event.isError ? { is_error: true } : {}),
        })
        break
      case 'assistant_message':
        if (event.content.length === 0) break
        repair()
        flush()
        messages.push({ role: 'assistant', content: event.content })
        open = event.content.filter((block): block is ToolUseBlock => block.type === 'tool_use')
        break
      case 'compaction':
        messages = []
        pending = [{ type: 'text', text: compactionPreamble(event.summary) }]
        open = []
        break
      default:
        break
    }
  }
  repair()
  flush()
  return messages
}
