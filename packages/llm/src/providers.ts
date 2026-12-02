import { AnthropicProvider, type AnthropicThinkingStyle } from './anthropic.ts'
import { GeminiProvider } from './gemini.ts'
import { OpenAIChatProvider, type ChatThinkingStyle } from './openai-chat.ts'
import { OpenAIResponsesProvider } from './openai-responses.ts'
import type { ModelProvider, ReasoningEffort } from './types.ts'

export type ProviderProtocol = 'anthropic' | 'openai-chat' | 'openai-responses' | 'gemini'

export interface ModelInfo {
  id: string
  name?: string
  contextWindow?: number
  /** Supports a thinking / reasoning mode the user can toggle. */
  thinking?: boolean
  vision?: boolean
  /** Reasoning efforts the model accepts (empty: no adjustable reasoning). */
  efforts?: ReasoningEffort[]
  /** Thinking can be switched off entirely. */
  canDisable?: boolean
  /** Offers fast mode (same model, faster inference, higher price). */
  fast?: boolean
}

export interface ModelCapabilities {
  efforts: ReasoningEffort[]
  canDisable: boolean
  fast: boolean
}

export interface ProviderPreset {
  id: string
  name: string
  protocol: ProviderProtocol
  baseURL: string
  /** Environment variable that may hold the key (used when none is saved). */
  envKey?: string
  /** Local servers (Ollama) need no key. */
  keyOptional?: boolean
  anthropicThinking?: AnthropicThinkingStyle
  chatThinking?: ChatThinkingStyle
  echoReasoning?: boolean
  /** Where to list models, if different from baseURL (OpenAI-style `GET /models`). */
  modelsURL?: string
  /** Used when the API does not report a context window. */
  defaultContext: number
  /** Shown before the live model list is fetched, and when listing is unsupported. */
  models: ModelInfo[]
  keyURL?: string
}

/**
 * Built-in providers. Only model IDs documented by the vendor are listed as suggestions;
 * the full list is fetched from each API once a key is configured, and any model ID can
 * be typed in.
 */
