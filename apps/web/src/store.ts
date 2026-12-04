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
  type MemoryView,
  type MethodName,
  type Methods,
  type ModelInfoView,
  type ProfileName,
  type SessionHitView,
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
import { useSettings } from './settings.ts'

enableMapSet()

export interface OpenSession {
  id: string
  cwd: string
  title: string
  profile: ProfileName
  incognito: boolean
  /** main: the assistant's continuous conversation. */
  thread?: 'main'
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
  nextSession: { cwd: string | undefined; mode: PermissionModeName; plan: boolean; model?: ModelSelectionView; profile: ProfileName; incognito: boolean }
  memories: MemoryView[]
  /** Memories just extracted after a turn, for the 'remembered' notice. */
  savedNotice: { sessionId: string; memories: MemoryView[] } | undefined
  /** Notifications from notify_user, reminders and scheduled tasks. */
  notices: Array<Notifications['app/notify'] & { id: number }>
  searchHits: SessionHitView[]
  providers: ProviderView[]
  modelLists: Record<string, { models: ModelInfoView[]; loading: boolean; error?: string }>
  error: string | undefined
}

interface Actions {
  start(): void
  refreshSessions(): Promise<void>
  select(sessionId: string): Promise<void>
  create(params: { cwd?: string; mode?: PermissionModeName; plan?: boolean; model?: ModelSelectionView; profile?: ProfileName; incognito?: boolean }): Promise<void>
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
  /** Open the assistant's main conversation (its current segment). */
  openMain(): Promise<void>
  /** A one-off assistant chat that neither reads nor writes memory. */
  startTemporary(): void
  /** A new engineering conversation, optionally in a given project folder. */
  newInProject(cwd?: string): void
  setDraft(text: string): void
  updateSettings(patch: Partial<AppSettingsView>): Promise<void>
  setNextSession(patch: Partial<State['nextSession']>): void
  loadMemories(query?: string): Promise<void>
  addMemory(content: string, category: MemoryView['category']): Promise<void>
  updateMemory(id: number, patch: { content?: string; kind?: MemoryView['kind']; pinned?: boolean }): Promise<void>
  deleteMemory(id: number, undo?: boolean): Promise<void>
  clearMemories(): Promise<void>
  exportMemories(): Promise<string>
  dismissSaved(): void
  dismissNotice(id: number): void
  searchSessions(query: string): Promise<void>
  pin(sessionId: string, pinned: boolean): Promise<void>
  dismissError(): void
}

let client: RpcClient | undefined

/** Direct RPC for settings pages that keep their own local state. */
export function callRpc<M extends MethodName>(method: M, params: Methods[M]['params']): Promise<Methods[M]['result']> {
  if (!client) return Promise.reject(new Error('未连接到服务'))
  return client.call(method, params)
}

/** Web search API key status / update (the key itself never comes back). */
export function searchConfig(apiKey?: string | null) {
  if (!client) return Promise.reject(new Error('未连接到服务'))
  return apiKey === undefined ? client.call('search/getConfig', {}) : client.call('search/setKey', { apiKey })
}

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
        s.open[opened.sessionId] = { id: opened.sessionId, cwd: opened.cwd, title: opened.title, profile: opened.profile ?? 'engineering', incognito: !!opened.incognito, ...(opened.thread ? { thread: opened.thread } : {}), timeline, status: opened.status }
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
        case 'memory/saved':
          set({ savedNotice: params as Notifications['memory/saved'] })
          break
        case 'assistant/rolled': {
          // The main conversation continued in a fresh segment: follow it if it is on screen.
          const { from, to } = params as Notifications['assistant/rolled']
          if (get().currentId === from) void get().select(to)
          void get().refreshSessions()
          break
        }
        case 'app/notify': {
          const notice = params as Notifications['app/notify']
          set((s) => {
            s.notices.push({ ...notice, id: Date.now() + Math.random() })
            if (s.notices.length > 4) s.notices.shift()
          })
          if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && (document.hidden || !document.hasFocus())) {
            const system = new Notification(notice.title, { body: notice.body, ...(notice.sessionId ? { tag: notice.sessionId } : {}) })
            system.addEventListener('click', () => {
              window.focus()
              if (notice.sessionId) void get().select(notice.sessionId)
            })
          }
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
      nextSession: { cwd: undefined, mode: 'workspace-write', plan: false, profile: (localStorage.getItem('openharness-profile') as ProfileName | null) ?? 'assistant', incognito: false },
      memories: [],
      savedNotice: undefined,
      notices: [],
      searchHits: [],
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
                else if (useSettings.getState().mode === 'assistant') await get().openMain()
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
            const { cwd, mode, plan, model, profile, incognito } = get().nextSession
            const selection = model ?? get().info?.selection
            await get().create({ ...(cwd && profile === 'engineering' ? { cwd } : {}), mode, plan, profile, ...(incognito ? { incognito } : {}), ...(selection ? { model: selection } : {}) })
            set((s) => {
              s.nextSession.incognito = false
            })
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

      async openMain() {
        try {
          const opened = await rpc().call('assistant/main', {})
          load(opened)
          history.replaceState(null, '', `?session=${encodeURIComponent(opened.sessionId)}`)
        } catch (error) {
          fail(error)
        }
      },

      startTemporary() {
        get().setNextSession({ profile: 'assistant', incognito: true })
        get().newSession()
      },

      newInProject(cwd) {
        get().setNextSession({ profile: 'engineering', incognito: false, ...(cwd ? { cwd } : {}) })
        get().newSession()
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
        if (patch.profile) localStorage.setItem('openharness-profile', patch.profile)
      },

      async loadMemories(query) {
        try {
          set({ memories: await rpc().call('memory/list', query ? { query } : {}) })
        } catch (error) {
          fail(error)
        }
      },

      async addMemory(content, category) {
        await rpc().call('memory/add', { content, kind: category === 'project' ? 'project' : 'profile', category })
        await get().loadMemories()
      },

      async updateMemory(id, patch) {
        await rpc().call('memory/update', { id, ...patch })
        await get().loadMemories()
      },

      async deleteMemory(id, undo) {
        await rpc().call('memory/delete', { id, ...(undo ? { undo } : {}) })
        set((s) => {
          s.memories = s.memories.filter((m) => m.id !== id)
          if (s.savedNotice) s.savedNotice.memories = s.savedNotice.memories.filter((m) => m.id !== id)
        })
      },

      async clearMemories() {
        await rpc().call('memory/clear', {})
        set({ memories: [] })
      },

      async exportMemories() {
        return (await rpc().call('memory/export', {})).markdown
      },

      dismissSaved() {
        set({ savedNotice: undefined })
      },

      dismissNotice(id) {
        set((s) => {
          s.notices = s.notices.filter((n) => n.id !== id)
        })
      },

      async searchSessions(query) {
        if (query.trim().length < 2) return set({ searchHits: [] })
        try {
          set({ searchHits: await rpc().call('search/sessions', { query }) })
        } catch {
          set({ searchHits: [] })
        }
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
