import type { SessionSummaryView } from '@openharness/protocol'
import clsx from 'clsx'
import {
  AlarmClock,
  ChevronRight,
  Code2,
  Ellipsis,
  EyeOff,
  Folder,
  FolderPlus,
  History,
  PanelLeftClose,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Settings2,
  Sparkles,
  SquarePen,
  Trash2,
  UserRound,
  X,
} from 'lucide-react'
import { AlertDialog, Dialog, DropdownMenu } from 'radix-ui'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useSettings, type AppMode } from '../settings.ts'
import { useCurrentSession, useStore } from '../store.ts'
import styles from '../App.module.css'
import { openSettings } from './SettingsDialog.tsx'
import { folderName, WorkspacePicker } from './WorkspacePicker.tsx'

const MODES: Array<{ value: AppMode; label: string; icon: typeof Sparkles }> = [
  { value: 'assistant', label: '助手', icon: Sparkles },
  { value: 'engineering', label: '工程', icon: Code2 },
]

export function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const mode = useSettings((s) => s.mode)
  const setMode = useSettings((s) => s.setMode)
  const toggleSidebar = useSettings((s) => s.toggleSidebar)
  const current = useCurrentSession()
  const { openMain, newInProject } = useStore.getState()

  // Switching modes shows that mode's own place: the main conversation, or a new chat in the current project.
  const switchMode = (next: AppMode) => {
    if (next === mode) return
    setMode(next)
    if (next === 'assistant') void openMain()
    else newInProject(current?.profile === 'engineering' ? current.cwd : undefined)
    onNavigate?.()
  }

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
      <div className={styles.modeSwitch} role="radiogroup" aria-label="模式">
        {MODES.map(({ value, label, icon: Icon }) => (
          <button type="button" key={value} role="radio" aria-checked={mode === value} className={clsx(styles.modeOption, mode === value && styles.modeOptionOn)} onClick={() => switchMode(value)}>
            <Icon size={13} /> {label}
          </button>
        ))}
      </div>
      {mode === 'assistant' ? <AssistantNav {...(onNavigate ? { onNavigate } : {})} /> : <ProjectNav {...(onNavigate ? { onNavigate } : {})} />}
      <div className={styles.sidebarFooter}>
        <button type="button" className={styles.footerButton} onClick={() => openSettings()}>
          <Settings2 size={15} /> 设置
        </button>
      </div>
    </aside>
  )
}

function NavItem({ icon: Icon, label, hint, active, onClick }: { icon: typeof Sparkles; label: string; hint?: string; active?: boolean; onClick: () => void }) {
  return (
    <button type="button" className={clsx(styles.navItem, active && styles.navItemActive)} onClick={onClick}>
      <Icon size={15} />
      <span className={styles.navLabel}>{label}</span>
      {hint && <span className={styles.navHint}>{hint}</span>}
    </button>
  )
}

/** Assistant mode: one continuous conversation, no list; older and temporary chats live under 历史. */
function AssistantNav({ onNavigate }: { onNavigate?: () => void }) {
  const current = useCurrentSession()
  const currentId = useStore((s) => s.currentId)
  const nextIncognito = useStore((s) => s.nextSession.incognito)
  const running = useStore((s) => s.sessions.some((x) => x.thread === 'main' && x.running))
  const { openMain, startTemporary } = useStore.getState()
  const [historyOpen, setHistoryOpen] = useState(false)
  const go = (fn: () => void) => {
    fn()
    onNavigate?.()
  }
  return (
    <div className={styles.navList}>
      <NavItem icon={Sparkles} label="对话" hint={running ? '执行中' : undefined} active={current?.thread === 'main'} onClick={() => go(() => void openMain())} />
      <NavItem icon={EyeOff} label="临时对话" active={(!currentId && nextIncognito) || (!!current?.incognito && current.thread !== 'main')} onClick={() => go(startTemporary)} />
      <div className={styles.navGap} />
      <NavItem icon={AlarmClock} label="目标与提醒" onClick={() => openSettings('reminders')} />
      <NavItem icon={UserRound} label="关于我" onClick={() => openSettings('memory')} />
      <NavItem icon={History} label="历史" onClick={() => setHistoryOpen(true)} />
      <HistoryDialog open={historyOpen} onOpenChange={setHistoryOpen} {...(onNavigate ? { onNavigate } : {})} />
    </div>
  )
}

