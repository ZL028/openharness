import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  createProvider,
  listModels,
  PROVIDER_PRESETS,
  resolveCapabilities,
  supportsThinking,
  withRetry,
  type ModelCapabilities,
  type ModelInfo,
  type ModelProvider,
  type ProviderPreset,
  type ProviderProtocol,
  type ReasoningEffort,
} from '@openharness/llm'
import { harnessHome } from './config.ts'

export interface ModelSelection {
  provider: string
  model: string
  thinking: boolean
  effort: ReasoningEffort
  fast?: boolean
}

export interface CustomProvider {
  id: string
  name: string
  protocol: ProviderProtocol
  baseURL: string
  contextWindow?: number
}

interface ModelsFile {
  keys?: Record<string, string>
  baseURLs?: Record<string, string>
  custom?: CustomProvider[]
  selection?: ModelSelection
  /** Web search API key (Tavily); never returned to the UI. */
  searchKey?: string
  /** Model IDs the user added to a provider (shown even when the API does not list them). */
  extraModels?: Record<string, string[]>
  /** Per-model capability overrides, keyed by provider/model. */
  capabilities?: Record<string, Partial<ModelCapabilities>>
}

export type ResolvedModel = ModelInfo & ModelCapabilities & { custom?: boolean }

/** What the UI may see about a provider. Keys never leave the server; only a masked hint does. */
export interface ProviderView {
  id: string
  name: string
  protocol: ProviderProtocol
  baseURL: string
  custom: boolean
  hasKey: boolean
  keyHint: string | null
  keyOptional: boolean
  keyFromEnv: boolean
  thinking: boolean
  models: ResolvedModel[]
  keyURL?: string
}

export function maskKey(key: string): string {
  return key.length <= 8 ? '••••' : `${key.slice(0, 3)}…${key.slice(-4)}`
}

const LIST_TTL_MS = 10 * 60_000

/**
 * Provider registry: built-in presets plus user-defined endpoints, API keys, and the default
 * selection for new sessions. Stored in ~/.openharness/models.json (user-only permissions on
 * POSIX); environment variables such as DEEPSEEK_API_KEY are used when no key is saved.
 */
export class ModelRegistry {
  readonly #file: string
  readonly #fallback: ModelSelection
  readonly #lists = new Map<string, { at: number; models: ModelInfo[] }>()

  constructor(fallback: ModelSelection, file = join(harnessHome(), 'models.json')) {
    this.#file = file
    this.#fallback = fallback
  }

  #read(): ModelsFile {
    try {
      return existsSync(this.#file) ? (JSON.parse(readFileSync(this.#file, 'utf8')) as ModelsFile) : {}
    } catch {
      return {}
    }
  }

