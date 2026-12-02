import type { PermissionModeName } from '@openharness/protocol'
import clsx from 'clsx'
import { ArrowUp, Eye, FilePen, ListTodo, Minimize2, ShieldOff, Square } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useCurrentSession, useStore } from '../store.ts'
import styles from '../App.module.css'

interface Command {
  name: string
  description: string
  run: () => void
}

const MODES: Array<{ value: PermissionModeName; label: string; icon: typeof Eye; title: string }> = [
  { value: 'read-only', label: '只读', icon: Eye, title: '只读：写文件和执行有副作用的命令都需要确认' },
  { value: 'workspace-write', label: '可写', icon: FilePen, title: '工作区可写：工作目录内的改动直接执行' },
  { value: 'full-access', label: '放开', icon: ShieldOff, title: '完全放开：除高风险命令外都直接执行' },
]

function elapsed(ms: number): string {
  const s = Math.floor(ms / 1000)
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`
}

export function Composer({ onOpenStats }: { onOpenStats: () => void }) {
  const session = useCurrentSession()
  const connection = useStore((s) => s.connection)
  const { send, cancel, setMode, setPlanMode, compact, newSession } = useStore.getState()
  const text = useStore((s) => s.draft)
  const setText = useStore((s) => s.setDraft)
  const [selected, setSelected] = useState(0)
  const [now, setNow] = useState(Date.now())
  const ref = useRef<HTMLTextAreaElement>(null)

  const running = session?.timeline.running ?? false
  const planMode = session?.status.planMode ?? false
  const disabled = connection !== 'open'

  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [running])

  // Esc stops the running turn from anywhere on the page.
  useEffect(() => {
    if (!running) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector('[role="dialog"]')) void cancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [running, cancel])

  const commands = useMemo<Command[]>(
    () => [
      { name: '/plan', description: planMode ? '退出计划模式' : '进入计划模式：先调研并提交计划', run: () => void setPlanMode(!planMode) },
      { name: '/compact', description: '压缩上下文', run: () => void compact() },
      { name: '/mode read-only', description: '切换为只读', run: () => void setMode('read-only') },
      { name: '/mode workspace-write', description: '切换为工作区可写', run: () => void setMode('workspace-write') },
      { name: '/mode full-access', description: '切换为完全放开', run: () => void setMode('full-access') },
      { name: '/stats', description: '查看本会话统计', run: onOpenStats },
      { name: '/new', description: '新建会话', run: newSession },
    ],
    [planMode, setPlanMode, compact, setMode, onOpenStats, newSession],
  )
  const query = text.startsWith('/') && !text.includes('\n') ? text.trim().toLowerCase() : null
  const matches = query === null ? [] : commands.filter((c) => c.name.startsWith(query) || c.description.includes(query.slice(1)))
  const menuOpen = matches.length > 0 && (session !== undefined || query === '/new')

  const runCommand = (command: Command) => {
    setText('')
    setSelected(0)
    command.run()
  }

  const submit = () => {
    if (menuOpen) return runCommand(matches[Math.min(selected, matches.length - 1)]!)
    const value = text.trim()
    if (!value || disabled) return
    setText('')
    void send(value)
    ref.current?.focus()
  }

  return (
    <div className={styles.composerWrap}>
      <div className={clsx(styles.composer, planMode && styles.composerPlan)}>
        {menuOpen && (
          <div className={styles.slashMenu} role="listbox">
            {matches.map((command, i) => (
              <button
                type="button"
                role="option"
                aria-selected={i === selected}
                key={command.name}
                className={clsx(styles.slashItem, i === selected && styles.slashActive)}
                onMouseEnter={() => setSelected(i)}
                onClick={() => runCommand(command)}
              >
                <span className={styles.slashName}>{command.name}</span>
                <span>{command.description}</span>
              </button>
            ))}
          </div>
        )}
        <textarea
          ref={ref}
          className={styles.textarea}
          rows={Math.min(8, Math.max(2, text.split('\n').length))}
          placeholder={running ? '输入补充说明，会在下一步插入给模型…（Esc 停止）' : planMode ? '计划模式：描述任务，模型会先调研并给出计划' : '描述你要完成的任务，输入 / 查看命令（Enter 发送，Shift+Enter 换行）'}
          value={text}
          onChange={(e) => {
            setText(e.target.value)
            setSelected(0)
          }}
          onKeyDown={(e) => {
            if (menuOpen && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
              e.preventDefault()
              setSelected((s) => (s + (e.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length)
            } else if (menuOpen && e.key === 'Escape') {
              e.stopPropagation()
              setText('')
            } else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              submit()
            }
          }}
        />
        <div className={styles.composerBar}>
          <div className={styles.segmented} role="radiogroup" aria-label="权限模式">
            {MODES.map(({ value, label, icon: Icon, title }) => (
              <button
                type="button"
                key={value}
                role="radio"
                aria-checked={session?.status.mode === value}
                className={clsx(styles.segment, session?.status.mode === value && styles.segmentActive, value === 'full-access' && styles.segmentDanger)}
                disabled={!session}
                title={title}
                onClick={() => void setMode(value)}
              >
                <Icon size={13} /> {label}
              </button>
            ))}
          </div>
          <button type="button" className={clsx(styles.chip, planMode && styles.chipPlan)} disabled={!session} onClick={() => void setPlanMode(!planMode)} title="计划模式">
            <ListTodo size={13} /> 计划
          </button>
          <button type="button" className={styles.chip} disabled={!session || running} onClick={() => void compact()} title="压缩上下文">
            <Minimize2 size={13} /> 压缩
          </button>
          <span className={styles.status}>
            {running && session?.timeline.turnStartedAt ? <span className={styles.timer}>执行中 {elapsed(now - session.timeline.turnStartedAt)}</span> : null}
            {session ? `${session.status.model} · 思考 ${session.status.effort} · 上下文 ${Math.round(session.status.contextTokens / 1000)}k` : ''}
          </span>
          {running && (
            <button type="button" className={styles.stopButton} onClick={() => void cancel()} title="停止（Esc）">
              <Square size={12} fill="currentColor" /> 停止
            </button>
          )}
          <button type="button" className={styles.sendButton} disabled={disabled || !text.trim()} onClick={submit} title={running ? '插话' : '发送'}>
            <ArrowUp size={16} />
          </button>
        </div>
      </div>
    </div>
  )
}
