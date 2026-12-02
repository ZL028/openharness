import type { InteractionRequest } from '@openharness/protocol'
import { useEffect } from 'react'
import { useSettings } from '../settings.ts'

const KIND_TEXT = { approval: '需要你确认一个操作', plan: '计划等待你批准', questions: '模型在等你回答问题', location: '助手想获取你的位置' } as const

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
