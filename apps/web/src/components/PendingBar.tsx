import type { InteractionRequest } from '@openharness/protocol'
import { BellRing } from 'lucide-react'
import { useEffect } from 'react'
import { useSettings } from '../settings.ts'
import { useStore } from '../store.ts'
import styles from './InteractionCard.module.css'

const KIND_TEXT = { approval: '需要你确认一个操作', plan: '计划等待你批准', questions: '模型在等你回答问题' } as const

/**
 * Sticky bar above the composer while a request waits, so it cannot be missed
 * when scrolled up. Approvals answer with Y / A / N when focus is not in a text field.
 */
export function PendingBar({ requests }: { requests: InteractionRequest[] }) {
  const respond = useStore((s) => s.respond)
  const first = requests[0]

  useEffect(() => {
    if (first?.kind !== 'approval') return
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return
      if (event.ctrlKey || event.metaKey || event.altKey) return
      const key = event.key.toLowerCase()
      if (key === 'y') void respond(first.requestId, { kind: 'approval', decision: 'allow_once' })
      else if (key === 'a' && first.rememberable) void respond(first.requestId, { kind: 'approval', decision: 'allow_always' })
      else if (key === 'n') void respond(first.requestId, { kind: 'approval', decision: 'reject' })
      else return
      event.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [first, respond])

  if (!first) return null
  return (
    <button
      type="button"
      className={styles.pendingBar}
      data-kind={first.kind}
      onClick={() => document.getElementById(`req-${first.requestId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })}
    >
      <BellRing size={15} />
      <span>{KIND_TEXT[first.kind]}{requests.length > 1 ? `（共 ${requests.length} 项）` : ''}</span>
      {first.kind === 'approval' && <span className={styles.keys}>Y 允许 · {first.rememberable ? 'A 始终允许 · ' : ''}N 拒绝</span>}
      <span className={styles.jump}>查看</span>
    </button>
  )
}

/** Title flash and an optional system notification while requests wait and the window is in the background. */
export function useAttention(requests: InteractionRequest[]): void {
  const notifications = useSettings((s) => s.notifications)
  const count = requests.length
  const latest = requests.at(-1)
  useEffect(() => {
    if (!latest || !document.hidden) return
    if (notifications && 'Notification' in window && Notification.permission === 'granted') {
      const notification = new Notification('OpenHarness', { body: KIND_TEXT[latest.kind], tag: latest.requestId })
      notification.addEventListener('click', () => window.focus())
    }
  }, [latest, notifications])
  useEffect(() => {
    if (count === 0) return
    const original = document.title
    let on = false
    const timer = setInterval(() => {
      if (!document.hidden) {
        document.title = original
        return
      }
      on = !on
      document.title = on ? `【待确认】${original}` : original
    }, 1000)
    return () => {
      clearInterval(timer)
      document.title = original
    }
  }, [count])
}
