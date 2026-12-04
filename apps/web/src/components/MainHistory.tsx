import { applyEvent, emptyTimeline, type SessionSummaryView, type TimelineItem } from '@openharness/protocol'
import { History } from 'lucide-react'
import { useEffect, useState } from 'react'
import { callRpc } from '../store.ts'
import styles from '../App.module.css'
import { StaticTimeline } from './Timeline.tsx'

interface Loaded {
  id: string
  createdAt: string
  updatedAt: string
  items: TimelineItem[]
}

const day = (iso: string) => new Date(iso).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' })
const range = (a: string, b: string) => (day(a) === day(b) ? day(a) : `${day(a)} – ${day(b)}`)

/**
 * Earlier segments of the assistant's main conversation, rendered read-only above the current one so
 * the conversation reads as one continuous thread. Loaded one segment at a time, newest first.
 */
export function MainHistory({ currentId }: { currentId: string }) {
  const [chain, setChain] = useState<SessionSummaryView[]>([])
  const [loaded, setLoaded] = useState<Loaded[]>([])
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setLoaded([])
    void callRpc('assistant/segments', {})
      .then((segments) => {
        // Walk back from the current segment through `previous` links.
        const byId = new Map(segments.map((s) => [s.id, s]))
        const older: SessionSummaryView[] = []
        let cursor = byId.get(currentId)?.previous
        while (cursor && byId.has(cursor)) {
          older.push(byId.get(cursor)!)
          cursor = byId.get(cursor)!.previous
        }
        setChain(older)
      })
      .catch(() => setChain([]))
  }, [currentId])

  const next = chain[loaded.length]
  const loadMore = async () => {
    if (!next) return
    setBusy(true)
    try {
      const history = await callRpc('session/history', { sessionId: next.id })
      const timeline = emptyTimeline()
      for (const event of history.snapshot) applyEvent(timeline, event)
      setLoaded((list) => [...list, { id: next.id, createdAt: history.createdAt, updatedAt: history.updatedAt, items: timeline.items }])
    } finally {
      setBusy(false)
    }
  }

  if (!chain.length) return null
  return (
    <div className={styles.mainHistory}>
      {next && (
        <button type="button" className={styles.mainHistoryMore} disabled={busy} onClick={() => void loadMore()}>
          <History size={13} /> {busy ? '加载中…' : `查看更早的对话 · ${range(next.createdAt, next.updatedAt)}`}
        </button>
      )}
      {loaded.toReversed().map((segment) => (
        <section key={segment.id}>
          <div className={styles.dayDivider}>
            <span>{range(segment.createdAt, segment.updatedAt)}</span>
          </div>
          <StaticTimeline items={segment.items} />
        </section>
      ))}
      {loaded.length > 0 && (
        <div className={styles.dayDivider}>
          <span>继续</span>
        </div>
      )}
    </div>
  )
}
