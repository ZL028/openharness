import clsx from 'clsx'
import { Bell, FileSearch, Globe, Menu, Monitor, PanelLeftOpen, PanelRightOpen, Settings, Sparkles, Wrench } from 'lucide-react'
import { useEffect, useState } from 'react'
import styles from './App.module.css'
import { Composer } from './components/Composer.tsx'
import { InteractionCard } from './components/InteractionCard.tsx'
import { PendingBar, useAttention } from './components/PendingBar.tsx'
import { SidePanel, type PanelTab } from './components/SidePanel.tsx'
import { Sidebar } from './components/Sidebar.tsx'
import { Timeline } from './components/Timeline.tsx'
import { useSettings, type FontSize, type ThemePreference } from './settings.ts'
import { useCurrentSession, useStore } from './store.ts'

const CONNECTION_TEXT = {
  connecting: '正在连接…',
  reconnecting: '连接已断开，正在重连…',
  unauthorized: '访问令牌无效。请使用 openharness web 启动时打印的完整链接打开本页面。',
  open: '',
} as const

export function App() {
  const start = useStore((s) => s.start)
  const connection = useStore((s) => s.connection)
  const error = useStore((s) => s.error)
  const dismissError = useStore((s) => s.dismissError)
  const pending = useStore((s) => s.pending)
  const session = useCurrentSession()
  const { sidebarOpen, panelOpen, toggleSidebar, togglePanel } = useSettings()
  const [drawer, setDrawer] = useState(false)
  const [tab, setTab] = useState<PanelTab>('todo')
  const [settingsOpen, setSettingsOpen] = useState(false)

  useEffect(() => start(), [start])
  useAttention(Object.values(pending))

  const requests = session ? Object.values(pending).filter((r) => r.sessionId === session.id) : []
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
          <button type="button" className={clsx(styles.iconButton, styles.menuButton)} onClick={() => setDrawer(true)} title="会话列表">
            <Menu size={17} />
          </button>
          {!sidebarOpen && (
            <button type="button" className={clsx(styles.iconButton, styles.desktopOnly)} onClick={toggleSidebar} title="展开侧栏">
              <PanelLeftOpen size={17} />
            </button>
          )}
          <div className={styles.headerTitle}>{session ? session.title || '新会话' : 'OpenHarness'}</div>
          <div className={styles.headerMeta}>
            {session?.timeline.running && <span className={styles.runningBadge}>执行中</span>}
            {session?.status.planMode && <span className={styles.planBadge}>计划模式</span>}
            {session && <span className={styles.desktopOnly}>{session.id}</span>}
            <button type="button" className={styles.iconButton} onClick={() => setSettingsOpen(!settingsOpen)} title="设置">
              <Settings size={16} />
            </button>
            {session && !panelOpen && (
              <button type="button" className={clsx(styles.iconButton, styles.desktopOnly)} onClick={togglePanel} title="展开面板">
                <PanelRightOpen size={17} />
              </button>
            )}
          </div>
          {settingsOpen && <SettingsPopover onClose={() => setSettingsOpen(false)} />}
        </header>
        {connection !== 'open' && <div className={connection === 'unauthorized' ? styles.bannerError : styles.banner}>{CONNECTION_TEXT[connection]}</div>}
        {error && (
          <div className={styles.bannerError}>
            {error}
            <button type="button" className={styles.bannerClose} onClick={dismissError}>
              ×
            </button>
          </div>
        )}
        {session ? <SessionView /> : <Welcome />}
        <div className={styles.bottom}>
          <PendingBar requests={requests} />
          <Composer onOpenStats={openStats} />
        </div>
      </main>
      {session && panelOpen && <SidePanel tab={tab} onTab={setTab} />}
    </div>
  )
}

