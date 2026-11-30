import { micromark } from 'micromark'
import { gfm, gfmHtml } from 'micromark-extension-gfm'
import { memo, useEffect, useMemo, useRef } from 'react'
import styles from './Markdown.module.css'

/** Raw HTML in the source is escaped by micromark (no `allowDangerousHtml`), so the output is safe to inject. */
function render(source: string): string {
  return micromark(source, { extensions: [gfm()], htmlExtensions: [gfmHtml()] })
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
  const html = useMemo(() => render(source), [source])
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

  return <div ref={ref} className={styles.markdown} dangerouslySetInnerHTML={{ __html: html }} />
})
