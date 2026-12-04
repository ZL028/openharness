/**
 * Wire types shared by the server and browser clients. This package must stay
 * environment-neutral: no Node APIs, no runtime dependencies.
 */

export type PermissionModeName = 'read-only' | 'workspace-write' | 'full-access'
export type TurnEndReasonName = 'completed' | 'cancelled' | 'max_steps' | 'max_tokens' | 'error'

export interface WireUsage {
  inputTokens: number
  cacheReadTokens: number
  outputTokens: number
}

export interface WireTodo {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
}

/** One event of a session's activity, live or replayed from the log. */
export type WireEvent =
  | { type: 'user_message'; text: string; source: 'user' | 'steer' }
  | { type: 'turn_start'; turn: number }
  | { type: 'thinking_delta'; text: string }
  | { type: 'text_delta'; text: string }
  | { type: 'assistant_message'; usage: WireUsage }
  | { type: 'tool_call'; id: string; name: string; label: string; input: unknown }
  | { type: 'tool_output'; id: string; text: string }
  | { type: 'tool_result'; id: string; name: string; text: string; isError: boolean; durationMs: number; images?: string[] }
  | { type: 'step_retry'; attempt: number; error: string }
  | { type: 'plan_mode'; active: boolean }
  | { type: 'compaction_start'; tokensBefore: number }
  | { type: 'compaction'; trigger: 'auto' | 'manual'; tokensBefore: number; summary: string }
  | { type: 'subagent'; callId: string; sessionId: string; event: WireEvent }
  | { type: 'notice'; text: string }
  | { type: 'goal'; objective: string; status: 'active' | 'complete' | 'blocked'; round: number; summary?: string }
  | { type: 'turn_end'; turn: number; reason: TurnEndReasonName; usage: WireUsage; error?: string }

export interface SessionStatus {
  running: boolean
  planMode: boolean
  mode: PermissionModeName
  provider: string
  model: string
  effort: string
  fast: boolean
  contextTokens: number
  /** Context size at which the session compacts automatically. */
  compactAt: number
}

export interface SessionSummaryView {
  id: string
  cwd: string
  title: string
  createdAt: string
  updatedAt: string
  running: boolean
  pinned: boolean
  profile: ProfileName
  /** main: a segment of the assistant's continuous conversation (not listed as a session). */
  thread?: 'main'
  previous?: string
  incognito?: boolean
}

/** A session's history read straight from its log, for rendering older segments read-only. */
export interface SessionHistoryView {
  sessionId: string
  title: string
  createdAt: string
  updatedAt: string
  snapshot: WireEvent[]
}

export interface DirListing {
  /** Absolute path being listed; empty for the root view (drives / home). */
  path: string
  parent: string | null
  dirs: Array<{ name: string; path: string }>
}

export type InteractionRequest =
  | { requestId: string; sessionId: string; kind: 'approval'; callId: string; tool: string; reason: string; target: string; rememberable: boolean }
  | { requestId: string; sessionId: string; kind: 'plan'; plan: string }
  | { requestId: string; sessionId: string; kind: 'questions'; questions: Array<{ question: string; options?: string[] }> }
  | { requestId: string; sessionId: string; kind: 'location'; reason: string }

export type InteractionResponse =
  | { kind: 'approval'; decision: 'allow_once' | 'allow_always' | 'reject'; feedback?: string }
  | { kind: 'plan'; approved: boolean; feedback?: string }
  | { kind: 'questions'; answers: string[] }
  | { kind: 'location'; position: { latitude: number; longitude: number; accuracy?: number } | null; error?: string }

export type ProfileName = 'engineering' | 'assistant'
export type MemoryCategoryName = 'basic' | 'life' | 'tech' | 'people' | 'project'

export interface MemoryView {
  id: number
  kind: 'profile' | 'fact' | 'project'
  /** basic / life / tech / people / project, shared by both modes. */
  category: MemoryCategoryName
  /** Not recalled after this time (temporary plans). */
  expiresAt: string | null
  content: string
  project: string | null
  origin: 'auto' | 'user' | 'model'
  pinned: boolean
  sourceSession: string | null
  createdAt: string
  updatedAt: string
}

export interface SessionHitView {
  sessionId: string
  title: string
  snippet: string
}

export interface SessionOpened {
  sessionId: string
  cwd: string
  title: string
  profile: ProfileName
  incognito: boolean
  thread?: 'main'
  status: SessionStatus
  /** The session's history as events; fold them with `applyEvent` exactly like live ones. */
  snapshot: WireEvent[]
  pending: InteractionRequest[]
}

export interface SessionStatsView {
  turns: number
  steps: number
  usage: WireUsage
  cacheHitRate: number
  costUsd: number
  costWithoutCacheUsd: number
  toolCalls: number
  toolErrors: number
  byTool: Array<{ name: string; calls: number; errors: number; avgMs: number }>
  approvals: { allowed: number; rejected: number }
  compactions: number
}

export interface McpServerView {
  name: string
  connected: boolean
  tools: number
  error?: string
}

/**
 * Bumped whenever methods or payloads change. The client compares it with the server's so a
 * stale server (started before an update) shows a restart hint instead of failing calls.
 */
export const PROTOCOL_VERSION = 8

export interface AppSettingsView {
  fullAccessNoConfirm: boolean
  hiddenWorkspaces: string[]
  memoryEnabled: boolean
  spendLimit: number | null
  /** Engineering project folders added by the user (sessions are grouped by folder). */
  projects: string[]
}

export interface ServerInfo {
  version: string
  protocol: number
  defaultCwd: string
  model: string
  effort: string
  platform: string
  /** Default model for new sessions. */
  selection: ModelSelectionView
}

export type ProtocolName = 'anthropic' | 'openai-chat' | 'openai-responses' | 'gemini'
export type EffortName = 'low' | 'medium' | 'high' | 'max'

export interface ModelSelectionView {
  provider: string
  model: string
  thinking: boolean
  effort: EffortName
  fast?: boolean
}

export interface ModelInfoView {
  id: string
  name?: string
  contextWindow?: number
  thinking?: boolean
  vision?: boolean
  /** Resolved by the server (preset data, vendor rules, user overrides). */
  efforts: EffortName[]
  canDisable: boolean
  fast: boolean
  /** Added by the user in settings. */
  custom?: boolean
}

/** A model provider as the UI sees it. The API key itself is never sent, only a masked hint. */
export interface ProviderView {
  id: string
  name: string
  protocol: ProtocolName
  baseURL: string
  custom: boolean
  hasKey: boolean
  keyHint: string | null
  keyOptional: boolean
  keyFromEnv: boolean
  thinking: boolean
  models: ModelInfoView[]
  keyURL?: string
}
