import { Bell, Brain, X } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect } from 'react'
import { useStore } from '../store.ts'
import styles from '../App.module.css'
import { openSettings } from './SettingsDialog.tsx'

/** "Remembered: …" after automatic extraction, with undo per memory. Fades after a while. */
export function MemoryToast() {
  const notice = useStore((s) => s.savedNotice)
  const { deleteMemory, dismissSaved } = useStore.getState()
  const count = notice?.memories.length ?? 0

  useEffect(() => {
    if (!notice) return
    if (count === 0) return dismissSaved()
    const timer = setTimeout(dismissSaved, 9000)
    return () => clearTimeout(timer)
  }, [notice, count, dismissSaved])

  return (
    <AnimatePresence>
      {notice && count > 0 && (
        <motion.div
          className={styles.memoryToast}
          initial={{ opacity: 0, y: 12, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 8 }}
          transition={{ type: 'spring', stiffness: 420, damping: 34 }}
          role="status"
        >
          <div className={styles.memoryToastHead}>
            <Brain size={14} /> 已记住
            <button type="button" className={styles.iconButton} onClick={dismissSaved} aria-label="关闭">
              <X size={14} />
            </button>
          </div>
          {notice.memories.map((m) => (
            <div key={m.id} className={styles.memoryToastRow}>
              <span>{m.content}</span>
              <button type="button" className={styles.linkAccent} onClick={() => void deleteMemory(m.id, true)}>
                撤销
              </button>
            </div>
          ))}
          <button
            type="button"
            className={styles.linkMuted}
            onClick={() => {
              dismissSaved()
              openSettings('memory')
            }}
          >
            管理记忆
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

/** Notifications (notify_user, reminders, scheduled tasks): a small stack at the top right. */
export function NoticeStack() {
  const notices = useStore((s) => s.notices)
  const { dismissNotice, select } = useStore.getState()
  useEffect(() => {
    if (!notices.length) return
    const oldest = notices[0]!
    const timer = setTimeout(() => dismissNotice(oldest.id), 12_000)
    return () => clearTimeout(timer)
  }, [notices, dismissNotice])
  return (
    <div className={styles.noticeStack} role="status">
      <AnimatePresence initial={false}>
        {notices.map((n) => (
          <motion.div
            key={n.id}
            layout
            className={styles.notice}
            initial={{ opacity: 0, y: -10, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, x: 24 }}
            transition={{ type: 'spring', stiffness: 420, damping: 34 }}
          >
            <Bell size={14} className={styles.noticeIcon} />
            <button
              type="button"
              className={styles.noticeBody}
              onClick={() => {
                dismissNotice(n.id)
                if (n.sessionId) void select(n.sessionId)
              }}
            >
              <strong>{n.title}</strong>
              <span>{n.body}</span>
            </button>
            <button type="button" className={styles.iconButton} onClick={() => dismissNotice(n.id)} aria-label="关闭">
              <X size={13} />
            </button>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  )
}
