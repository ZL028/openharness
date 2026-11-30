import {
  applyEvent,
  emptyTimeline,
  type InteractionRequest,
  type InteractionResponse,
  type NotificationName,
  type Notifications,
  type PermissionModeName,
  type ServerInfo,
  type SessionOpened,
  type SessionStatus,
  type SessionSummaryView,
  type Timeline,
} from '@openharness/protocol'
import { enableMapSet } from 'immer'
import { create } from 'zustand'
import { immer } from 'zustand/middleware/immer'
import { readToken, RpcClient, rpcUrl, type ConnectionState } from './rpc.ts'

enableMapSet()

export interface OpenSession {
  id: string
  cwd: string
  title: string
  timeline: Timeline
  status: SessionStatus
}

interface State {
  connection: ConnectionState
  info: ServerInfo | undefined
  sessions: SessionSummaryView[]
  currentId: string | undefined
  open: Record<string, OpenSession>
  pending: Record<string, InteractionRequest>
  error: string | undefined
}

interface Actions {
  start(): void
  refreshSessions(): Promise<void>
  select(sessionId: string): Promise<void>
  create(params: { cwd?: string; mode?: PermissionModeName; plan?: boolean }): Promise<void>
  send(text: string): Promise<void>
  cancel(): Promise<void>
  setMode(mode: PermissionModeName): Promise<void>
  setPlanMode(active: boolean): Promise<void>
  compact(): Promise<void>
  respond(requestId: string, response: InteractionResponse): Promise<void>
  dismissError(): void
}

let client: RpcClient | undefined

export const useStore = create<State & Actions>()(
  immer((set, get) => {
    const fail = (error: unknown) => set({ error: error instanceof Error ? error.message : String(error) })
    const rpc = () => {
      if (!client) throw new Error('未连接到服务')
      return client
    }
    const load = (opened: SessionOpened) =>
      set((s) => {
        const timeline = emptyTimeline()
        for (const event of opened.snapshot) applyEvent(timeline, event)
        timeline.running = opened.status.running
        timeline.planMode = opened.status.planMode
        s.open[opened.sessionId] = { id: opened.sessionId, cwd: opened.cwd, title: opened.title, timeline, status: opened.status }
        for (const request of opened.pending) s.pending[request.requestId] = request
        s.currentId = opened.sessionId
      })

    const onNotification = <N extends NotificationName>(method: N, params: Notifications[N]) => {
      switch (method) {
        case 'session/event': {
          const { sessionId, event } = params as Notifications['session/event']
          set((s) => {
            const session = s.open[sessionId]
            if (!session) return
            applyEvent(session.timeline, event)
            if (event.type === 'user_message' && !session.title) session.title = event.text.slice(0, 80)
          })
          break
        }
        case 'session/status': {
          const { sessionId, status } = params as Notifications['session/status']
          set((s) => {
            const session = s.open[sessionId]
            if (session) {
              session.status = status
              session.timeline.planMode = status.planMode
            }
          })
          break
        }
        case 'session/listChanged':
          void get().refreshSessions()
          break
        case 'interaction/request': {
          const request = params as Notifications['interaction/request']
          set((s) => {
            s.pending[request.requestId] = request
          })
          break
        }
        case 'interaction/resolved': {
          const { requestId } = params as Notifications['interaction/resolved']
          set((s) => {
            delete s.pending[requestId]
          })
          break
        }
      }
    }

    return {
      connection: 'connecting',
      info: undefined,
      sessions: [],
      currentId: undefined,
      open: {},
      pending: {},
      error: undefined,

      start() {
        if (client) return
        const token = readToken()
        client = new RpcClient({
          url: rpcUrl(token),
          onNotification,
          onState: (connection) => {
            set({ connection })
            if (connection !== 'open') return
            void (async () => {
              try {
                const info = await rpc().call('server/info', {})
                set({ info })
                await get().refreshSessions()
                const current = get().currentId ?? new URLSearchParams(location.search).get('session') ?? undefined
                if (current) await get().select(current)
              } catch (error) {
                fail(error)
              }
            })()
          },
        })
        client.connect()
      },

      async refreshSessions() {
        try {
          const sessions = await rpc().call('session/list', {})
          set({ sessions })
        } catch (error) {
          fail(error)
        }
      },

      async select(sessionId) {
        try {
          load(await rpc().call('session/open', { sessionId }))
          history.replaceState(null, '', `?session=${encodeURIComponent(sessionId)}`)
        } catch (error) {
          fail(error)
        }
      },

      async create(params) {
        try {
          const opened = await rpc().call('session/create', params)
          load(opened)
          history.replaceState(null, '', `?session=${encodeURIComponent(opened.sessionId)}`)
        } catch (error) {
          fail(error)
          throw error
        }
      },

      async send(text) {
        let id = get().currentId
        try {
          if (!id) {
            await get().create({})
            id = get().currentId
          }
          if (id) await rpc().call('session/send', { sessionId: id, text })
        } catch (error) {
          fail(error)
        }
      },

      async cancel() {
        const id = get().currentId
        if (id) await rpc().call('session/cancel', { sessionId: id }).catch(fail)
      },

      async setMode(mode) {
        const id = get().currentId
        if (id) await rpc().call('session/setMode', { sessionId: id, mode }).catch(fail)
      },

      async setPlanMode(active) {
        const id = get().currentId
        if (id) await rpc().call('session/setPlanMode', { sessionId: id, active }).catch(fail)
      },

      async compact() {
        const id = get().currentId
        if (id) await rpc().call('session/compact', { sessionId: id }).catch(fail)
      },

      async respond(requestId, response) {
        await rpc()
          .call('interaction/respond', { requestId, response })
          .then(() =>
            set((s) => {
              delete s.pending[requestId]
            }),
          )
          .catch(fail)
      },

      dismissError() {
        set({ error: undefined })
      },
    }
  }),
)

export function useCurrentSession(): OpenSession | undefined {
  return useStore((s) => (s.currentId ? s.open[s.currentId] : undefined))
}