/** Earlier assistant chats (before the main conversation existed) and temporary chats, searchable. */
function HistoryDialog({ open, onOpenChange, onNavigate }: { open: boolean; onOpenChange: (open: boolean) => void; onNavigate?: () => void }) {
  const sessions = useStore((s) => s.sessions)
  const currentId = useStore((s) => s.currentId)
  const select = useStore((s) => s.select)
  const hits = useStore((s) => s.searchHits)
  const searchSessions = useStore((s) => s.searchSessions)
  const [query, setQuery] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => void searchSessions(query), 250)
    return () => clearTimeout(timer)
  }, [query, searchSessions])
  const chats = useMemo(() => {
    const q = query.trim().toLowerCase()
    return sessions.filter((s) => s.profile === 'assistant' && s.thread !== 'main' && (!q || s.title.toLowerCase().includes(q)))
  }, [sessions, query])
  const assistantIds = new Set(sessions.filter((s) => s.profile === 'assistant').map((s) => s.id))
  const open_ = (id: string) => {
    void select(id)
    onOpenChange(false)
    onNavigate?.()
  }
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className={styles.overlay} />
        <Dialog.Content className={clsx(styles.dialog, styles.historyDialog, 'floating')} aria-describedby={undefined}>
          <div className={styles.historyHead}>
            <Dialog.Title className={styles.dialogTitle}>历史</Dialog.Title>
            <Dialog.Close asChild>
              <button type="button" className={styles.iconButton} aria-label="关闭">
                <X size={15} />
              </button>
            </Dialog.Close>
          </div>
          <label className={styles.search}>
            <Search size={14} />
            <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索助手的对话内容" />
          </label>
          <div className={styles.historyList}>
            {query.trim().length >= 2 &&
              hits
                .filter((h) => assistantIds.has(h.sessionId))
                .map((hit) => (
                  <button type="button" key={`hit-${hit.sessionId}`} className={clsx(styles.hitItem, hit.sessionId === currentId && styles.sessionActive)} onClick={() => open_(hit.sessionId)}>
                    <span className={styles.hitTitle}>{hit.title || '助手对话'}</span>
                    <span className={styles.hitSnippet}>{hit.snippet.replace(/[[\]]/g, '')}</span>
                  </button>
                ))}
            {chats.map((s) => (
              <SessionItem key={s.id} session={s} active={s.id === currentId} onSelect={() => open_(s.id)} />
            ))}
            {chats.length === 0 && <div className={styles.empty}>{query ? '没有匹配的对话' : '没有其他对话。和助手的日常对话都在「助手」里。'}</div>}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

interface Project {
  path: string
  sessions: SessionSummaryView[]
  latest: string
}

