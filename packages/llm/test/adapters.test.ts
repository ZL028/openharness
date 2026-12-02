import { describe, expect, it } from 'vitest'
import {
  buildAnthropicBody,
  buildChatBody,
  buildGeminiBody,
  buildResponsesBody,
  createProvider,
  geminiSchema,
  listModels,
  parseChatStream,
  parseGeminiStream,
  parseResponsesStream,
  presetById,
  resolveCapabilities,
  SIGNATURE_PREFIX,
  type Message,
  type ModelRequest,
  type ModelResponse,
  type StreamEvent,
} from '../src/index.ts'

const data = (payloads: unknown[], done = false) => new Response(payloads.map((p) => `data: ${JSON.stringify(p)}\n\n`).join('') + (done ? 'data: [DONE]\n\n' : '')).body!

async function collect(stream: AsyncIterable<StreamEvent>): Promise<{ events: StreamEvent[]; response: ModelResponse }> {
  const events: StreamEvent[] = []
  for await (const event of stream) events.push(event)
  const done = events.at(-1)
  if (done?.type !== 'done') throw new Error('no done event')
  return { events, response: done.response }
}

const PNG = { type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/png' as const, data: 'AAAA' } }

/** One full tool round trip, with thinking and a screenshot in the tool result. */
const HISTORY: Message[] = [
  { role: 'user', content: [{ type: 'text', text: 'Take a screenshot' }] },
  {
    role: 'assistant',
    content: [
      { type: 'thinking', thinking: 'I will call the tool.' },
      { type: 'text', text: 'Calling.' },
      { type: 'tool_use', id: 'call_1', name: 'desktop_screenshot', input: { window: 'Notepad' } },
    ],
  },
  { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_1', content: [{ type: 'text', text: 'ok' }, PNG] }, { type: 'text', text: 'note' }] },
]

const TOOLS = [{ name: 'desktop_screenshot', description: 'Screenshot', input_schema: { type: 'object', properties: { window: { type: 'string' } }, required: ['window'], additionalProperties: false, $schema: 'x' } }]

const request = (extra: Partial<ModelRequest> = {}): ModelRequest => ({ model: 'm', system: 'SYS', messages: HISTORY, tools: TOOLS, toolChoice: 'auto', effort: 'high', ...extra })

describe('OpenAI Chat Completions', () => {
  it('maps the history: tool messages right after tool_calls, images after them, reasoning echoed', () => {
    const body = buildChatBody(request(), 'qwen', true) as { messages: Array<Record<string, unknown>>; enable_thinking: boolean; thinking_budget: number; tools: unknown[] }
    expect(body.messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool', 'user'])
    expect(body.messages[2]).toMatchObject({ content: 'Calling.', reasoning_content: 'I will call the tool.', tool_calls: [{ id: 'call_1', function: { name: 'desktop_screenshot', arguments: '{"window":"Notepad"}' } }] })
    expect(body.messages[3]).toEqual({ role: 'tool', tool_call_id: 'call_1', content: 'ok' })
    const tail = body.messages[4]!.content as Array<{ type: string }>
    expect(tail.map((p) => p.type)).toEqual(['text', 'image_url', 'text'])
    expect(body).toMatchObject({ enable_thinking: true, thinking_budget: 16384, tools: [{ type: 'function', function: { name: 'desktop_screenshot' } }] })
  })

  it('uses each vendor thinking parameter and omits reasoning echo when asked', () => {
    expect(buildChatBody(request(), 'openai', false)).toMatchObject({ reasoning_effort: 'high' })
    expect(buildChatBody(request({ effort: 'medium' }), 'openai', false)).toMatchObject({ reasoning_effort: 'medium' })
    expect(buildChatBody(request({ thinking: false }), 'openai', false)).not.toHaveProperty('reasoning_effort')
    expect(buildChatBody(request({ thinking: false }), 'type', true)).toMatchObject({ thinking: { type: 'disabled' } })
    expect(buildChatBody(request({ effort: 'max' }), 'openrouter', false)).toMatchObject({ reasoning: { effort: 'high' } })
    const plain = buildChatBody(request(), 'none', false) as { messages: Array<Record<string, unknown>> }
    expect(plain.messages[2]).not.toHaveProperty('reasoning_content')
  })

  it('parses reasoning, text, split tool-call arguments and cached usage', async () => {
    const { events, response } = await collect(
      parseChatStream(
        data(
          [
            { model: 'qwen-x', choices: [{ delta: { reasoning_content: 'think ' } }] },
            { choices: [{ delta: { reasoning_content: 'more' } }] },
            { choices: [{ delta: { content: 'Hi' } }] },
            { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'read', arguments: '{"pa' } }] } }] },
            { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'th":"a"}' } }] } }] },
            { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
            { choices: [], usage: { prompt_tokens: 100, completion_tokens: 9, prompt_tokens_details: { cached_tokens: 80 } } },
          ],
          true,
        ),
      ),
    )
    expect(events.filter((e) => e.type === 'tool_use_delta').map((e) => (e as { partialJson: string }).partialJson).join('')).toBe('{"path":"a"}')
    expect(response).toMatchObject({
      model: 'qwen-x',
      stopReason: 'tool_use',
      usage: { inputTokens: 20, cacheReadTokens: 80, outputTokens: 9 },
      content: [{ type: 'thinking', thinking: 'think more' }, { type: 'text', text: 'Hi' }, { type: 'tool_use', id: 'c1', name: 'read', input: { path: 'a' } }],
    })
  })

  it('fails retryably when the stream ends without a finish reason', async () => {
    await expect(collect(parseChatStream(data([{ choices: [{ delta: { content: 'x' } }] }])))).rejects.toMatchObject({ retryable: true })
  })
})

