import type { SessionSummaryView } from '@openharness/protocol'
import clsx from 'clsx'
import { Ellipsis, PanelLeftClose, Pencil, Pin, PinOff, Search, Settings2, Sparkles, SquarePen, Trash2 } from 'lucide-react'
import { AlertDialog, DropdownMenu } from 'radix-ui'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useSettings } from '../settings.ts'
import { useStore } from '../store.ts'
import styles from '../App.module.css'
import { openSettings } from './SettingsDialog.tsx'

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
  const newSession = useStore((s) => s.newSession)
  const toggleSidebar = useSettings((s) => s.toggleSidebar)
  const [query, setQuery] = useState('')
  const hits = useStore((s) => s.searchHits)
  const searchSessions = useStore((s) => s.searchSessions)
  useEffect(() => {
    const timer = setTimeout(() => void searchSessions(query), 250)
    return () => clearTimeout(timer)
  }, [query, searchSessions])

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase()
    const filtered = q ? sessions.filter((s) => s.title.toLowerCase().includes(q)) : sessions
    const map = new Map<string, SessionSummaryView[]>()
    const pinned = filtered.filter((s) => s.pinned)
    if (pinned.length) map.set('置顶', pinned)
    for (const s of filtered) {
      if (s.pinned) continue
      const key = groupOf(s.updatedAt)
      map.set(key, [...(map.get(key) ?? []), s])
    }
    return [...map.entries()]
  }, [sessions, query])

  return (
    <aside className={clsx(styles.sidebar, 'glass')}>
      <div className={styles.brand}>
        <span className={styles.logo}>
          <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
            <path d="M6 5h3v14H6zM15 5h3v14h-3zM9 10.5h6v3H9z" fill="currentColor" />
          </svg>
        </span>
        <span className={styles.brandName}>OpenHarness</span>
        <button type="button" className={styles.iconButton} onClick={toggleSidebar} title="收起侧栏">
          <PanelLeftClose size={16} />
        </button>
      </div>
      <button
        type="button"
        className={styles.newButton}
        onClick={() => {
          newSession()
          onNavigate?.()
        }}
      >
        <SquarePen size={15} /> 新对话
      </button>
      <label className={styles.search}>
        <Search size={14} />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索" />
      </label>
      <div className={styles.sessionList}>
        {groups.length === 0 && hits.length === 0 && <div className={styles.empty}>{query ? '没有匹配的对话' : '还没有对话'}</div>}
        {query.trim().length >= 2 && hits.length > 0 && (
          <section>
            <div className={styles.groupLabel}>内容匹配</div>
            {hits.map((hit) => (
              <button
                type="button"
                key={hit.sessionId}
                className={clsx(styles.hitItem, hit.sessionId === currentId && styles.sessionActive)}
                onClick={() => {
                  void select(hit.sessionId)
                  onNavigate?.()
                }}
              >
                <span className={styles.hitTitle}>{hit.title || '新对话'}</span>
                <span className={styles.hitSnippet}>{hit.snippet.replace(/[[\]]/g, '')}</span>
              </button>
            ))}
          </section>
        )}
        {groups.map(([label, items]) => (
          <section key={label}>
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
          </section>
        ))}
      </div>
      <div className={styles.sidebarFooter}>
        <button type="button" className={styles.footerButton} onClick={() => openSettings()}>
          <Settings2 size={15} /> 设置
        </button>
      </div>
    </aside>
  )
}

/**
 * Long titles scroll horizontally while the row is hovered. Driven by the Web Animations API,
 * so it also runs when the OS "animation effects" setting disables CSS animations.
 */
