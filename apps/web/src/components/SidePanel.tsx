import '@xterm/xterm/css/xterm.css'
import type { WireTodo } from '@openharness/protocol'
import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import { useCurrentSession } from '../store.ts'
import styles from '../App.module.css'

export function SidePanel() {
  const session = useCurrentSession()
  const [tab, setTab] = useState<'todo' | 'terminal'>('todo')
  if (!session) return null
  return (
    <aside className={styles.panel}>
      <div className={styles.tabs}>
        <button type="button" className={clsx(styles.tab, tab === 'todo' && styles.tabActive)} onClick={() => setTab('todo')}>
          待办 {session.timeline.todos.length > 0 && `${session.timeline.todos.filter((t) => t.status === 'completed').length}/${session.timeline.todos.length}`}
        </button>
        <button type="button" className={clsx(styles.tab, tab === 'terminal' && styles.tabActive)} onClick={() => setTab('terminal')}>
          终端输出
        </button>
      </div>
      {tab === 'todo' ? <Todos todos={session.timeline.todos} /> : <TerminalView key={session.id} output={session.timeline.terminal} />}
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
          <span className={styles.todoMark}>{todo.status === 'completed' ? '✓' : todo.status === 'in_progress' ? '◐' : '○'}</span>
          {todo.content}
        </li>
      ))}
    </ul>
  )
}

/** Read-only xterm view of the session's live shell output (ANSI colours preserved). */
function TerminalView({ output }: { output: string }) {
  const host = useRef<HTMLDivElement>(null)
  const term = useRef<Terminal | null>(null)
  const written = useRef(0)

  useEffect(() => {
    if (!host.current) return
    const dark = matchMedia('(prefers-color-scheme: dark)').matches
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
    // The timeline keeps only the tail of long output; rewrite from scratch when it was trimmed.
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
