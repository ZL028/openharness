import { useEffect } from 'react'
import styles from './App.module.css'
import { Composer } from './components/Composer.tsx'
import { InteractionCard } from './components/InteractionCard.tsx'
import { SidePanel } from './components/SidePanel.tsx'
import { Sidebar } from './components/Sidebar.tsx'
import { Timeline } from './components/Timeline.tsx'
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
  const session = useCurrentSession()

  useEffect(() => start(), [start])

  return (
    <div className={styles.app}>
      <Sidebar />
      <main className={styles.main}>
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
        <Composer />
      </main>
      <SidePanel />
    </div>
  )
}

function SessionView() {
  const session = useCurrentSession()
  const pending = useStore((s) => s.pending)
  const respond = useStore((s) => s.respond)
  if (!session) return null
  const requests = Object.values(pending).filter((r) => r.sessionId === session.id)
  return (
    <>
      <header className={styles.header}>
        <div className={styles.headerTitle}>{session.title || '新会话'}</div>
        <div className={styles.headerMeta}>
          {session.timeline.running && <span className={styles.runningBadge}>执行中</span>}
          {session.status.planMode && <span className={styles.planBadge}>计划模式</span>}
          <span>{session.id}</span>
        </div>
      </header>
      <Timeline items={session.timeline.items}>
        {requests.map((request) => (
          <InteractionCard key={request.requestId} request={request} onRespond={(response) => void respond(request.requestId, response)} />
        ))}
      </Timeline>
    </>
  )
}

function Welcome() {
  const info = useStore((s) => s.info)
  return (
    <div className={styles.welcome}>
      <h1>OpenHarness</h1>
      <p>一个在你电脑上干活的通用智能体：读写文件、执行命令、搜索代码、调用 MCP 工具。</p>
      {info && (
        <p className={styles.welcomeMeta}>
          {info.model} · 思考 {info.effort} · 默认目录 {info.defaultCwd}
        </p>
      )}
      <p className={styles.welcomeHint}>在下方输入任务即可在默认目录开始；需要其他目录或计划模式时，点左上角“新会话”。</p>
    </div>
  )
}