/** Engineering mode: conversations grouped by project folder. */
function ProjectNav({ onNavigate }: { onNavigate?: () => void }) {
  const sessions = useStore((s) => s.sessions)
  const added = useStore((s) => s.settings?.projects)
  const currentId = useStore((s) => s.currentId)
  const current = useCurrentSession()
  const nextCwd = useStore((s) => s.nextSession.cwd)
  const defaultCwd = useStore((s) => s.info?.defaultCwd ?? '')
  const { select, newInProject, updateSettings } = useStore.getState()
  const hits = useStore((s) => s.searchHits)
  const searchSessions = useStore((s) => s.searchSessions)
  const [query, setQuery] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => void searchSessions(query), 250)
    return () => clearTimeout(timer)
  }, [query, searchSessions])

  const projects = useMemo(() => {
    const map = new Map<string, Project>()
    const key = (p: string) => p.replace(/[\\/]+$/, '').toLowerCase()
    for (const s of sessions) {
      if (s.profile !== 'engineering' || s.thread) continue
      const entry = map.get(key(s.cwd)) ?? { path: s.cwd, sessions: [], latest: '' }
      entry.sessions.push(s)
      if (s.updatedAt > entry.latest) entry.latest = s.updatedAt
      map.set(key(s.cwd), entry)
    }
    for (const path of added ?? []) if (!map.has(key(path))) map.set(key(path), { path, sessions: [], latest: '' })
    return [...map.values()].toSorted((a, b) => b.latest.localeCompare(a.latest))
  }, [sessions, added])

  const activeProject = (current?.profile === 'engineering' ? current.cwd : currentId ? undefined : nextCwd)?.toLowerCase()
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const isOpen = (p: Project) => expanded.has(p.path.toLowerCase()) || p.path.toLowerCase() === activeProject || (expanded.size === 0 && p === projects[0])
  const toggle = (p: Project) =>
    setExpanded((set) => {
      const next = new Set(set.size === 0 && projects[0] ? [projects[0].path.toLowerCase()] : set)
      const k = p.path.toLowerCase()
      if (isOpen(p)) next.delete(k)
      else next.add(k)
      return next
    })
  const q = query.trim().toLowerCase()
  const engineeringIds = new Set(sessions.filter((s) => s.profile === 'engineering').map((s) => s.id))

  const addProject = (path: string) => {
    void updateSettings({ projects: [...new Set([...(added ?? []), path])] })
    setExpanded((set) => new Set([...set, path.toLowerCase()]))
    newInProject(path)
    onNavigate?.()
  }

  return (
    <>
      <button
        type="button"
        className={styles.newButton}
        onClick={() => {
          newInProject(current?.profile === 'engineering' ? current.cwd : undefined)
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
        {q.length >= 2 && hits.some((h) => engineeringIds.has(h.sessionId)) && (
          <section>
            <div className={styles.groupLabel}>内容匹配</div>
            {hits
              .filter((h) => engineeringIds.has(h.sessionId))
              .map((hit) => (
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
        <div className={styles.projectsHead}>
          <span className={styles.groupLabel}>项目</span>
          <WorkspacePicker value={defaultCwd} locked={false} onChoose={addProject} side="right">
            <button type="button" className={styles.iconButton} title="添加项目（选择一个文件夹）">
              <FolderPlus size={14} />
            </button>
          </WorkspacePicker>
        </div>
        {projects.length === 0 && <div className={styles.empty}>还没有项目。点右上角添加一个文件夹。</div>}
        {projects.map((p) => {
          const items = (q ? p.sessions.filter((s) => s.title.toLowerCase().includes(q)) : p.sessions).toSorted((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt))
          if (q && items.length === 0) return null
          const openNow = q ? true : isOpen(p)
          return (
            <section key={p.path} className={styles.project}>
              <div className={clsx(styles.projectRow, p.path.toLowerCase() === activeProject && styles.projectRowActive)} role="button" tabIndex={0} onClick={() => toggle(p)} onKeyDown={(e) => e.key === 'Enter' && toggle(p)} title={p.path}>
                <ChevronRight size={13} className={clsx(styles.projectChevron, openNow && styles.projectChevronOpen)} />
                <Folder size={14} />
                <span className={styles.projectName}>{folderName(p.path)}</span>
                {p.sessions.some((s) => s.running) && <span className={styles.runningDot} title="执行中" />}
                <button
                  type="button"
                  className={styles.projectAction}
                  title="在这个项目里新建对话"
                  onClick={(e) => {
                    e.stopPropagation()
                    newInProject(p.path)
                    onNavigate?.()
                  }}
                >
                  <Plus size={14} />
                </button>
                {p.sessions.length === 0 && (
                  <button
                    type="button"
                    className={styles.projectAction}
                    title="从列表移除（不删除文件夹）"
                    onClick={(e) => {
                      e.stopPropagation()
                      void updateSettings({ projects: (added ?? []).filter((x) => x !== p.path) })
                    }}
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
              {openNow && (
                <div className={styles.projectSessions}>
                  {items.length === 0 && <div className={styles.projectEmpty}>还没有对话</div>}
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
              )}
            </section>
          )
        })}
      </div>
    </>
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
