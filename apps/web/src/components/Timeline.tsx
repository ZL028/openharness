import { cacheHitRate, type TimelineItem } from '@openharness/protocol'
import clsx from 'clsx'
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Markdown } from './Markdown.tsx'
import styles from './Timeline.module.css'
import { ToolCard } from './ToolCard.tsx'

const REASONS: Record<string, string> = {
  completed: '完成',
  cancelled: '已取消',
  max_steps: '达到最大步数',
  max_tokens: '输出达到长度上限',
  error: '出错',
}

export function Timeline({ items, children }: { items: TimelineItem[]; children?: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [stick, setStick] = useState(true)

  // Follow new output while the user is at the bottom; stop following when they scroll up.
  useLayoutEffect(() => {
    if (stick && ref.current) ref.current.scrollTop = ref.current.scrollHeight
  })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const onScroll = () => setStick(el.scrollHeight - el.scrollTop - el.clientHeight < 80)
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [])

  return (
    <div ref={ref} className={styles.scroller}>
      <div className={styles.column}>
        {items.map((item) => (
          <Item key={item.id} item={item} />
        ))}
        {children}
      </div>
    </div>
  )
}

const Item = memo(function Item({ item }: { item: TimelineItem }) {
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
      return <Assistant item={item} />
    case 'tool':
      return <ToolCard item={item} />
    case 'notice':
      return <div className={clsx(styles.notice, styles[`notice_${item.tone}`])}>{item.text}</div>
    case 'turn_end':
      return (
        <div className={clsx(styles.turnEnd, item.reason !== 'completed' && styles.turnEndWarn)}>
          {item.reason !== 'completed' && <span>{REASONS[item.reason] ?? item.reason}{item.error ? `：${item.error}` : ''} · </span>}
          输入 {item.usage.inputTokens + item.usage.cacheReadTokens} tokens（缓存命中 {Math.round(cacheHitRate(item.usage) * 100)}%）· 输出 {item.usage.outputTokens}
        </div>
      )
  }
})

function Assistant({ item }: { item: Extract<TimelineItem, { kind: 'assistant' }> }) {
  const [showThinking, setShowThinking] = useState(false)
  const thinkingOnly = item.streaming && !item.text
  return (
    <div className={styles.assistant}>
      {item.thinking && (
        <div className={styles.thinking}>
          <button type="button" className={styles.thinkingToggle} onClick={() => setShowThinking(!showThinking)}>
            {thinkingOnly ? <span className={styles.pulse}>思考中…</span> : '思考过程'}
            <span className={clsx(styles.chevron, (showThinking || thinkingOnly) && styles.chevronOpen)}>›</span>
          </button>
          {(showThinking || thinkingOnly) && <div className={styles.thinkingBody}>{item.thinking}</div>}
        </div>
      )}
      {item.text && <Markdown source={item.text} streaming={item.streaming} />}
    </div>
  )
}
