import type { AssistantBlock, StopReason, ToolResultContent, Usage, UserBlock } from '@openharness/llm'

export const SESSION_FORMAT_VERSION = 1

export type TurnEndReason = 'completed' | 'cancelled' | 'max_steps' | 'max_tokens' | 'error'

/**
 * Durable facts appended to the session log. The log is the single source of
 * truth: every model request is derived from it, and resume, replay and
 * statistics read the same events.
 */
export type SessionEventBody =
  | { type: 'session_meta'; version: number; sessionId: string; cwd: string; createdAt: string }
  | { type: 'turn_start'; turn: number }
  | { type: 'user_message'; content: UserBlock[]; source: 'user' | 'steer' }
  | { type: 'assistant_message'; content: AssistantBlock[]; stopReason: StopReason; usage: Usage; model: string; durationMs: number; interrupted?: boolean }
  | { type: 'tool_result'; callId: string; name: string; content: ToolResultContent; isError: boolean; durationMs: number }
  | { type: 'approval'; callId: string; tool: string; decision: 'allowed' | 'rejected'; by: 'policy' | 'user' | 'session-rule'; reason?: string }
  | { type: 'model_error'; message: string; attempt: number }
  | { type: 'turn_end'; turn: number; reason: TurnEndReason; error?: string }

export type SessionEvent = SessionEventBody & { seq: number; ts: string }

export type SessionEventOf<T extends SessionEvent['type']> = Extract<SessionEvent, { type: T }>
