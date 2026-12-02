import { micromark } from 'micromark'
import { gfm, gfmHtml } from 'micromark-extension-gfm'
import { memo, useDeferredValue, useEffect, useMemo, useRef } from 'react'
import styles from './Markdown.module.css'

/** Raw HTML in the source is escaped by micromark (no `allowDangerousHtml`), so the output is safe to inject. */
function render(source: string): string {
  const html = micromark(source, { extensions: [gfm()], htmlExtensions: [gfmHtml()] })
  // Wrap fenced code in a block with a language label and a copy button (handled by delegation below).
  return html.replace(/<pre><code(?: class="language-([\w+-]+)")?>([\s\S]*?)<\/code><\/pre>/g, (_m, lang: string | undefined, code: string) => {
    const label = lang ?? 'text'
    const cls = lang ? ` class="language-${lang}"` : ''
    return `<div class="${styles.code}"><div class="${styles.codeHead}"><span>${label}</span><button type="button" data-copy class="${styles.copy}">复制</button></div><pre><code${cls}>${code}</code></pre></div>`
  })
}

type Highlighter = (code: string, lang: string) => Promise<string>
let highlighter: Promise<Highlighter> | undefined

/** Shiki is loaded lazily on first use; languages load on demand. */
function getHighlighter(): Promise<Highlighter> {
  highlighter ??= import('shiki').then(({ codeToHtml, bundledLanguages }) => async (code: string, lang: string) => {
    const language = lang in bundledLanguages ? lang : 'text'
    return codeToHtml(code, { lang: language, themes: { light: 'github-light', dark: 'github-dark' }, defaultColor: false })
  })
  return highlighter
}

export const Markdown = memo(function Markdown({ source, streaming = false }: { source: string; streaming?: boolean }) {
  // While streaming, React may skip intermediate renders: at most one Markdown parse per frame.
  const deferred = useDeferredValue(source)
  const html = useMemo(() => render(streaming ? deferred : source), [streaming, deferred, source])
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (streaming || !ref.current) return
    let cancelled = false
    const blocks = ref.current.querySelectorAll<HTMLElement>('pre > code')
    void getHighlighter().then(async (highlight) => {
      for (const code of blocks) {
        const lang = /language-([\w+-]+)/.exec(code.className)?.[1] ?? 'text'
        const highlighted = await highlight(code.textContent ?? '', lang).catch(() => null)
        if (cancelled || !highlighted || !code.parentElement?.isConnected) continue
        const wrapper = document.createElement('div')
        wrapper.innerHTML = highlighted
        const pre = wrapper.firstElementChild
        if (pre) code.parentElement.replaceWith(pre)
      }
    })
    return () => {
      cancelled = true
    }
  }, [html, streaming])

  const onClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-copy]')
    const pre = button?.parentElement?.nextElementSibling
    if (!button || !pre) return
    void navigator.clipboard.writeText(pre.textContent ?? '').then(() => {
      button.textContent = '已复制'
      setTimeout(() => (button.textContent = '复制'), 1500)
    })
  }

  return <div ref={ref} className={styles.markdown} onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />
})
