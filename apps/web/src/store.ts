import {
  applyEvent,
  emptyTimeline,
  PROTOCOL_VERSION,
  type AppSettingsView,
  type EffortName,
  type InteractionRequest,
  type InteractionResponse,
  type NotificationName,
  type Notifications,
  type PermissionModeName,
  type ServerInfo,
  type SessionOpened,
  type ModelInfoView,
  type ModelSelectionView,
  type ProtocolName,
  type ProviderView,
  type SessionStatsView,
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
  stats: Record<string, SessionStatsView>
  /** Composer text, so other parts of the UI (example cards) can prefill it. */
  draft: string
  /** The running server speaks an older protocol than this page. */
  outdated: boolean
  settings: AppSettingsView | undefined
  /** Settings for the next new session, chosen in the composer before the first message. */
  nextSession: { cwd: string | undefined; mode: PermissionModeName; plan: boolean; model?: ModelSelectionView }
  providers: ProviderView[]
  modelLists: Record<string, { models: ModelInfoView[]; loading: boolean; error?: string }>
  error: string | undefined
}

interface Actions {
  start(): void
  refreshSessions(): Promise<void>
  select(sessionId: string): Promise<void>
  create(params: { cwd?: string; mode?: PermissionModeName; plan?: boolean; model?: ModelSelectionView }): Promise<void>
  loadProviders(): Promise<void>
  fetchModels(provider: string, refresh?: boolean): Promise<void>
  saveKey(provider: string, apiKey: string | null, baseURL?: string | null): Promise<void>
  addCustom(input: { name: string; protocol: ProtocolName; baseURL: string; apiKey?: string; contextWindow?: number }): Promise<void>
  removeCustom(provider: string): Promise<void>
  addModel(provider: string, model: string): Promise<void>
  removeModel(provider: string, model: string): Promise<void>
  setCapabilities(provider: string, model: string, capabilities: { efforts?: EffortName[]; canDisable?: boolean; fast?: boolean } | null): Promise<void>
  /** Current session: switch from the next request on. Home page: model for the next new session (saved as default). */
  chooseModel(selection: ModelSelectionView): Promise<void>
  send(text: string): Promise<void>
  cancel(): Promise<void>
  setMode(mode: PermissionModeName): Promise<void>
  setPlanMode(active: boolean): Promise<void>
  compact(): Promise<void>
  respond(requestId: string, response: InteractionResponse): Promise<void>
  rename(sessionId: string, title: string): Promise<void>
  remove(sessionId: string): Promise<void>
  loadStats(): Promise<void>
  /** Sends the latest user message again as a new turn. */
  regenerate(): Promise<void>
  newSession(): void
  setDraft(text: string): void
  updateSettings(patch: Partial<AppSettingsView>): Promise<void>
  setNextSession(patch: Partial<State['nextSession']>): void
  pin(sessionId: string, pinned: boolean): Promise<void>
  dismissError(): void
}

let client: RpcClient | undefined

