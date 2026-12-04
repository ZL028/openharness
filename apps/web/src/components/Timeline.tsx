import { cacheHitRate, type TimelineItem } from '@openharness/protocol'
import { useVirtualizer } from '@tanstack/react-virtual'
import clsx from 'clsx'
import { Check, ChevronRight, Copy, RotateCcw, Sparkles } from 'lucide-react'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Markdown } from './Markdown.tsx'
import styles from './Timeline.module.css'
import { ActivityRow, EXPLORE_TOOLS, ExploreGroup, type ToolItem } from './ToolCard.tsx'

const REASONS: Record<string, string> = {
  completed: '完成',
  cancelled: '已取消',
  max_steps: '达到最大步数',
  max_tokens: '输出达到长度上限',
  error: '出错',
}

type Row = { key: string; item: TimelineItem } | { key: string; explore: ToolItem[] }

/** Consecutive read / glob / grep calls (2+) collapse into one "已探索" row; empty assistant steps are skipped. */
function toRows(items: TimelineItem[]): Row[] {
  const rows: Row[] = []
  let run: ToolItem[] = []
  const flush = () => {
    if (run.length >= 2) rows.push({ key: `x-${run[0]!.id}`, explore: run })
    else for (const tool of run) rows.push({ key: tool.id, item: tool })
    run = []
  }
  for (const item of items) {
    if (item.kind === 'tool' && EXPLORE_TOOLS.has(item.name)) {
      run.push(item)
      continue
    }
    if (item.kind === 'assistant' && !item.text && !item.thinking && !item.streaming) continue
    flush()
    rows.push({ key: item.id, item })
  }
  flush()
  return rows
}
/** Read-only rendering of a finished timeline (older segments of the main conversation); not virtualised. */
export function StaticTimeline({ items }: { items: TimelineItem[] }) {
  const rows = useMemo(() => toRows(items), [items])
  return (
    <>
      {rows.map((row) => (
        <div key={row.key} className={styles.row} style={{ position: 'relative', transform: 'none' }}>
          {'explore' in row ? <ExploreGroup tools={row.explore} /> : <Item item={row.item} canRegenerate={false} onRegenerate={() => undefined} />}
        </div>
      ))}
    </>
  )
}

export function Timeline({ items, running, onRegenerate, children, header }: { items: TimelineItem[]; running: boolean; onRegenerate: () => void; children?: React.ReactNode; header?: React.ReactNode }) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  const rows = useMemo(() => toRows(items), [items])
  const lastAssistant = useMemo(() => items.findLast((i) => i.kind === 'assistant')?.id, [items])

  // Long sessions only render the rows on screen; heights are measured as they render.
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 80,
    overscan: 8,
    scrollMargin: listRef.current?.offsetTop ?? 0,
    getItemKey: (index) => rows[index]!.key,
  })
  const totalSize = virtualizer.getTotalSize()

  // Follow new output only while the user is at the bottom. Any scroll we did not cause
  // (wheel, scrollbar drag, keys, touch) that leaves the bottom stops following; returning resumes it.
  const autoTop = useRef(-1)
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!following.current || !el) return
    el.scrollTop = el.scrollHeight
    autoTop.current = el.scrollTop
  }, [totalSize, items, children])
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const onScroll = () => {
      if (el.scrollHeight - el.scrollTop - el.clientHeight < 24) following.current = true
      else if (Math.abs(el.scrollTop - autoTop.current) > 2) following.current = false
    }
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < 0) following.current = false
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    el.addEventListener('wheel', onWheel, { passive: true })
    return () => {
      el.removeEventListener('scroll', onScroll)
      el.removeEventListener('wheel', onWheel)
    }
  }, [])

  const margin = virtualizer.options.scrollMargin
  const visible = virtualizer.getVirtualItems()
  // Navigator: one tick per user message; the active one is the last that starts above the viewport's upper third.
  const turns = useMemo(
    () =>
      rows.flatMap((row, index) => ('item' in row && row.item.kind === 'user' && !row.item.steer ? [{ index, text: row.item.text }] : [])),
    [rows],
  )
  const anchor = (scrollRef.current?.scrollTop ?? 0) + (scrollRef.current?.clientHeight ?? 0) / 3
  const active = turns.findLast((turn) => (virtualizer.measurementsCache[turn.index]?.start ?? Infinity) <= anchor)?.index
  const jump = (index: number) => {
    following.current = false
    virtualizer.scrollToIndex(index, { align: 'start' })
  }

  return (
    <div className={styles.timelineWrap}>
      <div ref={scrollRef} className={styles.scroller} tabIndex={-1}>
        <div className={styles.column}>
          {header}
          <div ref={listRef} style={{ height: totalSize, position: 'relative' }}>
            {visible.map((virtual) => {
              const row = rows[virtual.index]!
              return (
                <div key={virtual.key} data-index={virtual.index} ref={virtualizer.measureElement} className={styles.row} style={{ transform: `translateY(${virtual.start - margin}px)` }}>
                  {'explore' in row ? <ExploreGroup tools={row.explore} /> : <Item item={row.item} canRegenerate={!running && row.item.id === lastAssistant} onRegenerate={onRegenerate} />}
                </div>
              )
            })}
          </div>
          {children}
        </div>
      </div>
      {turns.length > 1 && <Navigator turns={turns} rows={rows} active={active} onJump={jump} />}
    </div>
  )
}