function SessionView() {
  const session = useCurrentSession()
  const pending = useStore((s) => s.pending)
  const respond = useStore((s) => s.respond)
  const regenerate = useStore((s) => s.regenerate)
  if (!session) return null
  const requests = Object.values(pending).filter((r) => r.sessionId === session.id)
  return (
    <Timeline items={session.timeline.items} running={session.timeline.running} onRegenerate={() => void regenerate()}>
      {requests.map((request) => (
        <InteractionCard key={request.requestId} request={request} onRespond={(response) => void respond(request.requestId, response)} />
      ))}
    </Timeline>
  )
}

const EXAMPLES = [
  { icon: FileSearch, title: '读懂一个项目', prompt: '分析当前目录的项目结构，说明主要模块和入口，并指出值得改进的地方。' },
  { icon: Wrench, title: '修复并验证', prompt: '运行项目的测试，找出失败原因并修复，最后再跑一遍确认全部通过。' },
  { icon: Globe, title: '上网查资料', prompt: '用浏览器查一下 Node.js 最新的 LTS 版本和发布时间，整理成一段简短的说明。' },
  { icon: Monitor, title: '操作桌面软件', prompt: '打开记事本，写一段今天的工作计划，不要保存。' },
]

function Welcome() {
  const info = useStore((s) => s.info)
  const setDraft = useStore((s) => s.setDraft)
  return (
    <div className={styles.welcome}>
      <div className={styles.welcomeLogo}>
        <Sparkles size={22} />
      </div>
      <h1>今天想让我做什么？</h1>
      <p>我可以读写文件、执行命令、搜索代码、操作浏览器和桌面软件。需要确认的操作会先问你。</p>
      <div className={styles.examples}>
        {EXAMPLES.map(({ icon: Icon, title, prompt }) => (
          <button type="button" key={title} className={styles.exampleCard} onClick={() => {
              setDraft(prompt)
              document.querySelector('textarea')?.focus()
            }}>
            <Icon size={18} />
            <span className={styles.exampleTitle}>{title}</span>
            <span className={styles.examplePrompt}>{prompt}</span>
          </button>
        ))}
      </div>
      {info && (
        <p className={styles.welcomeMeta}>
          {info.model} · 思考 {info.effort} · 默认目录 {info.defaultCwd}
        </p>
      )}
    </div>
  )
}

function SettingsPopover({ onClose }: { onClose: () => void }) {
  const { theme, fontSize, notifications, setTheme, setFontSize, setNotifications } = useSettings()
  const themes: Array<[ThemePreference, string]> = [
    ['system', '跟随系统'],
    ['light', '亮色'],
    ['dark', '暗色'],
  ]
  const sizes: Array<[FontSize, string]> = [
    ['small', '小'],
    ['medium', '中'],
    ['large', '大'],
  ]
  const toggleNotifications = async () => {
    if (notifications) return setNotifications(false)
    if (!('Notification' in window)) return
    const permission = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission
    setNotifications(permission === 'granted')
  }
  return (
    <>
      <div className={styles.popoverBackdrop} onMouseDown={onClose} />
      <div className={styles.popover} role="dialog" aria-label="设置">
        <div className={styles.popoverRow}>
          <span>主题</span>
          <div className={styles.segmented}>
            {themes.map(([value, label]) => (
              <button type="button" key={value} className={clsx(styles.segment, theme === value && styles.segmentActive)} onClick={() => setTheme(value)}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className={styles.popoverRow}>
          <span>字号</span>
          <div className={styles.segmented}>
            {sizes.map(([value, label]) => (
              <button type="button" key={value} className={clsx(styles.segment, fontSize === value && styles.segmentActive)} onClick={() => setFontSize(value)}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className={styles.popoverRow}>
          <span>
            <Bell size={13} /> 后台通知
          </span>
          <button type="button" className={clsx(styles.segment, notifications && styles.segmentActive)} onClick={() => void toggleNotifications()}>
            {notifications ? '已开启' : '开启'}
          </button>
        </div>
        <div className={styles.popoverHint}>窗口在后台时，有审批或提问会闪烁标题；开启后还会发送系统通知。</div>
      </div>
    </>
  )
}
