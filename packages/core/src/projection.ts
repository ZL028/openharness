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
export const OFFLOADED_IMAGE_TEXT = '[image removed from context to save space; capture a new screenshot if you need to see it again]'

/** Latest offload cutoff: images in events with a lower seq are no longer sent to the model. */
export function imageCutoff(events: readonly SessionEvent[]): number {
  let cutoff = 0
  for (const event of events) if (event.type === 'image_offload') cutoff = Math.max(cutoff, event.beforeSeq)
  return cutoff
}

function offloadImages<T extends UserBlock>(blocks: T[]): T[] {
  return blocks.map((block) => {
    if (block.type === 'image') return { type: 'text', text: OFFLOADED_IMAGE_TEXT } as T
    if (block.type === 'tool_result' && Array.isArray(block.content)) {
      return { ...block, content: block.content.map((part) => (part.type === 'image' ? { type: 'text' as const, text: OFFLOADED_IMAGE_TEXT } : part)) }
    }
    return block
  })
}

/** Sessions without a logged selection ran on DeepSeek. */
export const DEFAULT_PROVIDER_ID = 'deepseek'

/** seq of the last switch to a different provider; thinking before it is dropped. */
function thinkingCutoff(events: readonly SessionEvent[]): number {
  let provider = DEFAULT_PROVIDER_ID
  let cutoff = -1
  for (const event of events) {
    if (event.type !== 'model_switch' || event.provider === provider) continue
    provider = event.provider
    cutoff = event.seq
  }
  return cutoff
}

export function deriveMessages(events: readonly SessionEvent[]): Message[] {
  const cutoff = imageCutoff(events)
  const thinkingBefore = thinkingCutoff(events)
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
      case 'user_message': {
        const content = event.seq < cutoff ? offloadImages(event.content) : event.content
        if (event.source === 'system') {
          pending.push(...content.map((block) => (block.type === 'text' ? { ...block, text: systemReminder(block.text) } : block)))
        } else pending.push(...content)
        break
      }
      case 'tool_result': {
        answered.add(event.callId)
        const block: UserBlock = {
          type: 'tool_result',
          tool_use_id: event.callId,
          content: event.content,
          ...(event.isError ? { is_error: true } : {}),
        }
        pending.push(...(event.seq < cutoff ? offloadImages([block]) : [block]))
        break
      }
      case 'assistant_message': {
        const content = event.seq < thinkingBefore ? event.content.filter((block) => block.type !== 'thinking') : event.content
        if (content.length === 0) break
        repair()
        flush()
        messages.push({ role: 'assistant', content })
        open = content.filter((block): block is ToolUseBlock => block.type === 'tool_use')
        break
      }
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