export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    protocol: 'anthropic',
    baseURL: 'https://api.deepseek.com/anthropic',
    modelsURL: 'https://api.deepseek.com',
    envKey: 'DEEPSEEK_API_KEY',
    anthropicThinking: 'deepseek',
    defaultContext: 1_000_000,
    models: [
      { id: 'deepseek-flash', name: 'DeepSeek V4.1 Flash', contextWindow: 1_000_000, thinking: true, vision: true, efforts: ['low', 'high', 'max'], canDisable: true, fast: false },
      { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', contextWindow: 1_000_000, thinking: true, efforts: ['low', 'high', 'max'], canDisable: true, fast: false },
    ],
    keyURL: 'https://platform.deepseek.com/api_keys',
  },
  { id: 'anthropic', name: 'Anthropic Claude', protocol: 'anthropic', baseURL: 'https://api.anthropic.com', envKey: 'ANTHROPIC_API_KEY', anthropicThinking: 'claude', defaultContext: 200_000, models: [], keyURL: 'https://console.anthropic.com/settings/keys' },
  { id: 'openai', name: 'OpenAI', protocol: 'openai-responses', baseURL: 'https://api.openai.com/v1', envKey: 'OPENAI_API_KEY', defaultContext: 200_000, models: [], keyURL: 'https://platform.openai.com/api-keys' },
  { id: 'gemini', name: 'Google Gemini', protocol: 'gemini', baseURL: 'https://generativelanguage.googleapis.com/v1beta', envKey: 'GEMINI_API_KEY', defaultContext: 1_000_000, models: [], keyURL: 'https://aistudio.google.com/apikey' },
  { id: 'qwen', name: '通义千问（阿里云百炼）', protocol: 'openai-chat', baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1', envKey: 'DASHSCOPE_API_KEY', chatThinking: 'qwen', echoReasoning: true, defaultContext: 128_000, models: [], keyURL: 'https://bailian.console.aliyun.com/' },
  { id: 'moonshot', name: 'Kimi（月之暗面）', protocol: 'openai-chat', baseURL: 'https://api.moonshot.cn/v1', envKey: 'MOONSHOT_API_KEY', chatThinking: 'none', echoReasoning: true, defaultContext: 256_000, models: [], keyURL: 'https://platform.moonshot.cn/console/api-keys' },
  { id: 'zhipu', name: '智谱 GLM', protocol: 'openai-chat', baseURL: 'https://open.bigmodel.cn/api/paas/v4', envKey: 'ZHIPUAI_API_KEY', chatThinking: 'type', echoReasoning: true, defaultContext: 128_000, models: [], keyURL: 'https://open.bigmodel.cn/usercenter/apikeys' },
  { id: 'doubao', name: '豆包（火山方舟）', protocol: 'openai-chat', baseURL: 'https://ark.cn-beijing.volces.com/api/v3', envKey: 'ARK_API_KEY', chatThinking: 'type', echoReasoning: true, defaultContext: 256_000, models: [], keyURL: 'https://console.volcengine.com/ark' },
  { id: 'minimax', name: 'MiniMax', protocol: 'anthropic', baseURL: 'https://api.minimaxi.com/anthropic', envKey: 'MINIMAX_API_KEY', anthropicThinking: 'none', defaultContext: 200_000, models: [], keyURL: 'https://platform.minimaxi.com/' },
  { id: 'siliconflow', name: '硅基流动', protocol: 'openai-chat', baseURL: 'https://api.siliconflow.cn/v1', envKey: 'SILICONFLOW_API_KEY', chatThinking: 'qwen', echoReasoning: true, defaultContext: 128_000, models: [], keyURL: 'https://cloud.siliconflow.cn/account/ak' },
  { id: 'openrouter', name: 'OpenRouter', protocol: 'openai-chat', baseURL: 'https://openrouter.ai/api/v1', envKey: 'OPENROUTER_API_KEY', chatThinking: 'openrouter', defaultContext: 128_000, models: [], keyURL: 'https://openrouter.ai/keys' },
  { id: 'ollama', name: 'Ollama（本地）', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:11434/v1', keyOptional: true, chatThinking: 'none', defaultContext: 32_000, models: [] },
]


const ALL: ReasoningEffort[] = ['low', 'medium', 'high', 'max']
const STANDARD: ReasoningEffort[] = ['low', 'medium', 'high']

/**
 * What the reasoning slider and fast-mode switch offer for a model. Explicit fields on the
 * model win; otherwise this follows each vendor's documented parameters, guessing from the
 * model ID where the API does not report capabilities (users can override per model).
 */
export function resolveCapabilities(preset: ProviderPreset, model: ModelInfo): ModelCapabilities {
  const id = model.id.toLowerCase()
  let guess: ModelCapabilities
  switch (preset.id) {
    case 'deepseek':
      guess = { efforts: ['low', 'high', 'max'], canDisable: true, fast: false }
      break
    case 'anthropic':
      guess = /haiku-[34]|claude-[23]/.test(id) ? { efforts: [], canDisable: false, fast: false } : { efforts: ALL, canDisable: true, fast: /opus-5|fable|mythos/.test(id) }
      break
    case 'openai': {
      const reasoning = /^(o\d|gpt-5|gpt-6)/.test(id)
      // "Off" is not offered: these models always reason; low is the lightest setting.
      guess = { efforts: reasoning ? (/gpt-5\.[6-9]|gpt-6/.test(id) ? ALL : STANDARD) : [], canDisable: false, fast: true }
      break
    }
    case 'gemini': {
      const thinking = /gemini-(2\.5|[3-9])/.test(id)
      guess = { efforts: thinking ? ALL : [], canDisable: thinking && !/pro/.test(id), fast: false }
      break
    }
    case 'openrouter':
      guess = { efforts: STANDARD, canDisable: true, fast: false }
      break
    default:
      if (preset.chatThinking === 'qwen') guess = { efforts: ALL, canDisable: true, fast: false }
      else if (preset.chatThinking === 'type' || preset.anthropicThinking === 'deepseek') guess = { efforts: ['high'], canDisable: true, fast: false }
      else guess = { efforts: [], canDisable: false, fast: false }
  }
  return {
    efforts: model.efforts ?? (model.thinking === false ? [] : guess.efforts),
    canDisable: model.canDisable ?? (model.thinking === false ? false : guess.canDisable),
    fast: model.fast ?? guess.fast,
  }
}
export function presetById(id: string): ProviderPreset | undefined {
  return PROVIDER_PRESETS.find((p) => p.id === id)
}

export interface ProviderConnection {
  apiKey: string
  baseURL?: string
  fetch?: typeof fetch
}

export function createProvider(preset: ProviderPreset, connection: ProviderConnection): ModelProvider {
  const baseURL = connection.baseURL || preset.baseURL
  const apiKey = connection.apiKey || (preset.keyOptional ? 'local' : '')
  const common = { apiKey, baseURL, name: preset.name, ...(connection.fetch ? { fetch: connection.fetch } : {}) }
  switch (preset.protocol) {
    case 'anthropic':
      return new AnthropicProvider({ ...common, thinkingStyle: preset.anthropicThinking ?? 'claude' })
    case 'openai-chat':
      return new OpenAIChatProvider({ ...common, thinkingStyle: preset.chatThinking ?? 'none', echoReasoning: preset.echoReasoning ?? false })
    case 'openai-responses':
      return new OpenAIResponsesProvider(common)
    case 'gemini':
      return new GeminiProvider(common)
  }
}

/** Whether the protocol / preset lets the user switch thinking on and off with levels. */
export function supportsThinking(preset: ProviderPreset): boolean {
  if (preset.protocol === 'anthropic') return preset.anthropicThinking !== 'none'
  if (preset.protocol === 'openai-chat') return (preset.chatThinking ?? 'none') !== 'none'
  return true
}

/** Live model list from the provider's API. */
export async function listModels(preset: ProviderPreset, connection: ProviderConnection, signal?: AbortSignal): Promise<ModelInfo[]> {
  const doFetch = connection.fetch ?? fetch
  const apiKey = connection.apiKey || (preset.keyOptional ? 'local' : '')
  const base = (connection.baseURL || preset.modelsURL || preset.baseURL).replace(/\/+$/, '')
  const get = async (url: string, headers: Record<string, string>) => {
    const response = await doFetch(url, { headers, signal: signal ?? null })
    if (!response.ok) throw new Error(`${preset.name} 模型列表请求失败：HTTP ${response.status}`)
    return (await response.json()) as Record<string, unknown>
  }
  if (preset.protocol === 'gemini') {
    const body = await get(`${base}/models?pageSize=200`, { 'x-goog-api-key': apiKey })
    const models = (body.models as Array<{ name: string; displayName?: string; inputTokenLimit?: number; supportedGenerationMethods?: string[]; thinking?: boolean }>) ?? []
    return models
      .filter((m) => m.supportedGenerationMethods?.includes('generateContent'))
      .map((m) => ({ id: m.name.replace(/^models\//, ''), ...(m.displayName ? { name: m.displayName } : {}), ...(m.inputTokenLimit ? { contextWindow: m.inputTokenLimit } : {}), ...(m.thinking !== undefined ? { thinking: m.thinking } : {}) }))
  }
  if (preset.protocol === 'anthropic' && !preset.modelsURL) {
    const body = await get(`${base}/v1/models?limit=100`, { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' })
    return ((body.data as Array<{ id: string; display_name?: string }>) ?? []).map((m) => ({ id: m.id, ...(m.display_name ? { name: m.display_name } : {}) }))
  }
  const body = await get(`${base}/models`, { authorization: `Bearer ${apiKey}` })
  return ((body.data as Array<{ id: string; name?: string; context_length?: number }>) ?? []).map((m) => ({
    id: m.id,
    ...(m.name && m.name !== m.id ? { name: m.name } : {}),
    ...(m.context_length ? { contextWindow: m.context_length } : {}),
  }))
}
