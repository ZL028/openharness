import { resultText, type AgentEvent, type SessionEvent } from '@openharness/core'
import { addUsage, emptyUsage, type ToolResultContent, type Usage } from '@openharness/llm'
import type { WireEvent } from '@openharness/protocol'

/** Images in a tool result as data URLs, so the UI can show screenshots. */
function imagesOf(content: ToolResultContent): { images?: string[] } {
  if (typeof content === 'string') return {}
  const images = content.flatMap((block) => (block.type === 'image' ? [`data:${block.source.media_type};base64,${block.source.data}`] : []))
  return images.length ? { images } : {}
}

/** Maps a live agent event to its wire form; UI-irrelevant events map to null. */
export function toWire(event: AgentEvent): WireEvent | null {
  switch (event.type) {
    case 'turn_start':
    case 'thinking_delta':
    case 'text_delta':
    case 'tool_output':
    case 'step_retry':
    case 'plan_mode':
    case 'notice':
      return event
    case 'goal':
      return { type: 'goal', objective: event.objective, status: event.status, round: event.round, ...(event.summary ? { summary: event.summary } : {}) }
    case 'tool_call':
      return { type: 'tool_call', id: event.id, name: event.name, label: event.label, input: event.input }
    case 'assistant_message':
      return { type: 'assistant_message', usage: event.usage }
    case 'tool_result':
      return { type: 'tool_result', id: event.id, name: event.name, text: resultText(event.content), isError: event.isError, durationMs: event.durationMs, ...imagesOf(event.content) }
    case 'compaction_start':
      return { type: 'compaction_start', tokensBefore: event.tokensBefore }
    case 'compaction':
      return { type: 'compaction', trigger: event.trigger, tokensBefore: event.tokensBefore, summary: event.summary }
    case 'subagent_event': {
      const inner = toWire(event.event)
      return inner ? { type: 'subagent', callId: event.callId, sessionId: event.sessionId, event: inner } : null
    }
    case 'turn_end':
      return { type: 'turn_end', turn: event.turn, reason: event.reason, usage: event.usage, ...(event.error ? { error: event.error } : {}) }
    default:
      return null
  }
}

/**
 * Re-expresses a durable session log as the wire events a live client would
 * have seen, so history and live updates share one reducer in the browser.
 */
export function snapshotEvents(events: readonly SessionEvent[], labelOf: (tool: string, input: unknown) => string): WireEvent[] {
  const out: WireEvent[] = []
  let turnUsage: Usage = emptyUsage()
  for (const event of events) {
    switch (event.type) {
      case 'turn_start':
        turnUsage = emptyUsage()
        out.push({ type: 'turn_start', turn: event.turn })
        break
      case 'user_message': {
        if (event.source === 'system') break
        const text = event.content.map((block) => (block.type === 'text' ? block.text : '')).join('\n')
        out.push({ type: 'user_message', text, source: event.source })
        break
      }
      case 'assistant_message':
        turnUsage = addUsage(turnUsage, event.usage)
        for (const block of event.content) {
          if (block.type === 'thinking' && block.thinking) out.push({ type: 'thinking_delta', text: block.thinking })
          else if (block.type === 'text' && block.text) out.push({ type: 'text_delta', text: block.text })
        }
        out.push({ type: 'assistant_message', usage: event.usage })
        for (const block of event.content) {
          if (block.type === 'tool_use') out.push({ type: 'tool_call', id: block.id, name: block.name, label: labelOf(block.name, block.input), input: block.input })
        }
        break
      case 'tool_result':
        out.push({ type: 'tool_result', id: event.callId, name: event.name, text: resultText(event.content), isError: event.isError, durationMs: event.durationMs, ...imagesOf(event.content) })
        break
      case 'plan_mode':
        out.push({ type: 'plan_mode', active: event.active })
        break
      case 'goal':
        out.push({ type: 'goal', objective: event.objective, status: event.status, round: event.round, ...(event.summary ? { summary: event.summary } : {}) })
        break
      case 'compaction':
        turnUsage = addUsage(turnUsage, event.usage)
        out.push({ type: 'compaction', trigger: event.trigger, tokensBefore: event.tokensBefore, summary: event.summary })
        break
      case 'turn_end':
        out.push({ type: 'turn_end', turn: event.turn, reason: event.reason, usage: turnUsage, ...(event.error ? { error: event.error } : {}) })
        break
      default:
        break
    }
  }
  return out
}
