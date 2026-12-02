import type {
  InteractionRequest,
  InteractionResponse,
  McpServerView,
  PermissionModeName,
  ServerInfo,
  SessionOpened,
  DirListing,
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
  'session/create': { params: { cwd?: string; mode?: PermissionModeName; plan?: boolean }; result: SessionOpened }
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