  #write(data: ModelsFile): void {
    mkdirSync(dirname(this.#file), { recursive: true })
    writeFileSync(this.#file, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  }

  presets(): ProviderPreset[] {
    const custom = (this.#read().custom ?? []).map(
      (c): ProviderPreset => ({
        id: c.id,
        name: c.name,
        protocol: c.protocol,
        baseURL: c.baseURL,
        defaultContext: c.contextWindow ?? 128_000,
        models: [],
        // Generic OpenAI-compatible servers: echo reasoning so thinking models keep context in tool loops.
        ...(c.protocol === 'openai-chat' ? { chatThinking: 'none' as const, echoReasoning: true } : {}),
        ...(c.protocol === 'anthropic' ? { anthropicThinking: 'deepseek' as const } : {}),
      }),
    )
    return [...PROVIDER_PRESETS, ...custom]
  }

  preset(id: string): ProviderPreset {
    const preset = this.presets().find((p) => p.id === id)
    if (!preset) throw new Error(`未知的模型服务商：${id}`)
    return preset
  }

  #key(preset: ProviderPreset): { key: string; fromEnv: boolean } {
    const saved = this.#read().keys?.[preset.id]
    if (saved) return { key: saved, fromEnv: false }
    const env = preset.envKey ? process.env[preset.envKey] : undefined
    return { key: env ?? '', fromEnv: !!env }
  }

  #baseURL(preset: ProviderPreset): string {
    const saved = this.#read().baseURLs?.[preset.id]
    if (saved) return saved
    if (preset.id === 'deepseek' && process.env.DEEPSEEK_BASE_URL) return process.env.DEEPSEEK_BASE_URL
    return preset.baseURL
  }

  views(): ProviderView[] {
    const customIds = new Set((this.#read().custom ?? []).map((c) => c.id))
    return this.presets().map((preset) => {
      const { key, fromEnv } = this.#key(preset)
      return {
        id: preset.id,
        name: preset.name,
        protocol: preset.protocol,
        baseURL: this.#baseURL(preset),
        custom: customIds.has(preset.id),
        hasKey: !!key || !!preset.keyOptional,
        keyHint: key ? maskKey(key) : null,
        keyOptional: !!preset.keyOptional,
        keyFromEnv: fromEnv,
        thinking: supportsThinking(preset),
        models: this.#resolve(preset, preset.models),
        ...(preset.keyURL ? { keyURL: preset.keyURL } : {}),
      }
    })
  }

  searchKey(): string | undefined {
    return this.#read().searchKey || process.env.TAVILY_API_KEY || undefined
  }

  searchKeyHint(): string | null {
    const key = this.searchKey()
    return key ? maskKey(key) : null
  }

  setSearchKey(key: string | null): void {
    const data = this.#read()
    if (key?.trim()) data.searchKey = key.trim()
    else delete data.searchKey
    this.#write(data)
  }

  setKey(id: string, apiKey: string | null, baseURL?: string | null): void {
    this.preset(id)
    const data = this.#read()
    data.keys ??= {}
    if (apiKey === null) delete data.keys[id]
    else if (apiKey.trim()) data.keys[id] = apiKey.trim()
    if (baseURL !== undefined) {
      data.baseURLs ??= {}
      if (baseURL === null || !baseURL.trim()) delete data.baseURLs[id]
      else data.baseURLs[id] = baseURL.trim().replace(/\/+$/, '')
    }
    this.#write(data)
    this.#lists.delete(id)
  }

  addCustom(input: { name: string; protocol: ProviderProtocol; baseURL: string; apiKey?: string; contextWindow?: number }): string {
    const data = this.#read()
    const id = `custom-${randomBytes(3).toString('hex')}`
    data.custom = [...(data.custom ?? []), { id, name: input.name.trim(), protocol: input.protocol, baseURL: input.baseURL.trim().replace(/\/+$/, ''), ...(input.contextWindow ? { contextWindow: input.contextWindow } : {}) }]
    if (input.apiKey?.trim()) data.keys = { ...data.keys, [id]: input.apiKey.trim() }
    this.#write(data)
    return id
  }

  removeCustom(id: string): void {
    const data = this.#read()
    data.custom = (data.custom ?? []).filter((c) => c.id !== id)
    if (data.keys) delete data.keys[id]
    if (data.baseURLs) delete data.baseURLs[id]
    if (data.selection?.provider === id) delete data.selection
    this.#write(data)
  }

  /** Default for new sessions: the saved choice, else the CLI / environment configuration. */
  defaultSelection(preferConfig = false): ModelSelection {
    const saved = this.#read().selection
    if (preferConfig || !saved || !this.presets().some((p) => p.id === saved.provider)) return this.#fallback
    return saved
  }

  setDefaultSelection(selection: ModelSelection): void {
    this.preset(selection.provider)
    this.#write({ ...this.#read(), selection })
  }

  /** Curated + user-added + live models, each with resolved capabilities (user overrides win). */
  #resolve(preset: ProviderPreset, models: ModelInfo[]): ResolvedModel[] {
    const data = this.#read()
    const extra = (data.extraModels?.[preset.id] ?? []).filter((id) => !models.some((m) => m.id === id)).map((id) => ({ id, custom: true }))
    return [...models, ...extra].map((m) => ({ ...m, ...resolveCapabilities(preset, m), ...data.capabilities?.[`${preset.id}/${m.id}`] }))
  }

  async models(id: string, refresh = false): Promise<ResolvedModel[]> {
    const preset = this.preset(id)
    const cached = this.#lists.get(id)
    if (cached && !refresh && Date.now() - cached.at < LIST_TTL_MS) return this.#resolve(preset, cached.models)
    const { key } = this.#key(preset)
    if (!key && !preset.keyOptional) return this.#resolve(preset, preset.models)
    let live: ModelInfo[] = []
    try {
      live = await listModels(preset, { apiKey: key, baseURL: this.#baseURL(preset) }, AbortSignal.timeout(15_000))
    } catch (error) {
      // Not every endpoint lists models; curated and user-added ones still work.
      if (!preset.models.length && !this.#read().extraModels?.[id]?.length) throw error
    }
    // Keep curated details (names, context, capabilities) for models the API lists too.
    const known = new Map(preset.models.map((m) => [m.id, m]))
    const merged = [...preset.models.filter((m) => !live.some((l) => l.id === m.id)), ...live.map((m) => ({ ...m, ...known.get(m.id) }))]
    this.#lists.set(id, { at: Date.now(), models: merged })
    return this.#resolve(preset, merged)
  }

  addModel(provider: string, model: string): void {
    this.preset(provider)
    const data = this.#read()
    const list = new Set(data.extraModels?.[provider] ?? [])
    list.add(model.trim())
    data.extraModels = { ...data.extraModels, [provider]: [...list] }
    this.#write(data)
  }

  removeModel(provider: string, model: string): void {
    const data = this.#read()
    if (data.extraModels?.[provider]) data.extraModels[provider] = data.extraModels[provider].filter((m) => m !== model)
    if (data.capabilities) delete data.capabilities[`${provider}/${model}`]
    this.#write(data)
  }

  /** Overrides what the reasoning slider / fast switch offer for one model; null restores the defaults. */
  setCapabilities(provider: string, model: string, capabilities: Partial<ModelCapabilities> | null): void {
    this.preset(provider)
    const data = this.#read()
    data.capabilities ??= {}
    if (capabilities === null) delete data.capabilities[`${provider}/${model}`]
    else data.capabilities[`${provider}/${model}`] = capabilities
    this.#write(data)
  }

  /** Resolved capabilities of a model (user overrides win), from the curated or last listed models. */
  capabilities(selection: Pick<ModelSelection, 'provider' | 'model'>): ModelCapabilities {
    const preset = this.preset(selection.provider)
    const info = [...(this.#lists.get(preset.id)?.models ?? []), ...preset.models].find((m) => m.id === selection.model) ?? { id: selection.model }
    return { ...resolveCapabilities(preset, info), ...this.#read().capabilities?.[`${preset.id}/${selection.model}`] }
  }

  contextWindow(selection: Pick<ModelSelection, 'provider' | 'model'>): number {
    const preset = this.preset(selection.provider)
    const info = [...preset.models, ...(this.#lists.get(preset.id)?.models ?? [])].find((m) => m.id === selection.model)
    return info?.contextWindow ?? preset.defaultContext
  }

  create(selection: ModelSelection, onRetry?: (info: { attempt: number; delayMs: number; error: unknown }) => void): ModelProvider {
    const preset = this.preset(selection.provider)
    const { key } = this.#key(preset)
    if (!key && !preset.keyOptional) throw new Error(`没有配置 ${preset.name} 的 API Key：在界面的“设置 → 模型与密钥”中添加${preset.envKey ? `，或设置环境变量 ${preset.envKey}` : ''}`)
    return withRetry(createProvider(preset, { apiKey: key, baseURL: this.#baseURL(preset) }), onRetry ? { onRetry } : {})
  }
}
