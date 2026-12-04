import type { AssistantBlock, ReasoningEffort, StopReason, ToolResultContent, Usage, UserBlock } from '@openharness/llm'

export const SESSION_FORMAT_VERSION = 1

export type GoalStatus = 'active' | 'complete' | 'blocked'

export type TurnEndReason = 'completed' | 'cancelled' | 'max_steps' | 'max_tokens' | 'error'

/**
 * Durable facts appended to the session log. The log is the single source of
 * truth: every model request is derived from it, and resume, replay and
 * statistics read the same events.
 */
export type SessionEventBody =
  | {
      type: 'session_meta'
      version: number
      sessionId: string
      cwd: string
      createdAt: string
      parent?: { sessionId: string; callId: string }
      /** assistant (personal tasks) or engineering (a project; the default). Fixed for the session. */
      profile?: 'engineering' | 'assistant'
      /** Nothing from this session goes into long-term memory. */
      incognito?: boolean
      /** main: a segment of the assistant's single continuous conversation; previous links the earlier segment. */
      thread?: 'main'
      previous?: string
    }
  /** A title chosen by the user; overrides the default (first user message). Log-only. */
  | { type: 'session_title'; title: string }
  /** Pinned sessions are listed first. Log-only. */
  | { type: 'session_pinned'; pinned: boolean }
  /** Permission mode from this point on (logged at creation and on change), restored on resume. */
  | { type: 'permission_mode'; mode: 'read-only' | 'workspace-write' | 'full-access' }
  /**
   * Model selection from this point on (also logged once at creation). After a switch to a
   * different provider, earlier thinking blocks are no longer sent: their signatures are
   * provider-specific.
   */
  | { type: 'model_switch'; provider: string; model: string; thinking: boolean; effort?: ReasoningEffort; fast?: boolean }
  | { type: 'turn_start'; turn: number }
  /** `system` messages are harness notices (mode changes, reminders) rendered as <system-reminder> text. */
  | { type: 'user_message'; content: UserBlock[]; source: 'user' | 'steer' | 'system' }
  | { type: 'assistant_message'; content: AssistantBlock[]; stopReason: StopReason; usage: Usage; model: string; durationMs: number; interrupted?: boolean }
  | { type: 'tool_result'; callId: string; name: string; content: ToolResultContent; isError: boolean; durationMs: number }
  | { type: 'approval'; callId: string; tool: string; decision: 'allowed' | 'rejected'; by: 'policy' | 'user' | 'session-rule'; reason?: string }
  | { type: 'plan_mode'; active: boolean }
  /** Replaces every earlier model-visible event with `summary` from this point on. */
  | { type: 'compaction'; summary: string; tokensBefore: number; trigger: 'auto' | 'manual'; usage: Usage }
  /** Images in events before eforeSeq are replaced by a placeholder in the model-visible history. */
  | { type: 'image_offload'; beforeSeq: number }
  | { type: 'goal'; objective: string; status: GoalStatus; round: number; summary?: string }
  | { type: 'model_error'; message: string; attempt: number }
  | { type: 'turn_end'; turn: number; reason: TurnEndReason; error?: string }

export type SessionEvent = SessionEventBody & { seq: number; ts: string }

export type SessionEventOf<T extends SessionEvent['type']> = Extract<SessionEvent, { type: T }>