describe('OpenAI Responses', () => {
  it('round-trips encrypted reasoning and maps tool calls / outputs', () => {
    const signature = SIGNATURE_PREFIX.openai + JSON.stringify({ id: 'rs_1', encrypted_content: 'ENC' })
    const messages: Message[] = [HISTORY[0]!, { role: 'assistant', content: [{ type: 'thinking', thinking: 'sum', signature }, ...HISTORY[1]!.content.slice(1)] } as Message, HISTORY[2]!]
    const body = buildResponsesBody(request({ messages })) as { input: Array<Record<string, unknown>>; reasoning: unknown; include: string[]; store: boolean; instructions: string }
    expect(body).toMatchObject({ instructions: 'SYS', store: false, include: ['reasoning.encrypted_content'], reasoning: { effort: 'high', summary: 'auto' } })
    expect(buildResponsesBody(request({ fast: true }))).toMatchObject({ service_tier: 'priority' })
    expect(body.input.map((i) => i.type ?? i.role)).toEqual(['user', 'reasoning', 'message', 'function_call', 'function_call_output', 'user'])
    expect(body.input[1]).toMatchObject({ id: 'rs_1', encrypted_content: 'ENC', summary: [{ text: 'sum' }] })
    // Thinking from another provider (no oai: signature) is not sent.
    expect((buildResponsesBody(request()) as { input: Array<{ type?: string }> }).input.some((i) => i.type === 'reasoning')).toBe(false)
  })

  it('parses summary deltas, function calls and keeps the encrypted item', async () => {
    const { response } = await collect(
      parseResponsesStream(
        data([
          { type: 'response.created', response: { model: 'gpt-x' } },
          { type: 'response.output_item.added', output_index: 0, item: { type: 'reasoning', id: 'rs_9' } },
          { type: 'response.reasoning_summary_text.delta', output_index: 0, delta: 'Plan' },
          { type: 'response.output_item.done', output_index: 0, item: { type: 'reasoning', id: 'rs_9', encrypted_content: 'E9', summary: [{ text: 'Plan' }] } },
          { type: 'response.output_item.added', output_index: 1, item: { type: 'function_call', id: 'fc_1', call_id: 'call_7', name: 'glob' } },
          { type: 'response.function_call_arguments.delta', output_index: 1, item_id: 'fc_1', delta: '{"pattern":"*"}' },
          { type: 'response.output_item.done', output_index: 1, item: { type: 'function_call', id: 'fc_1', call_id: 'call_7', name: 'glob', arguments: '{"pattern":"*"}' } },
          { type: 'response.completed', response: { model: 'gpt-x', usage: { input_tokens: 50, output_tokens: 7, input_tokens_details: { cached_tokens: 30 } } } },
        ]),
      ),
    )
    expect(response.stopReason).toBe('tool_use')
    expect(response.usage).toEqual({ inputTokens: 20, cacheReadTokens: 30, outputTokens: 7 })
    expect(response.content[0]).toEqual({ type: 'thinking', thinking: 'Plan', signature: `${SIGNATURE_PREFIX.openai}{"id":"rs_9","encrypted_content":"E9"}` })
    expect(response.content[1]).toEqual({ type: 'tool_use', id: 'call_7', name: 'glob', input: { pattern: '*' } })
  })
})

