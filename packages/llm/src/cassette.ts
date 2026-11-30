/**
 * Record / replay of raw HTTP exchanges with the model API. A recorded
 * "cassette" lets tests drive the real adapter and agent loop offline and
 * deterministically, and doubles as a regression snapshot of every request.
 */

export interface CassetteInteraction {
  request: { url: string; body: unknown }
  response: { status: number; body: string }
}

export interface Cassette {
  version: 1
  name: string
  recordedAt: string
  interactions: CassetteInteraction[]
}

export function createCassette(name: string): Cassette {
  return { version: 1, name, recordedAt: new Date().toISOString(), interactions: [] }
}

/** Wraps fetch so every exchange is appended to `cassette`. The response is buffered, then re-served. */
export function recordingFetch(cassette: Cassette, inner: typeof fetch = fetch): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const response = await inner(input, init)
    const body = await response.text()
    cassette.interactions.push({
      request: { url: String(input instanceof Request ? input.url : input), body: typeof init?.body === 'string' ? JSON.parse(init.body) : null },
      response: { status: response.status, body },
    })
    return new Response(body, { status: response.status, headers: response.headers })
  }) as typeof fetch
}

export interface ReplayingFetch {
  fetch: typeof fetch
  /** Request bodies actually sent during replay, in order. */
  readonly requests: unknown[]
  readonly remaining: number
}

/** Serves recorded responses in order; fails loudly if the code under test makes an extra request. */
export function replayingFetch(cassette: Cassette, options: { transform?: (text: string) => string } = {}): ReplayingFetch {
  const transform = options.transform ?? ((text: string) => text)
  const queue = [...cassette.interactions]
  const requests: unknown[] = []
  const fakeFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    const next = queue.shift()
    if (!next) throw new Error(`Cassette "${cassette.name}" has no more recorded responses`)
    requests.push(typeof init?.body === 'string' ? JSON.parse(init.body) : null)
    return new Response(transform(next.response.body), { status: next.response.status, headers: { 'content-type': 'text/event-stream' } })
  }) as typeof fetch
  return {
    fetch: fakeFetch,
    requests,
    get remaining() {
      return queue.length
    },
  }
}

/**
 * Merges consecutive deltas of the same content block into one SSE frame.
 * Streaming splits text and tool-call JSON at arbitrary points (a path can be
 * cut in half), so recordings are coalesced before redaction. Parsing is
 * unaffected: the adapter accepts any chunking.
 */
export function coalesceSse(body: string): string {
  const frames = body.split(/\r?\n\r?\n/).filter((frame) => frame.trim())
  const out: Array<{ event: string | undefined; data: Record<string, unknown> | string }> = []
  for (const frame of frames) {
    const event = /^event:\s*(.*)$/m.exec(frame)?.[1]
    const dataLine = /^data:\s*(.*)$/m.exec(frame)?.[1] ?? ''
    let data: Record<string, unknown> | string = dataLine
    try {
      data = JSON.parse(dataLine) as Record<string, unknown>
    } catch {
      // keep non-JSON frames verbatim
    }
    const previous = out.at(-1)
    if (typeof data === 'object' && data.type === 'content_block_delta' && previous && typeof previous.data === 'object' && previous.data.type === 'content_block_delta' && previous.data.index === data.index) {
      const a = previous.data.delta as Record<string, string>
      const b = data.delta as Record<string, string>
      const key = { text_delta: 'text', thinking_delta: 'thinking', input_json_delta: 'partial_json', signature_delta: 'signature' }[b.type ?? '']
      if (key && a.type === b.type) {
        a[key] = (a[key] ?? '') + (b[key] ?? '')
        continue
      }
    }
    out.push({ event, data })
  }
  return out.map(({ event, data }) => `${event ? `event: ${event}\n` : ''}data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`).join('')
}

/**
 * Replaces a machine-specific path with numbered placeholders, covering every
 * JSON-escaping depth it can appear at (e.g. inside streamed tool-call JSON)
 * and both separator styles. `restorePath` performs the inverse substitution.
 */
export function redactPath(text: string, path: string, token = 'CWD'): string {
  let out = text
  for (const [variant, label] of [[path, token], [path.replaceAll('\\', '/'), `${token}_FWD`]] as const) {
    for (let depth = 3; depth >= 0; depth--) out = out.replaceAll(escapeDepth(variant, depth), `{{${label}:${depth}}}`)
  }
  return out
}

export function restorePath(text: string, path: string, token = 'CWD'): string {
  return text.replace(new RegExp(`\\{\\{${token}(_FWD)?:(\\d)\\}\\}`, 'g'), (_m, fwd: string | undefined, depth: string) =>
    escapeDepth(fwd ? path.replaceAll('\\', '/') : path, Number(depth)),
  )
}

function escapeDepth(value: string, depth: number): string {
  let out = value
  for (let i = 0; i < depth; i++) out = JSON.stringify(out).slice(1, -1)
  return out
}
