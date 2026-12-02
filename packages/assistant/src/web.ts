import { defineTool, type ToolDefinition } from '@openharness/core'
import { z } from 'zod'

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 OpenHarness'

export interface SearchResult {
  title: string
  url: string
  snippet: string
}

function decode(text: string): string {
  return text
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;|&ensp;|&emsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/\s+/g, ' ')
    .trim()
}

/** Results from Bing's HTML page (no key). Brittle by nature: layout changes yield an empty list, not wrong data. */
export function parseBing(html: string): SearchResult[] {
  const results: SearchResult[] = []
  for (const block of html.split(/<li class="b_algo"/).slice(1)) {
    const link = /<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(block)
    if (!link) continue
    const snippet = /<p[^>]*>([\s\S]*?)<\/p>/.exec(block)?.[1] ?? /class="b_caption"[^>]*>([\s\S]*?)<\/div>/.exec(block)?.[1] ?? ''
    results.push({ title: decode(link[2]!), url: decode(link[1]!), snippet: decode(snippet).slice(0, 300) })
  }
  return results
}

/** Results from Baidu's HTML page (no key). Links are Baidu redirects unless the block carries the real URL (mu). */
export function parseBaidu(html: string): SearchResult[] {
  const results: SearchResult[] = []
  for (const block of html.split(/<div[^>]+class="[^"]*\bc-container\b[^"]*"/).slice(1)) {
    const link = /<h3[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(block)
    if (!link) continue
    const real = /\bmu="(https?:[^"]+)"/.exec(block.slice(0, 600))?.[1]?.replace(/^https?:\/\/nourl\..*/, '') || undefined
    const rest = block.slice((link.index ?? 0) + link[0].length, (link.index ?? 0) + link[0].length + 4000)
    const snippet = htmlToText(rest).text.replace(/<[^>]*>?/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300)
    const title = decode(link[2]!)
    if (title) results.push({ title, url: decode(real ?? link[1]!), snippet })
  }
  return results
}

/** Readable text of an HTML page: drops scripts, styles and markup, keeps headings and paragraphs as lines. */
export function htmlToText(html: string): { title: string; text: string } {
  const title = decode(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '')
  const body = html
    .replace(/<(head|title|script|style|noscript|svg|template)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section|\/article)[^>]*>/gi, '\n')
  const text = body
    .split('\n')
    .map(decode)
    .filter((line) => line.length > 1)
    .join('\n')
  return { title, text }
}

export interface WebOptions {
  fetch?: typeof fetch
  /** Tavily API key, when configured: faster and more stable than the HTML fallback. */
  searchKey?: () => string | undefined
}

export function webTools(options: WebOptions = {}): ToolDefinition[] {
  const doFetch = options.fetch ?? fetch
  return [
    defineTool({
      name: 'web_search',
      description: 'Search the web. Returns titles, URLs and snippets; open promising results with web_fetch (or the browser for pages that need login or scripts). Include the city and dates in queries about places and prices.',
      schema: z.object({ query: z.string().min(1).max(300), limit: z.number().int().min(1).max(10).optional() }),
      concurrencySafe: true,
      label: (input) => input.query,
      async execute(input, context) {
        const limit = input.limit ?? 8
        const key = options.searchKey?.()
        let results: SearchResult[]
        let source: string
        if (key) {
          const response = await doFetch('https://api.tavily.com/search', {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
            body: JSON.stringify({ query: input.query, max_results: limit }),
            signal: context.signal,
          })
          if (!response.ok) return { content: `Search API failed: HTTP ${response.status}`, isError: true }
          const body = (await response.json()) as { results?: Array<{ title: string; url: string; content: string }> }
          results = (body.results ?? []).map((r) => ({ title: r.title, url: r.url, snippet: r.content.slice(0, 300) }))
          source = 'Tavily'
        } else {
          // Keyless: Baidu first (anonymous Bing requests often get unrelated results), Bing as the fallback.
          const headers = { 'user-agent': UA, 'accept-language': 'zh-CN,zh;q=0.9' }
          const page = (url: string) => doFetch(url, { headers, signal: context.signal }).then((r) => (r.ok ? r.text() : '')).catch((error: unknown) => {
            if (context.signal.aborted) throw error
            return ''
          })
          results = parseBaidu(await page(`https://www.baidu.com/s?wd=${encodeURIComponent(input.query)}&rn=${Math.max(limit, 10)}`)).slice(0, limit)
          source = 'Baidu'
          if (!results.length) {
            results = parseBing(await page(`https://cn.bing.com/search?q=${encodeURIComponent(input.query)}&setlang=zh-Hans`)).slice(0, limit)
            source = 'Bing'
          }
        }
        if (!results.length) return { content: 'No results (the search page may have changed or blocked the request). Try different words or use the browser.' }
        const lines = results.map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}\n   ${r.snippet}`)
        return { content: `Results from ${source} at ${new Date().toLocaleString('zh-CN')}:\n${lines.join('\n')}` }
      },
    }),
    defineTool({
      name: 'web_fetch',
      description: 'Read a web page as plain text (static HTML only). For pages that need login, scripts or interaction, use the browser tools instead.',
      schema: z.object({ url: z.string().url().max(2048), maxChars: z.number().int().min(500).max(40_000).optional() }),
      concurrencySafe: true,
      label: (input) => input.url,
      async execute(input, context) {
        if (!/^https?:\/\//i.test(input.url)) return { content: 'Only http(s) URLs can be fetched.', isError: true }
        const response = await doFetch(input.url, { headers: { 'user-agent': UA, 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8' }, redirect: 'follow', signal: context.signal })
        if (!response.ok) return { content: `HTTP ${response.status} for ${input.url}`, isError: true }
        const type = response.headers.get('content-type') ?? ''
        const raw = await response.text()
        const { title, text } = /html/i.test(type) || /<html/i.test(raw.slice(0, 500)) ? htmlToText(raw) : { title: '', text: raw }
        const max = input.maxChars ?? 12_000
        const body = text.length > max ? `${text.slice(0, max)}\n… (${text.length - max} more characters)` : text
        return { content: `${title ? `# ${title}\n` : ''}Fetched ${response.url || input.url} at ${new Date().toLocaleString('zh-CN')}\n\n${body || '(no readable text; the page may need the browser)'}` }
      },
    }),
  ]
}
