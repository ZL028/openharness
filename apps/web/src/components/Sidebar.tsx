import type { PermissionModeName } from '@openharness/protocol'
import clsx from 'clsx'
import { useState } from 'react'
import { useStore } from '../store.ts'
import styles from '../App.module.css'

function relativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime()
  const minutes = Math.round(diff / 60_000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} 小时前`
  return new Date(iso).toLocaleDateString('zh-CN')
}

function shortPath(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : path
}

export function Sidebar() {
  const sessions = useStore((s) => s.sessions)
  const currentId = useStore((s) => s.currentId)
  const select = useStore((s) => s.select)
  const [creating, setCreating] = useState(false)

  return (
    <aside className={styles.sidebar}>
      <div className={styles.brand}>
        <span className={styles.logo}>OH</span> OpenHarness
      </div>
      <button type="button" className={styles.newButton} onClick={() => setCreating(true)}>
        + 新会话
      </button>
      <div className={styles.sessionList}>
        {sessions.length === 0 && <div className={styles.empty}>还没有会话</div>}
        {sessions.map((s) => (
          <button type="button" key={s.id} className={clsx(styles.sessionItem, s.id === currentId && styles.sessionActive)} onClick={() => void select(s.id)}>
            <span className={styles.sessionTitle}>
              {s.running && <span className={styles.runningDot} />}
              {s.title || '新会话'}
            </span>
            <span className={styles.sessionMeta}>
              {shortPath(s.cwd)} · {relativeTime(s.updatedAt)}
            </span>
          </button>
        ))}
      </div>
      {creating && <NewSessionDialog onClose={() => setCreating(false)} />}
    </aside>
  )
}

function NewSessionDialog({ onClose }: { onClose: () => void }) {
  const info = useStore((s) => s.info)
  const create = useStore((s) => s.create)
  const [cwd, setCwd] = useState(info?.defaultCwd ?? '')
  const [mode, setMode] = useState<PermissionModeName>('workspace-write')
  const [plan, setPlan] = useState(false)
  const [busy, setBusy] = useState(false)

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    setBusy(true)
    try {
      await create({ cwd, mode, plan })
      onClose()
    } catch {
      setBusy(false)
    }
  }

  return (
    <div className={styles.overlay} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className={styles.dialog} onSubmit={(e) => void submit(e)}>
        <h2>新会话</h2>
        <label className={styles.field}>
          工作目录
          <input value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="D:\projects\demo" autoFocus />
        </label>
        <label className={styles.field}>
          权限模式
          <select value={mode} onChange={(e) => setMode(e.target.value as PermissionModeName)}>
            <option value="read-only">只读（read-only）</option>
            <option value="workspace-write">工作区可写（workspace-write）</option>
            <option value="full-access">完全放开（full-access）</option>
          </select>
        </label>
        <label className={styles.checkbox}>
          <input type="checkbox" checked={plan} onChange={(e) => setPlan(e.target.checked)} />
          以计划模式开始（先调研并提交计划，批准后再修改）
        </label>
        <div className={styles.dialogActions}>
          <button type="button" onClick={onClose}>
            取消
          </button>
          <button type="submit" className={styles.primaryButton} disabled={busy}>
            创建
          </button>
        </div>
      </form>
    </div>
  )
}