/** Folder listing for the workspace picker (not part of the store state). */
export function listDirs(path?: string) {
  if (!client) return Promise.reject(new Error('未连接到服务'))
  return client.call('fs/listDirs', path ? { path } : {})
}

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
      stats: {},
      draft: '',
      outdated: false,
      settings: undefined,
      nextSession: { cwd: undefined, mode: 'workspace-write', plan: false },
      providers: [],
      modelLists: {},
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
                set({ info, outdated: info.protocol !== PROTOCOL_VERSION })
                void get().loadProviders()
                void rpc()
                  .call('settings/get', {})
                  .then((settings) => set({ settings }))
                  .catch(() => undefined)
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
            const { cwd, mode, plan, model } = get().nextSession
            const selection = model ?? get().info?.selection
            await get().create({ ...(cwd ? { cwd } : {}), mode, plan, ...(selection ? { model: selection } : {}) })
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

      async rename(sessionId, title) {
        try {
          const result = await rpc().call('session/rename', { sessionId, title })
          set((s) => {
            const session = s.open[sessionId]
            if (session) session.title = result.title
          })
          await get().refreshSessions()
        } catch (error) {
          fail(error)
        }
      },

      async remove(sessionId) {
        try {
          await rpc().call('session/delete', { sessionId })
          set((s) => {
            delete s.open[sessionId]
            if (s.currentId === sessionId) s.currentId = undefined
          })
          if (!get().currentId) history.replaceState(null, '', location.pathname)
          await get().refreshSessions()
        } catch (error) {
          fail(error)
        }
      },

      async loadStats() {
        const id = get().currentId
        if (!id) return
        try {
          const stats = await rpc().call('session/stats', { sessionId: id })
          set((s) => {
            s.stats[id] = stats
          })
        } catch (error) {
          fail(error)
        }
      },

      async regenerate() {
        const session = get().currentId ? get().open[get().currentId!] : undefined
        const last = session?.timeline.items.findLast((item) => item.kind === 'user' && !item.steer)
        if (last?.kind === 'user') await get().send(last.text)
      },

      newSession() {
        set({ currentId: undefined })
        history.replaceState(null, '', location.pathname)
      },

      async updateSettings(patch) {
        try {
          set({ settings: await rpc().call('settings/set', patch) })
        } catch (error) {
          fail(error)
        }
      },

      setDraft(text) {
        set({ draft: text })
      },

      async loadProviders() {
        try {
          set({ providers: await rpc().call('models/providers', {}) })
        } catch (error) {
          fail(error)
        }
      },

      async fetchModels(provider, refresh) {
        set((s) => {
          s.modelLists[provider] = { models: s.modelLists[provider]?.models ?? [], loading: true }
        })
        try {
          const models = await rpc().call('models/list', { provider, ...(refresh ? { refresh } : {}) })
          set((s) => {
            s.modelLists[provider] = { models, loading: false }
          })
        } catch (error) {
          set((s) => {
            s.modelLists[provider] = { models: s.modelLists[provider]?.models ?? [], loading: false, error: error instanceof Error ? error.message : String(error) }
          })
        }
      },

      async saveKey(provider, apiKey, baseURL) {
        const providers = await rpc().call('models/setKey', { provider, apiKey, ...(baseURL !== undefined ? { baseURL } : {}) })
        set((s) => {
          s.providers = providers
          delete s.modelLists[provider]
        })
      },

      async addCustom(input) {
        set({ providers: await rpc().call('models/addCustom', input) })
      },

      async removeCustom(provider) {
        set({ providers: await rpc().call('models/removeCustom', { provider }) })
        set((s) => {
          if (s.nextSession.model?.provider === provider) delete s.nextSession.model
        })
        const info = await rpc().call('server/info', {})
        set({ info })
      },

      async addModel(provider, model) {
        const models = await rpc().call('models/addModel', { provider, model })
        set((s) => {
          s.modelLists[provider] = { models, loading: false }
        })
      },

      async removeModel(provider, model) {
        const models = await rpc().call('models/removeModel', { provider, model })
        set((s) => {
          s.modelLists[provider] = { models, loading: false }
        })
      },

      async setCapabilities(provider, model, capabilities) {
        const models = await rpc().call('models/setCapabilities', { provider, model, capabilities })
        set((s) => {
          s.modelLists[provider] = { models, loading: false }
        })
      },

      async chooseModel(selection) {
        const id = get().currentId
        try {
          if (id) {
            const status = await rpc().call('session/setModel', { sessionId: id, ...selection })
            set((s) => {
              const session = s.open[id]
              if (session) session.status = status
            })
            return
          }
          set((s) => {
            s.nextSession.model = selection
            if (s.info) s.info.selection = selection
          })
          await rpc().call('models/setDefault', selection)
        } catch (error) {
          fail(error)
        }
      },

      setNextSession(patch) {
        set((s) => {
          Object.assign(s.nextSession, patch)
        })
      },

      async pin(sessionId, pinned) {
        try {
          await rpc().call('session/pin', { sessionId, pinned })
          await get().refreshSessions()
        } catch (error) {
          fail(error)
        }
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