function Navigator({ turns, rows, active, onJump }: { turns: Array<{ index: number; text: string }>; rows: Row[]; active: number | undefined; onJump: (index: number) => void }) {
  return (
    <nav className={styles.navigator} aria-label="对话导航">
      {turns.map((turn, i) => {
        // Tick length hints at how much happened in that turn.
        const span = (turns[i + 1]?.index ?? rows.length) - turn.index
        return (
          <button type="button" key={turn.index} className={clsx(styles.tick, turn.index === active && styles.tickActive)} onClick={() => onJump(turn.index)}>
            <span className={styles.tickLine} style={{ width: `${Math.min(18, 8 + span)}px` }} />
            <span className={styles.tickPreview}>{turn.text.length > 80 ? `${turn.text.slice(0, 80)}…` : turn.text}</span>
          </button>
        )
      })}
    </nav>
  )
}

const Item = memo(function Item({ item, canRegenerate, onRegenerate }: { item: TimelineItem; canRegenerate: boolean; onRegenerate: () => void }) {
  switch (item.kind) {
    case 'user':
      return (
        <div className={styles.userRow}>
          <div className={clsx(styles.user, item.steer && styles.steer)}>
            {item.steer && <span className={styles.steerTag}>插话</span>}
            {item.text}
          </div>
        </div>
      )
    case 'assistant':
      return <Assistant item={item} canRegenerate={canRegenerate} onRegenerate={onRegenerate} />
    case 'tool':
      return <ActivityRow item={item} />
    case 'notice':
      return <div className={clsx(styles.notice, styles[`notice_${item.tone}`])}>{item.text}</div>
    case 'turn_end':
      return (
        <div className={clsx(styles.turnEnd, item.reason !== 'completed' && styles.turnEndWarn)}>
          {item.reason !== 'completed' && (
            <span>
              {REASONS[item.reason] ?? item.reason}
              {item.error ? `：${item.error}` : ''}
            </span>
          )}
          <span className={styles.usage}>
            {formatTokens(item.usage.inputTokens + item.usage.cacheReadTokens)} 输入 · 缓存 {Math.round(cacheHitRate(item.usage) * 100)}% · {formatTokens(item.usage.outputTokens)} 输出
          </span>
        </div>
      )
  }
})

function formatTokens(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n)
}

function Assistant({ item, canRegenerate, onRegenerate }: { item: Extract<TimelineItem, { kind: 'assistant' }>; canRegenerate: boolean; onRegenerate: () => void }) {
  const [showThinking, setShowThinking] = useState(false)
  const [copied, setCopied] = useState(false)
  const thinkingNow = item.streaming && !item.text
  const seconds = item.thinkingMs !== undefined && item.thinkingMs >= 1000 ? Math.round(item.thinkingMs / 1000) : undefined
  const copy = () =>
    void navigator.clipboard.writeText(item.text).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  return (
    <div className={styles.assistant}>
      {item.thinking && (
        <div className={styles.activity}>
          <button type="button" className={styles.activityLine} onClick={() => setShowThinking(!showThinking)} aria-expanded={showThinking}>
            <Sparkles size={14} className={styles.activityIcon} />
            <span className={clsx(styles.verb, thinkingNow && styles.shimmer)}>{thinkingNow ? '思考中' : seconds ? `思考了 ${seconds} 秒` : '思考过程'}</span>
            <span className={styles.activityMeta} />
            <ChevronRight size={13} className={clsx(styles.chevron, showThinking && styles.chevronOpen)} />
          </button>
          {showThinking && <div className={styles.thinkingBody}>{item.thinking}</div>}
        </div>
      )}
      {item.text && <Markdown source={item.text} streaming={item.streaming} />}
      {item.text && !item.streaming && (
        <div className={styles.messageActions}>
          <button type="button" onClick={copy} title="复制">
            {copied ? <Check size={14} /> : <Copy size={14} />}
          </button>
          {canRegenerate && (
            <button type="button" onClick={onRegenerate} title="重新生成">
              <RotateCcw size={14} />
            </button>
          )}
        </div>
      )}
    </div>
  )
}