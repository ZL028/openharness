import '@xterm/xterm/css/xterm.css'
import type { WireTodo } from '@openharness/protocol'
import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import clsx from 'clsx'
import { BarChart3, CheckCircle2, Circle, CircleDot, GitCompare, ListChecks, PanelRightClose, SquareTerminal } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { useSettings } from '../settings.ts'
import { Changes } from './Changes.tsx'
import { useCurrentSession, useStore } from '../store.ts'
import styles from '../App.module.css'

export type PanelTab = 'todo' | 'changes' | 'terminal' | 'stats'

export function SidePanel({ tab, onTab }: { tab: PanelTab; onTab: (tab: PanelTab) => void }) {
  const session = useCurrentSession()
  const togglePanel = useSettings((s) => s.togglePanel)
  if (!session) return null
  const done = session.timeline.todos.filter((t) => t.status === 'completed').length
  return (
    <aside className={styles.panel}>
      <div className={styles.tabs}>
        <button type="button" className={clsx(styles.tab, tab === 'todo' && styles.tabActive)} onClick={() => onTab('todo')}>
          <ListChecks size={14} /> 待办 {session.timeline.todos.length > 0 && `${done}/${session.timeline.todos.length}`}
        </button>
        {session.profile !== 'assistant' && (
          <button type="button" className={clsx(styles.tab, tab === 'changes' && styles.tabActive)} onClick={() => onTab('changes')}>
            <GitCompare size={14} /> 改动
          </button>
        )}
        <button type="button" className={clsx(styles.tab, tab === 'terminal' && styles.tabActive)} onClick={() => onTab('terminal')}>
          <SquareTerminal size={14} /> 终端
        </button>
        <button type="button" className={clsx(styles.tab, tab === 'stats' && styles.tabActive)} onClick={() => onTab('stats')}>
          <BarChart3 size={14} /> 统计
        </button>
        <button type="button" className={styles.iconButton} onClick={togglePanel} title="收起面板" style={{ marginLeft: 'auto' }}>
          <PanelRightClose size={16} />
        </button>
      </div>
      {tab === 'todo' && <Todos todos={session.timeline.todos} />}
      {tab === 'changes' && <Changes sessionId={session.id} cwd={session.cwd} running={session.timeline.running} turns={session.timeline.items.length} />}
      {tab === 'terminal' && <TerminalView key={session.id} output={session.timeline.terminal} />}
      {tab === 'stats' && <Stats sessionId={session.id} running={session.timeline.running} turns={session.timeline.items.length} />}
      <div className={styles.panelFooter} title={session.cwd}>
        {session.cwd}
      </div>
    </aside>
  )
}

function Todos({ todos }: { todos: WireTodo[] }) {
  if (todos.length === 0) return <div className={styles.panelEmpty}>模型处理多步骤任务时，会在这里列出计划和进度。</div>
  return (
    <ul className={styles.todos}>
      {todos.map((todo, i) => (
        <li key={`${i}-${todo.content}`} className={clsx(styles.todo, styles[`todo_${todo.status}`])}>
          <span className={styles.todoMark}>
            {todo.status === 'completed' ? <CheckCircle2 size={15} /> : todo.status === 'in_progress' ? <CircleDot size={15} /> : <Circle size={15} />}
          </span>
          {todo.content}
        </li>
      ))}
    </ul>
  )
}

function Stats({ sessionId, running, turns }: { sessionId: string; running: boolean; turns: number }) {
  const stats = useStore((s) => s.stats[sessionId])
  const loadStats = useStore((s) => s.loadStats)
  // Refresh when the tab opens and whenever a turn finishes.
  useEffect(() => {
    if (!running) void loadStats()
  }, [sessionId, running, turns, loadStats])
  if (!stats) return <div className={styles.panelEmpty}>加载中…</div>
  const input = stats.usage.inputTokens + stats.usage.cacheReadTokens
  const saved = stats.costWithoutCacheUsd > 0 ? Math.round((1 - stats.costUsd / stats.costWithoutCacheUsd) * 100) : 0
  return (
    <div className={styles.stats}>
      <div className={styles.statGrid}>
        <Stat label="轮次" value={String(stats.turns)} />
        <Stat label="模型请求" value={String(stats.steps)} />
        <Stat label="缓存命中" value={`${Math.round(stats.cacheHitRate * 100)}%`} />
        <Stat label="估算费用" value={`$${stats.costUsd.toFixed(4)}`} hint={saved > 0 ? `缓存省 ${saved}%` : undefined} />
        <Stat label="输入 tokens" value={input.toLocaleString()} />
        <Stat label="输出 tokens" value={stats.usage.outputTokens.toLocaleString()} />
      </div>
      <div className={styles.statSection}>
        工具调用 {stats.toolCalls} 次 · 失败 {stats.toolErrors} · 审批放行 {stats.approvals.allowed} / 拒绝 {stats.approvals.rejected}
      </div>
      <table className={styles.statTable}>
        <tbody>
          {stats.byTool.map((t) => (
            <tr key={t.name}>
              <td>{t.name.replace(/^mcp__/, '')}</td>
              <td>{t.calls}</td>
              <td className={t.errors ? styles.statError : undefined}>{t.errors ? `${t.errors} 失败` : ''}</td>
              <td>{t.avgMs < 1000 ? `${t.avgMs}ms` : `${(t.avgMs / 1000).toFixed(1)}s`}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className={styles.statSection}>费用按 deepseek-flash 高峰价估算</div>
    </div>
  )
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string | undefined }) {
  return (
    <div className={styles.stat}>
      <div className={styles.statLabel}>{label}</div>
      <div className={styles.statValue}>{value}</div>
      {hint && <div className={styles.statHint}>{hint}</div>}
    </div>
  )
}

/** Read-only xterm view of the session's live shell output (ANSI colours preserved). */
function TerminalView({ output }: { output: string }) {
  const host = useRef<HTMLDivElement>(null)
  const term = useRef<Terminal | null>(null)
  const written = useRef(0)

  useEffect(() => {
    if (!host.current) return
    const scheme = document.documentElement.style.colorScheme
    const dark = scheme === 'dark' || (scheme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches)
    const terminal = new Terminal({
      convertEol: true,
      disableStdin: true,
      cursorBlink: false,
      fontSize: 12,
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--font-mono'),
      scrollback: 5000,
      theme: dark ? { background: '#12151b', foreground: '#d6d9df' } : { background: '#f6f8fa', foreground: '#24292f', cursor: '#f6f8fa' },
    })
    const fit = new FitAddon()
    terminal.loadAddon(fit)
    terminal.open(host.current)
    fit.fit()
    term.current = terminal
    written.current = 0
    const observer = new ResizeObserver(() => fit.fit())
    observer.observe(host.current)
    return () => {
      observer.disconnect()
      terminal.dispose()
      term.current = null
    }
  }, [])

  useEffect(() => {
    const terminal = term.current
    if (!terminal) return
    if (output.length < written.current) {
      terminal.reset()
      written.current = 0
    }
    if (output.length > written.current) {
      terminal.write(output.slice(written.current))
      written.current = output.length
    }
  }, [output])

  return (
    <div className={styles.terminal}>
      {!output && <div className={styles.panelEmpty}>模型执行的命令输出会实时显示在这里。</div>}
      <div ref={host} className={styles.terminalHost} hidden={!output} />
    </div>
  )
}
