import type { PermissionModeName, SessionSummaryView } from '@openharness/protocol'
import clsx from 'clsx'
import { Check, MessageSquarePlus, PanelLeftClose, Pencil, Search, Trash2, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useSettings } from '../settings.ts'
import { useStore } from '../store.ts'
import styles from '../App.module.css'

function relativeTime(iso: string): string {
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60_000)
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

function groupOf(iso: string): string {
  const day = new Date(iso)
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const diff = (today.getTime() - new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime()) / 86_400_000
  if (diff <= 0) return '今天'
  if (diff <= 1) return '昨天'
  if (diff <= 7) return '最近 7 天'
  return '更早'
}

export function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const sessions = useStore((s) => s.sessions)
  const currentId = useStore((s) => s.currentId)
  const select = useStore((s) => s.select)
  const toggleSidebar = useSettings((s) => s.toggleSidebar)
  const [query, setQuery] = useState('')
  const [creating, setCreating] = useState(false)

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase()
    const filtered = q ? sessions.filter((s) => s.title.toLowerCase().includes(q) || s.cwd.toLowerCase().includes(q)) : sessions
    const map = new Map<string, SessionSummaryView[]>()
    for (const s of filtered) {
      const key = groupOf(s.updatedAt)
      map.set(key, [...(map.get(key) ?? []), s])
    }
    return [...map.entries()]
  }, [sessions, query])

  return (
    <aside className={styles.sidebar}>
      <div className={styles.brand}>
        <span className={styles.logo}>OH</span> OpenHarness
        <button type="button" className={styles.iconButton} onClick={toggleSidebar} title="收起侧栏">
          <PanelLeftClose size={16} />
        </button>
      </div>
      <button type="button" className={styles.newButton} onClick={() => setCreating(true)}>
        <MessageSquarePlus size={15} /> 新会话
      </button>
      <label className={styles.search}>
        <Search size={14} />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索会话" />
      </label>
      <div className={styles.sessionList}>
        {groups.length === 0 && <div className={styles.empty}>{query ? '没有匹配的会话' : '还没有会话'}</div>}
        {groups.map(([label, items]) => (
          <div key={label}>
            <div className={styles.groupLabel}>{label}</div>
            {items.map((s) => (
              <SessionItem
                key={s.id}
                session={s}
                active={s.id === currentId}
                onSelect={() => {
                  void select(s.id)
                  onNavigate?.()
                }}
              />
            ))}
          </div>
        ))}
      </div>
      {creating && <NewSessionDialog onClose={() => setCreating(false)} />}
    </aside>
  )
}

function SessionItem({ session, active, onSelect }: { session: SessionSummaryView; active: boolean; onSelect: () => void }) {
  const rename = useStore((s) => s.rename)
  const remove = useStore((s) => s.remove)
  const [editing, setEditing] = useState(false)
  const [title, setTitle] = useState(session.title)

  if (editing) {
    const save = () => {
      setEditing(false)
      if (title.trim() && title.trim() !== session.title) void rename(session.id, title.trim())
    }
    return (
      <div className={clsx(styles.sessionItem, styles.sessionActive)}>
        <div className={styles.renameRow}>
          <input
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') save()
              if (e.key === 'Escape') setEditing(false)
            }}
          />
          <button type="button" className={styles.iconButton} onClick={save} title="保存">
            <Check size={14} />
          </button>
          <button type="button" className={styles.iconButton} onClick={() => setEditing(false)} title="取消">
            <X size={14} />
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className={clsx(styles.sessionItem, active && styles.sessionActive)} role="button" tabIndex={0} onClick={onSelect} onKeyDown={(e) => e.key === 'Enter' && onSelect()}>
      <span className={styles.sessionTitle}>
        {session.running && <span className={styles.runningDot} />}
        {session.title || '新会话'}
      </span>
      <span className={styles.sessionMeta}>
        {shortPath(session.cwd)} · {relativeTime(session.updatedAt)}
      </span>
      <span className={styles.sessionActions}>
        <button
          type="button"
          className={styles.iconButton}
          title="重命名"
          onClick={(e) => {
            e.stopPropagation()
            setTitle(session.title)
            setEditing(true)
          }}
        >
          <Pencil size={13} />
        </button>
        <button
          type="button"
          className={styles.iconButton}
          title={session.running ? '执行中的会话不能删除' : '删除'}
          disabled={session.running}
          onClick={(e) => {
            e.stopPropagation()
            if (confirm(`删除会话「${session.title || '新会话'}」？会话记录会从本机删除，无法恢复。`)) void remove(session.id)
          }}
        >
          <Trash2 size={13} />
        </button>
      </span>
    </div>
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
      <form className={styles.dialog} role="dialog" aria-label="新会话" onSubmit={(e) => void submit(e)} onKeyDown={(e) => e.key === 'Escape' && onClose()}>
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
