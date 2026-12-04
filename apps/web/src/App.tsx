import clsx from 'clsx'
import { Menu, PanelLeftOpen, PanelRightClose, PanelRightOpen } from 'lucide-react'
import { LayoutGroup, motion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import styles from './App.module.css'
import { Composer } from './components/Composer.tsx'
import { MainHistory } from './components/MainHistory.tsx'
import { folderName } from './components/WorkspacePicker.tsx'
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
  useModeSync()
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
          <div className={styles.headerTitle}>{session ? (session.thread === 'main' ? '助手' : session.profile === 'assistant' && session.incognito ? `临时对话 · ${session.title || '新对话'}` : session.title || '新对话') : ''}</div>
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

function Home({ onOpenStats }: { onOpenStats: () => void }) {
  const mode = useSettings((s) => s.mode)
  const incognito = useStore((s) => s.nextSession.incognito)
  const cwd = useStore((s) => s.nextSession.cwd ?? s.info?.defaultCwd ?? '')
  // Assistant mode only shows a home page for temporary chats; otherwise the main conversation opens.
  if (mode === 'assistant' && !incognito) return <div className={styles.home} />
  const [title, hint] =
    mode === 'assistant'
      ? ['临时对话', '不会读取也不会写入长期记忆，适合一次性的问题']
      : ['我们今天做些什么？', cwd ? `在「${folderName(cwd)}」中 · 编码、调试、项目与自动化` : '编码、调试、项目与自动化']
  return (
    <div className={styles.home}>
      <motion.h1 key={title} className={styles.homeTitle} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35, ease: [0.2, 0.8, 0.2, 1] }}>
        {title}
      </motion.h1>
      <p className={styles.homeHint}>{hint}</p>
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
      <Timeline items={session.timeline.items} running={session.timeline.running} onRegenerate={() => void regenerate()} header={session.thread === 'main' ? <MainHistory currentId={session.id} /> : undefined} />
      {session.thread === 'main' && session.timeline.items.length === 0 && !session.status.running && (
        <div className={styles.mainEmpty}>
          <h1 className={styles.homeTitle}>今天有什么可以帮你？</h1>
          <p className={styles.homeHint}>查找比较、出行、办事、资料、提醒。这里是一段持续的对话，我会记住你告诉我的事。</p>
        </div>
      )}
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

/**
 * Keeps what is on screen consistent with the sidebar mode: assistant mode shows the main
 * conversation (or a temporary chat); engineering mode never shows assistant chats.
 */
function useModeSync() {
  const mode = useSettings((s) => s.mode)
  const connection = useStore((s) => s.connection)
  const currentId = useStore((s) => s.currentId)
  const current = useCurrentSession()
  const incognito = useStore((s) => s.nextSession.incognito)
  const profile = useStore((s) => s.nextSession.profile)
  useEffect(() => {
    if (connection !== 'open') return
    const { openMain, newInProject, setNextSession } = useStore.getState()
    if (mode === 'assistant') {
      if (profile !== 'assistant') setNextSession({ profile: 'assistant' })
      if (!currentId && !incognito) void openMain()
    } else {
      if (profile !== 'engineering' || (!currentId && incognito)) setNextSession({ profile: 'engineering', incognito: false })
      if (current?.profile === 'assistant') newInProject()
    }
  }, [mode, connection, currentId, current?.profile, incognito, profile])
}