function MarqueeTitle({ text, active }: { text: string; active: boolean }) {
  const box = useRef<HTMLSpanElement>(null)
  const inner = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const el = inner.current
    const shift = (el?.scrollWidth ?? 0) - (box.current?.clientWidth ?? 0)
    if (!active || !el || shift <= 0) return
    const animation = el.animate([{ transform: 'translateX(0)' }, { transform: `translateX(-${shift + 10}px)` }], {
      duration: Math.max(2500, shift * 28),
      delay: 350,
      endDelay: 600,
      iterations: Infinity,
      direction: 'alternate',
      easing: 'ease-in-out',
    })
    return () => animation.cancel()
  }, [active, text])
  return (
    <span ref={box} className={clsx(styles.sessionTitle, active && styles.sessionTitleActive)}>
      <span ref={inner} className={styles.titleInner}>
        {text}
      </span>
    </span>
  )
}

function SessionItem({ session, active, onSelect }: { session: SessionSummaryView; active: boolean; onSelect: () => void }) {
  const rename = useStore((s) => s.rename)
  const remove = useStore((s) => s.remove)
  const pin = useStore((s) => s.pin)
  const [editing, setEditing] = useState(false)
  const [title, setTitle] = useState(session.title)
  const [menuOpen, setMenuOpen] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [hover, setHover] = useState(false)
  const label = session.title || '新对话'

  if (editing) {
    const save = () => {
      setEditing(false)
      if (title.trim() && title.trim() !== session.title) void rename(session.id, title.trim())
    }
    return (
      <div className={clsx(styles.sessionItem, styles.sessionActive)}>
        <input
          className={styles.renameInput}
          autoFocus
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={save}
          onKeyDown={(e) => {
            if (e.key === 'Enter') save()
            if (e.key === 'Escape') setEditing(false)
          }}
        />
      </div>
    )
  }

  return (
    <div
      className={clsx(styles.sessionItem, active && styles.sessionActive, menuOpen && styles.sessionMenuOpen)}
      role="button"
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={(e) => e.key === 'Enter' && onSelect()}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      {session.running ? <span className={styles.runningDot} title="执行中" /> : session.profile === 'assistant' ? <Sparkles size={12} className={styles.profileMark} /> : null}
      <MarqueeTitle text={label} active={hover} />
      <DropdownMenu.Root open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenu.Trigger asChild>
          <button type="button" className={styles.moreButton} onClick={(e) => e.stopPropagation()} aria-label="更多操作">
            <Ellipsis size={15} />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="floating" align="start" sideOffset={4} onClick={(e) => e.stopPropagation()}>
            <DropdownMenu.Item className="menuItem" onSelect={() => void pin(session.id, !session.pinned)}>
              {session.pinned ? <PinOff size={15} /> : <Pin size={15} />}
              {session.pinned ? '取消置顶' : '置顶'}
            </DropdownMenu.Item>
            <DropdownMenu.Item
              className="menuItem"
              onSelect={() => {
                setTitle(session.title)
                setEditing(true)
              }}
            >
              <Pencil size={15} /> 重命名
            </DropdownMenu.Item>
            <DropdownMenu.Separator className="menuSeparator" />
            <DropdownMenu.Item className="menuItem danger" disabled={session.running} onSelect={() => setConfirming(true)}>
              <Trash2 size={15} /> 删除
              {session.running && <span className="menuHint">执行中</span>}
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <AlertDialog.Root open={confirming} onOpenChange={setConfirming}>
        <AlertDialog.Portal>
          <AlertDialog.Overlay className={styles.overlay} />
          <AlertDialog.Content className={clsx(styles.dialog, 'floating')} onClick={(e) => e.stopPropagation()}>
            <AlertDialog.Title className={styles.dialogTitle}>删除对话？</AlertDialog.Title>
            <AlertDialog.Description className={styles.dialogText}>「{label}」的记录会从本机删除，无法恢复。</AlertDialog.Description>
            <div className={styles.dialogActions}>
              <AlertDialog.Cancel asChild>
                <button type="button" className={styles.secondaryButton}>
                  取消
                </button>
              </AlertDialog.Cancel>
              <AlertDialog.Action asChild>
                <button type="button" className={styles.dangerButton} onClick={() => void remove(session.id)}>
                  删除
                </button>
              </AlertDialog.Action>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </div>
  )
}