describe('Gemini', () => {
  it('sanitises JSON Schema to the supported subset', () => {
    expect(geminiSchema(TOOLS[0]!.input_schema)).toEqual({ type: 'object', properties: { window: { type: 'string' } }, required: ['window'] })
    expect(geminiSchema({ type: ['string', 'null'] })).toEqual({ type: 'string', nullable: true })
  })

  it('names function responses and re-attaches the thought signature', () => {
    const messages: Message[] = [HISTORY[0]!, { role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: `${SIGNATURE_PREFIX.gemini}SIG` }, ...HISTORY[1]!.content.slice(1)] } as Message, HISTORY[2]!]
    const body = buildGeminiBody(request({ messages })) as { contents: Array<{ role: string; parts: Array<Record<string, unknown>> }>; generationConfig: unknown; toolConfig: unknown }
    expect(body.contents.map((c) => c.role)).toEqual(['user', 'model', 'user'])
    expect(body.contents[1]!.parts[1]).toEqual({ functionCall: { name: 'desktop_screenshot', args: { window: 'Notepad' } }, thoughtSignature: 'SIG' })
    expect(body.contents[2]!.parts[0]).toEqual({ functionResponse: { name: 'desktop_screenshot', response: { content: 'ok' } } })
    expect(body.contents[2]!.parts.at(-1)).toEqual({ inlineData: { mimeType: 'image/png', data: 'AAAA' } })
    expect(body).toMatchObject({ toolConfig: { functionCallingConfig: { mode: 'AUTO' } }, generationConfig: { thinkingConfig: { thinkingBudget: 16384, includeThoughts: true } } })
    expect(buildGeminiBody(request({ thinking: false }))).toMatchObject({ generationConfig: { thinkingConfig: { thinkingBudget: 0 } } })
  })

  it('parses thoughts, function calls, signature and usage', async () => {
    const { response } = await collect(
      parseGeminiStream(
        data([
          { candidates: [{ content: { parts: [{ text: 'hmm', thought: true }] } }] },
          { candidates: [{ content: { parts: [{ functionCall: { name: 'read', args: { path: 'a' } }, thoughtSignature: 'S1' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 40, cachedContentTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 3 } },
        ]),
        'gemini-x',
      ),
    )
    expect(response.stopReason).toBe('tool_use')
    expect(response.usage).toEqual({ inputTokens: 30, cacheReadTokens: 10, outputTokens: 8 })
    expect(response.content[0]).toEqual({ type: 'thinking', thinking: 'hmm', signature: `${SIGNATURE_PREFIX.gemini}S1` })
    expect(response.content[1]).toMatchObject({ type: 'tool_use', name: 'read', input: { path: 'a' } })
  })
})

describe('Anthropic (Claude style)', () => {
  it('drops unsigned or foreign thinking and uses adaptive thinking with effort and fast mode', () => {
    const messages: Message[] = [
      HISTORY[0]!,
      { role: 'assistant', content: [{ type: 'thinking', thinking: 'a', signature: 'claude-sig' }, { type: 'thinking', thinking: 'b' }, { type: 'thinking', thinking: 'c', signature: `${SIGNATURE_PREFIX.openai}{}` }, { type: 'text', text: 'x' }] },
    ]
    const body = buildAnthropicBody(request({ messages, maxTokens: 20_000, effort: 'max', fast: true }), 'claude') as { messages: Message[] }
    expect(body.messages[1]!.content).toEqual([{ type: 'thinking', thinking: 'a', signature: 'claude-sig' }, { type: 'text', text: 'x' }])
    expect(body).toMatchObject({ max_tokens: 20_000, thinking: { type: 'adaptive' }, output_config: { effort: 'max' }, speed: 'fast' })
    expect(buildAnthropicBody(request({ thinking: false }), 'claude')).toMatchObject({ thinking: { type: 'disabled' }, output_config: undefined })
    // DeepSeek has no 'medium': it maps to 'high'.
    expect(buildAnthropicBody(request({ effort: 'medium' }), 'deepseek')).toMatchObject({ output_config: { effort: 'high' } })
  })
})

describe('model capabilities', () => {
  it('follows curated data, vendor rules and explicit fields', () => {
    const caps = (provider: string, id: string, extra = {}) => resolveCapabilities(presetById(provider)!, { id, ...extra })
    expect(caps('deepseek', 'deepseek-flash')).toEqual({ efforts: ['low', 'high', 'max'], canDisable: true, fast: false })
    expect(caps('anthropic', 'claude-opus-5-5')).toEqual({ efforts: ['low', 'medium', 'high', 'max'], canDisable: true, fast: true })
    expect(caps('openai', 'gpt-4.1')).toMatchObject({ efforts: [], fast: true })
    expect(caps('openai', 'gpt-5.2')).toEqual({ efforts: ['low', 'medium', 'high'], canDisable: false, fast: true })
    expect(caps('gemini', 'gemini-3-pro')).toMatchObject({ canDisable: false })
    expect(caps('zhipu', 'glm-x')).toEqual({ efforts: ['high'], canDisable: true, fast: false })
    expect(caps('moonshot', 'kimi-x')).toEqual({ efforts: [], canDisable: false, fast: false })
    expect(caps('moonshot', 'kimi-x', { efforts: ['low', 'high'], canDisable: true })).toMatchObject({ efforts: ['low', 'high'], canDisable: true })
  })
})

describe('provider presets', () => {
  it('creates providers per protocol and lists models through the right endpoint', async () => {
    const urls: string[] = []
    const fakeFetch = (async (url: string | URL | Request) => {
      urls.push(String(url))
      return new Response(JSON.stringify(String(url).includes('generativelanguage') ? { models: [{ name: 'models/g1', inputTokenLimit: 1000, supportedGenerationMethods: ['generateContent'] }, { name: 'models/embed', supportedGenerationMethods: ['embedContent'] }] } : { data: [{ id: 'm1', context_length: 4096 }] }))
    }) as typeof fetch
    expect(createProvider(presetById('qwen')!, { apiKey: 'k' }).name).toBe('通义千问（阿里云百炼）')
    expect(() => createProvider(presetById('openai')!, { apiKey: '' })).toThrow()
    expect(createProvider(presetById('ollama')!, { apiKey: '' })).toBeTruthy()
    expect(await listModels(presetById('deepseek')!, { apiKey: 'k', fetch: fakeFetch })).toEqual([{ id: 'm1', contextWindow: 4096 }])
    expect(await listModels(presetById('gemini')!, { apiKey: 'k', fetch: fakeFetch })).toEqual([{ id: 'g1', contextWindow: 1000 }])
    expect(urls).toEqual(['https://api.deepseek.com/models', 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=200'])
  })
})
