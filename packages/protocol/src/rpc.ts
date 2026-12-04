import type {
  InteractionRequest,
  InteractionResponse,
  McpServerView,
  PermissionModeName,
  ServerInfo,
  SessionOpened,
  AppSettingsView,
  DirListing,
  EffortName,
  MemoryView,
  ModelInfoView,
  ProfileName,
  SessionHitView,
  SessionHistoryView,
  ModelSelectionView,
  ProtocolName,
  ProviderView,
  SessionStatsView,
  SessionStatus,
  SessionSummaryView,
  WireEvent,
} from './wire.ts'

/**
 * JSON-RPC 2.0 over one WebSocket. Clients call methods; the server pushes
 * notifications. Human-in-the-loop prompts are notifications answered with
 * `interaction/respond`, so any connected tab can answer and the first wins.
 */
export interface Methods {
  'server/info': { params: Record<string, never>; result: ServerInfo }
  'session/list': { params: Record<string, never>; result: SessionSummaryView[] }
  'session/create': { params: { cwd?: string; mode?: PermissionModeName; plan?: boolean; model?: ModelSelectionView; profile?: ProfileName; incognito?: boolean }; result: SessionOpened }
  /** The assistant's single main conversation: the current segment (created on first use) and all segments. */
  'assistant/main': { params: Record<string, never>; result: SessionOpened }
  'assistant/segments': { params: Record<string, never>; result: SessionSummaryView[] }
  /** Continue the main conversation in a fresh context now (also done automatically when it is full). */
  'assistant/roll': { params: { sessionId: string }; result: SessionOpened }
  /** Read-only history of any session from its log (older main-conversation segments, archived chats). */
  'session/history': { params: { sessionId: string }; result: SessionHistoryView }
  'memory/list': { params: { query?: string; kind?: MemoryView['kind'] }; result: MemoryView[] }
  'memory/add': { params: { content: string; kind: MemoryView['kind']; category?: MemoryView['category']; project?: string | null }; result: MemoryView | null }
  'memory/update': { params: { id: number; content?: string; kind?: MemoryView['kind']; category?: MemoryView['category']; expiresAt?: string | null; pinned?: boolean }; result: MemoryView | null }
  /** With undo, automatic extraction will not add the same memory again. */
  'memory/delete': { params: { id: number; undo?: boolean }; result: { deleted: boolean } }
  'memory/clear': { params: Record<string, never>; result: { cleared: boolean } }
  'memory/export': { params: Record<string, never>; result: { markdown: string } }
  /** Sessions whose conversation text matches (sidebar search). */
  'search/sessions': { params: { query: string }; result: SessionHitView[] }
  /** Switches the session's model from the next request on. */
  'session/setModel': { params: { sessionId: string } & ModelSelectionView; result: SessionStatus }
  'models/providers': { params: Record<string, never>; result: ProviderView[] }
  /** Live model list from the provider API (falls back to built-in suggestions without a key). */
  'models/list': { params: { provider: string; refresh?: boolean }; result: ModelInfoView[] }
  /** Saves (or with null, removes) a provider key and optional base URL; the key is never returned. */
  'models/setKey': { params: { provider: string; apiKey: string | null; baseURL?: string | null }; result: ProviderView[] }
  'models/addCustom': { params: { name: string; protocol: ProtocolName; baseURL: string; apiKey?: string; contextWindow?: number }; result: ProviderView[] }
  'models/removeCustom': { params: { provider: string }; result: ProviderView[] }
  /** Default model for new sessions. */
  'models/setDefault': { params: ModelSelectionView; result: ModelSelectionView }
  /** Adds a model ID to a provider's list (for endpoints that do not list their models). */
  'models/addModel': { params: { provider: string; model: string }; result: ModelInfoView[] }
  'models/removeModel': { params: { provider: string; model: string }; result: ModelInfoView[] }
  /** Overrides a model's reasoning levels / fast mode; null restores the defaults. */
  'models/setCapabilities': { params: { provider: string; model: string; capabilities: { efforts?: EffortName[]; canDisable?: boolean; fast?: boolean } | null }; result: ModelInfoView[] }
  /** Web search API (Tavily) key status; the key itself is never returned. */
  /** Skills: built-in checklists and notes the assistant saved after earlier tasks. */
  'skills/list': { params: Record<string, never>; result: SkillView[] }
  'skills/save': { params: { name: string; title: string; body: string }; result: SkillView }
  'skills/delete': { params: { name: string }; result: { deleted: boolean } }
  /** Connectors (MCP servers in ~/.openharness/mcp.json); env values are write-only. */
  'connectors/list': { params: Record<string, never>; result: { catalog: ConnectorCatalogView[]; installed: ConnectorView[] } }
  'connectors/install': { params: { name: string; command?: string; args?: string[]; env?: Record<string, string> }; result: ConnectorView }
  'connectors/remove': { params: { name: string }; result: { deleted: boolean } }
  'schedules/list': { params: Record<string, never>; result: ScheduleView[] }
  'schedules/cancel': { params: { id: string }; result: { deleted: boolean } }
  'session/checkpoints': { params: { sessionId: string }; result: CheckpointView[] }
  'session/restore': { params: { sessionId: string; turn?: number; path?: string }; result: { restored: string[]; skipped: string[] } }
  'session/changes': { params: { sessionId: string; path?: string }; result: GitChangesView }
  'search/getConfig': { params: Record<string, never>; result: { hasKey: boolean; keyHint: string | null } }
  'search/setKey': { params: { apiKey: string | null }; result: { hasKey: boolean; keyHint: string | null } }
  'settings/get': { params: Record<string, never>; result: AppSettingsView }
  'settings/set': { params: Partial<AppSettingsView>; result: AppSettingsView }
  'session/open': { params: { sessionId: string }; result: SessionOpened }
  /** Starts a turn, or steers the running one (`steered: true`). */
  'session/send': { params: { sessionId: string; text: string }; result: { steered: boolean } }
  'session/cancel': { params: { sessionId: string }; result: { cancelled: boolean } }
  'session/setMode': { params: { sessionId: string; mode: PermissionModeName }; result: SessionStatus }
  'session/setPlanMode': { params: { sessionId: string; active: boolean }; result: SessionStatus }
  'session/compact': { params: { sessionId: string; focus?: string }; result: SessionStatus }
  'session/mcp': { params: { sessionId: string }; result: McpServerView[] }
  'session/rename': { params: { sessionId: string; title: string }; result: { title: string } }
  /** Deletes the session log (and its subagent logs). Refused while the session is running. */
  'session/delete': { params: { sessionId: string }; result: { deleted: boolean } }
  'session/stats': { params: { sessionId: string }; result: SessionStatsView }
  'session/pin': { params: { sessionId: string; pinned: boolean }; result: { pinned: boolean } }
  /** Lists sub-directories (names only) for the workspace picker. */
  'fs/listDirs': { params: { path?: string }; result: DirListing }
  'interaction/respond': { params: { requestId: string; response: InteractionResponse }; result: { accepted: boolean } }
}

