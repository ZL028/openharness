import clsx from 'clsx'
import { Code2, Menu, PanelLeftOpen, PanelRightClose, PanelRightOpen, Sparkles } from 'lucide-react'
import { LayoutGroup, motion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import styles from './App.module.css'
import { Composer } from './components/Composer.tsx'
import { ActionSheet } from './components/InteractionCard.tsx'
import { MemoryToast, NoticeStack } from './components/MemoryToast.tsx'
import { SettingsDialog } from './components/SettingsDialog.tsx'
import { useAttention } from './components/PendingBar.tsx'
import { SidePanel, type PanelTab } from './components/SidePanel.tsx'
import { Sidebar } from './components/Sidebar.tsx'
import { Timeline } from './components/Timeline.tsx'
import { OUTDATED_HINT } from './rpc.ts'
import { useSettings } from './settings.ts'
import { useCurrentSession, useStore } from './store.ts'

const CONNECTION_TEXT = {
  connecting: '正在连接…',
  reconnecting: '连接已断开，正在重连…',
  unauthorized: '访问令牌无效。请使用 openharness web 启动时打印的完整链接打开本页面。',
  open: '',
} as const

/** The composer moves between the centre of the home page and the bottom of a conversation. */
const COMPOSER_SPRING = { type: 'spring', stiffness: 420, damping: 38, mass: 0.9 } as const

if ((window as unknown as { openharnessDesktop?: { acrylic?: boolean } }).openharnessDesktop?.acrylic) document.documentElement.classList.add('acrylic')

export function App() {
  const start = useStore((s) => s.start)
  const connection = useStore((s) => s.connection)
  const error = useStore((s) => s.error)
  const dismissError = useStore((s) => s.dismissError)
  const pending = useStore((s) => s.pending)
  const outdated = useStore((s) => s.outdated)
  const session = useCurrentSession()
  const { sidebarOpen, panelOpen, toggleSidebar, togglePanel } = useSettings()
  const [drawer, setDrawer] = useState(false)
  const [tab, setTab] = useState<PanelTab>('todo')

  useEffect(() => start(), [start])
  useAttention(Object.values(pending))

  const openStats = () => {
    setTab('stats')
    if (!panelOpen) togglePanel()
  }

  return (
    <div className={styles.app}>
      {sidebarOpen && <Sidebar />}
      {drawer && (
        <div className={styles.drawer} onMouseDown={(e) => e.target === e.currentTarget && setDrawer(false)}>
          <Sidebar onNavigate={() => setDrawer(false)} />
        </div>
      )}
      <main className={styles.main}>
        <header className={styles.header}>
          <button type="button" className={clsx(styles.iconButton, styles.menuButton)} onClick={() => setDrawer(true)} title="对话列表">
            <Menu size={17} />
          </button>
          {!sidebarOpen && (
            <button type="button" className={clsx(styles.iconButton, styles.desktopOnly)} onClick={toggleSidebar} title="展开侧栏">
              <PanelLeftOpen size={17} />
            </button>
          )}
          <div className={styles.headerTitle}>{session ? session.title || '新对话' : ''}</div>
          {session?.timeline.running && <span className={styles.runningBadge}>执行中</span>}
          {session && (
            <button type="button" className={clsx(styles.iconButton, styles.desktopOnly)} onClick={togglePanel} title={panelOpen ? '收起面板' : '展开面板'}>
              {panelOpen ? <PanelRightClose size={17} /> : <PanelRightOpen size={17} />}
            </button>
          )}
        </header>
        {outdated && <div className={styles.banner}>{OUTDATED_HINT}</div>}
        {connection !== 'open' && <div className={connection === 'unauthorized' ? styles.bannerError : styles.banner}>{CONNECTION_TEXT[connection]}</div>}
        {error && (
          <div className={styles.bannerError}>
            {error}
            <button type="button" className={styles.bannerClose} onClick={dismissError}>
              ×
            </button>
          </div>
        )}
        <LayoutGroup>{session ? <SessionView onOpenStats={openStats} /> : <Home onOpenStats={openStats} />}</LayoutGroup>
      </main>
      {session && panelOpen && <SidePanel tab={tab} onTab={setTab} />}
      <SettingsDialog />
      <MemoryToast />
      <NoticeStack />
    </div>
  )
}

const PROFILES = [
  { value: 'assistant', label: '助手', icon: Sparkles, title: '今天有什么可以帮你？', hint: '查找比较、出行、办事、资料、提醒' },
  { value: 'engineering', label: '工程', icon: Code2, title: '我们今天做些什么？', hint: '编码、调试、项目与自动化' },
] as const

function Home({ onOpenStats }: { onOpenStats: () => void }) {
  const profile = useStore((s) => s.nextSession.profile)
  const setNextSession = useStore((s) => s.setNextSession)
  const current = PROFILES.find((p) => p.value === profile) ?? PROFILES[0]
  return (
    <div className={styles.home}>
      <div className={styles.profileSwitch} role="radiogroup" aria-label="模式">
        {PROFILES.map(({ value, label, icon: Icon }) => (
          <button type="button" key={value} role="radio" aria-checked={profile === value} className={clsx(styles.profileOption, profile === value && styles.profileOptionOn)} onClick={() => setNextSession({ profile: value })}>
            <Icon size={14} /> {label}
          </button>
        ))}
      </div>
      <motion.h1 key={current.value} className={styles.homeTitle} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35, ease: [0.2, 0.8, 0.2, 1] }}>
        {current.title}
      </motion.h1>
      <p className={styles.homeHint}>{current.hint}</p>
      <motion.div layoutId="composer" transition={COMPOSER_SPRING} className={styles.homeComposer}>
        <Composer home onOpenStats={onOpenStats} />
      </motion.div>
    </div>
  )
}

function SessionView({ onOpenStats }: { onOpenStats: () => void }) {
  const session = useCurrentSession()
  const pending = useStore((s) => s.pending)
  const respond = useStore((s) => s.respond)
  const regenerate = useStore((s) => s.regenerate)
  const bottom = useRef<HTMLDivElement>(null)
  const [composerHeight, setComposerHeight] = useState(120)
  useEffect(() => {
    const el = bottom.current
    if (!el) return
    const observer = new ResizeObserver(() => setComposerHeight(el.offsetHeight))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  if (!session) return null
  const requests = Object.values(pending).filter((r) => r.sessionId === session.id)
  return (
    <div className={styles.sessionView} style={{ '--composer-h': `${composerHeight}px` } as React.CSSProperties}>
      <Timeline items={session.timeline.items} running={session.timeline.running} onRegenerate={() => void regenerate()} />
      <div ref={bottom} className={styles.bottom}>
        <div>
          <ActionSheet requests={requests} onRespond={(id, response) => void respond(id, response)} />
        </div>
        <motion.div layoutId="composer" transition={COMPOSER_SPRING}>
          <Composer onOpenStats={onOpenStats} />
        </motion.div>
      </div>
    </div>
  )
}
