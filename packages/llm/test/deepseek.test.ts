import { describe, expect, it } from 'vitest'
import { buildRequestBody, DeepSeekProvider, ModelError, parseMessageStream, withRetry, type ModelProvider, type StreamEvent } from '../src/index.ts'

function sse(frames: Array<[string, unknown]>): ReadableStream<Uint8Array> {
  const text = frames.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('')
  return new Response(text).body!
}

const TOOL_TURN: Array<[string, unknown]> = [
  ['message_start', { type: 'message_start', message: { model: 'deepseek-flash', usage: { input_tokens: 100, cache_read_input_tokens: 0, output_tokens: 1 } } }],
  ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }],
  ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Need to ' } }],
  ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'list files.' } }],
  ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig' } }],
  ['content_block_stop', { type: 'content_block_stop', index: 0 }],
  ['content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }],
  ['content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Listing.' } }],
  ['content_block_stop', { type: 'content_block_stop', index: 1 }],
  ['content_block_start', { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'call_1', name: 'glob', input: {} } }],
  ['content_block_delta', { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"pattern":' } }],
  ['content_block_delta', { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '"*.ts"}' } }],
  ['content_block_stop', { type: 'content_block_stop', index: 2 }],
  ['ping', { type: 'ping' }],
  ['message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { input_tokens: 40, cache_read_input_tokens: 60, output_tokens: 25 } }],
  ['message_stop', { type: 'message_stop' }],
]

async function collect(stream: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = []
  for await (const event of stream) events.push(event)
  return events
}

describe('parseMessageStream', () => {
  it('assembles thinking, text and tool_use blocks with final usage', async () => {
    const events = await collect(parseMessageStream(sse(TOOL_TURN)))
    expect(events.filter((e) => e.type === 'thinking_delta').map((e) => (e as { text: string }).text).join('')).toBe('Need to list files.')
    const done = events.at(-1)
    expect(done?.type).toBe('done')
    if (done?.type !== 'done') return
    expect(done.response.content).toEqual([
      { type: 'thinking', thinking: 'Need to list files.', signature: 'sig' },
      { type: 'text', text: 'Listing.' },
      { type: 'tool_use', id: 'call_1', name: 'glob', input: { pattern: '*.ts' } },
    ])
    expect(done.response.stopReason).toBe('tool_use')
    expect(done.response.usage).toEqual({ inputTokens: 40, cacheReadTokens: 60, outputTokens: 25 })
    expect(done.response.model).toBe('deepseek-flash')
  })

  it('fails when the stream closes before message_stop', async () => {
    await expect(collect(parseMessageStream(sse(TOOL_TURN.slice(0, 5))))).rejects.toThrow(ModelError)
  })

  it('surfaces unnamed error frames', async () => {
    const body = new Response('data: {"error":{"message":"timeout waiting"}}\n\n').body!
    await expect(collect(parseMessageStream(body))).rejects.toThrow('timeout waiting')
  })

  it('keeps invalid tool JSON for the pipeline to report', async () => {
    const frames: Array<[string, unknown]> = [
      ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'c', name: 'read' } }],
      ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"path": ' } }],
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
      ['message_stop', { type: 'message_stop' }],
    ]
    const done = (await collect(parseMessageStream(sse(frames)))).at(-1)
    expect(done?.type === 'done' && done.response.content[0]).toEqual({ type: 'tool_use', id: 'c', name: 'read', input: { _invalid_json: '{"path": ' } })
  })
})

describe('DeepSeekProvider', () => {
  it('posts an Anthropic-format request with thinking and effort', async () => {
    let captured: { url: string; init: RequestInit } | undefined
    const fakeFetch = (async (url: string, init: RequestInit) => {
      captured = { url, init }
      return new Response(sse(TOOL_TURN), { status: 200 })
    }) as unknown as typeof fetch
    const provider = new DeepSeekProvider({ apiKey: 'k', fetch: fakeFetch })
    await collect(provider.stream({ model: 'deepseek-flash', system: 'sys', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], effort: 'max' }))
    expect(captured?.url).toBe('https://api.deepseek.com/anthropic/v1/messages')
    expect(captured).toBeDefined()
    const { init } = captured!
    const body = JSON.parse(String(init.body)) as Record<string, unknown>
    expect(body).toMatchObject({ model: 'deepseek-flash', system: 'sys', thinking: { type: 'enabled' }, output_config: { effort: 'max' }, stream: true })
    expect((init.headers as Record<string, string>)['x-api-key']).toBe('k')
  })

  it('maps HTTP errors to retryable ModelErrors', async () => {
    const fakeFetch = (async () => new Response('{"error":{"message":"busy"}}', { status: 503 })) as unknown as typeof fetch
    const provider = new DeepSeekProvider({ apiKey: 'k', fetch: fakeFetch })
    const error = await collect(provider.stream({ model: 'm', system: '', messages: [] })).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ModelError)
    expect((error as ModelError).retryable).toBe(true)
    expect((error as ModelError).message).toContain('busy')
  })

  it('omits effort when thinking is disabled', () => {
    expect(buildRequestBody({ model: 'm', system: '', messages: [], thinking: false, effort: 'high' })).toMatchObject({ thinking: { type: 'disabled' }, output_config: undefined })
  })
})

describe('withRetry', () => {
  it('retries failures before the first event only', async () => {
    let calls = 0
    const flaky: ModelProvider = {
      name: 'flaky',
      async *stream() {
        calls++
        if (calls < 3) throw new ModelError('503', { retryable: true })
        yield { type: 'text_delta', text: 'ok' }
      },
    }
    const events = await collect(withRetry(flaky, { baseDelayMs: 1 }).stream({ model: 'm', system: '', messages: [] }))
    expect(calls).toBe(3)
    expect(events).toEqual([{ type: 'text_delta', text: 'ok' }])
  })

  it('does not retry non-retryable errors', async () => {
    let calls = 0
    const bad: ModelProvider = {
      name: 'bad',
      // eslint-disable-next-line require-yield
      async *stream() {
        calls++
        throw new ModelError('400', { retryable: false })
      },
    }
    await expect(collect(withRetry(bad, { baseDelayMs: 1 }).stream({ model: 'm', system: '', messages: [] }))).rejects.toThrow('400')
    expect(calls).toBe(1)
  })
})