export interface Notifications {
  'session/event': { sessionId: string; event: WireEvent }
  'session/status': { sessionId: string; status: SessionStatus }
  'session/listChanged': Record<string, never>
  'interaction/request': InteractionRequest
  'interaction/resolved': { requestId: string; sessionId: string }
  /** Memories extracted automatically after a turn (the UI offers to undo them). */
  'memory/saved': { sessionId: string; memories: MemoryView[] }
  /** A notification for the user (notify_user, reminders, scheduled tasks starting). */
  'app/notify': { title: string; body: string; sessionId?: string }
  /** The main conversation continued in a fresh segment. */
  'assistant/rolled': { from: string; to: string }
}

export type MethodName = keyof Methods
export type NotificationName = keyof Notifications

export interface RpcRequest<M extends MethodName = MethodName> {
  jsonrpc: '2.0'
  id: number
  method: M
  params: Methods[M]['params']
}

export interface RpcSuccess<M extends MethodName = MethodName> {
  jsonrpc: '2.0'
  id: number
  result: Methods[M]['result']
}

export interface RpcFailure {
  jsonrpc: '2.0'
  id: number | null
  error: { code: number; message: string }
}

export interface RpcNotification<N extends NotificationName = NotificationName> {
  jsonrpc: '2.0'
  method: N
  params: Notifications[N]
}

export type ServerMessage = RpcSuccess | RpcFailure | RpcNotification

export const RpcErrorCode = {
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  Internal: -32603,
  NotFound: -32004,
  Conflict: -32009,
} as const

/** WebSocket close code used when the token is missing or wrong. */
export const UNAUTHORIZED_CLOSE_CODE = 4401

export interface SkillView {
  name: string
  title: string
  body: string
  builtin: boolean
  updatedAt: string | null
}

export interface ConnectorCatalogView {
  id: string
  title: string
  description: string
  command: string
  args: string[]
  env: string[]
  homepage: string
}

export interface ConnectorView {
  name: string
  command: string
  args: string[]
  env: string[]
  missing: string[]
}

export interface ScheduleView {
  id: string
  kind: 'reminder' | 'task'
  title: string
  prompt?: string
  at: string
  every?: number
  enabled: boolean
  createdAt: string
  lastRun?: string
  runs: number
}

export interface CheckpointView {
  turn: number
  createdAt: string
  files: Array<{ path: string; existed: boolean; skipped?: boolean }>
}

export interface GitChangesView {
  repo: boolean
  /** Repository top level; file paths are relative to it. */
  root?: string
  files: Array<{ path: string; status: string }>
  diff?: string
}
