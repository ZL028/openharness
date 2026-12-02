import clsx from 'clsx'
import { Menu, PanelLeftOpen, PanelRightClose, PanelRightOpen } from 'lucide-react'
import { LayoutGroup, motion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import styles from './App.module.css'
import { Composer } from './components/Composer.tsx'
import { InteractionCard } from './components/InteractionCard.tsx'
import { ModelsDialog } from './components/ModelsDialog.tsx'
import { PendingBar, useAttention } from './components/PendingBar.tsx'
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
      <ModelsDialog />
    </div>
  )
}

function Home({ onOpenStats }: { onOpenStats: () => void }) {
  return (
    <div className={styles.home}>
      <motion.h1 className={styles.homeTitle} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: [0.2, 0.8, 0.2, 1] }}>
        我们今天做些什么？
      </motion.h1>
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
      <Timeline items={session.timeline.items} running={session.timeline.running} onRegenerate={() => void regenerate()}>
        {requests.map((request) => (
          <InteractionCard key={request.requestId} request={request} onRespond={(response) => void respond(request.requestId, response)} />
        ))}
      </Timeline>
      <div ref={bottom} className={styles.bottom}>
        <PendingBar requests={requests} />
        <motion.div layoutId="composer" transition={COMPOSER_SPRING}>
          <Composer onOpenStats={onOpenStats} />
        </motion.div>
      </div>
    </div>
  )
}
