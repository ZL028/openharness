import type { PermissionModeName } from '@openharness/protocol'
import clsx from 'clsx'
import { ArrowUp, Check, Eye, EyeOff, FilePen, ListTodo, Plus, ShieldAlert, Square, X } from 'lucide-react'
import { DropdownMenu } from 'radix-ui'
import { useEffect, useRef, useState } from 'react'
import { useCurrentSession, useStore } from '../store.ts'
import styles from '../App.module.css'
import { ContextRing } from './ContextRing.tsx'
import { ModelPicker } from './ModelPicker.tsx'
import { WorkspacePicker } from './WorkspacePicker.tsx'

interface Command {
  name: string
  description: string
  run: () => void
}

const MODES: Array<{ value: PermissionModeName; label: string; hint: string; icon: typeof Eye }> = [
  { value: 'read-only', label: '只读', hint: '改动和有副作用的命令都要确认', icon: Eye },
  { value: 'workspace-write', label: '工作区可写', hint: '工作区内的改动直接执行', icon: FilePen },
  { value: 'full-access', label: '完全放开', hint: '除高风险命令外都直接执行', icon: ShieldAlert },
]

function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`
}

export function Composer({ onOpenStats, home = false }: { onOpenStats: () => void; home?: boolean }) {
  const session = useCurrentSession()
  const connection = useStore((s) => s.connection)
  const info = useStore((s) => s.info)
  const next = useStore((s) => s.nextSession)
  const text = useStore((s) => s.draft)
  const { send, cancel, setMode, setPlanMode, compact, newSession, setDraft: setText, setNextSession } = useStore.getState()
  const [selected, setSelected] = useState(0)
  const [now, setNow] = useState(Date.now())
  const ref = useRef<HTMLTextAreaElement>(null)

  const running = session?.timeline.running ?? false
  const planMode = session ? session.status.planMode : next.plan
  const profile = session?.profile ?? next.profile
  const incognito = session ? session.incognito : next.incognito
  const mode = session ? session.status.mode : next.mode
  const cwd = session?.cwd ?? next.cwd ?? info?.defaultCwd ?? ''
  const disabled = connection !== 'open'

  const changeMode = (value: PermissionModeName) => (session ? void setMode(value) : setNextSession({ mode: value }))
  const changePlan = (value: boolean) => (session ? void setPlanMode(value) : setNextSession({ plan: value }))

  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [running])

  useEffect(() => {
    if (!running) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector('[role="dialog"], [role="menu"]')) void cancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [running, cancel])

  useEffect(() => {
    ref.current?.focus()
  }, [session?.id])

  const commands: Command[] = [
      { name: '/plan', description: planMode ? '退出计划模式' : '进入计划模式：先调研并提交计划', run: () => changePlan(!planMode) },
      { name: '/mode read-only', description: '切换为只读', run: () => changeMode('read-only') },
      { name: '/mode workspace-write', description: '切换为工作区可写', run: () => changeMode('workspace-write') },
      { name: '/mode full-access', description: '切换为完全放开', run: () => changeMode('full-access') },
      ...(session
        ? [
            { name: '/compact', description: '立即压缩上下文（平时会自动压缩）', run: () => void compact() },
            { name: '/stats', description: '查看本会话统计', run: onOpenStats },
          ]
        : []),
      { name: '/new', description: '新对话', run: newSession },
  ]
  const query = text.startsWith('/') && !text.includes('\n') ? text.trim().toLowerCase() : null
  const matches = query === null ? [] : commands.filter((c) => c.name.startsWith(query) || c.description.includes(query.slice(1)))
  const menuOpen = matches.length > 0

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
  }

  const modeInfo = MODES.find((m) => m.value === mode)

  return (
    <div className={clsx(styles.composer, 'glass', planMode && styles.composerPlan, home && styles.composerHome)}>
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
        rows={Math.min(10, Math.max(home ? 3 : 1, text.split('\n').length))}
        placeholder={running ? '补充说明会在下一步插入给模型…' : planMode ? '描述任务，我会先调研并给出计划' : home ? '描述你要完成的任务…' : '继续对话，输入 / 查看命令'}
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
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button type="button" className={styles.roundButton} aria-label="更多选项">
              <Plus size={16} />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content className="floating" side="top" align="start" sideOffset={8}>
              <DropdownMenu.Label className="menuLabel">权限</DropdownMenu.Label>
              <DropdownMenu.RadioGroup value={mode} onValueChange={(v) => changeMode(v as PermissionModeName)}>
                {MODES.map(({ value, label, hint, icon: Icon }) => (
                  <DropdownMenu.RadioItem key={value} value={value} className="menuItem">
                    <Icon size={15} />
                    <span className={styles.menuText}>
                      {label}
                      <small>{hint}</small>
                    </span>
                    <DropdownMenu.ItemIndicator className="menuHint">
                      <Check size={14} />
                    </DropdownMenu.ItemIndicator>
                  </DropdownMenu.RadioItem>
                ))}
              </DropdownMenu.RadioGroup>
              <DropdownMenu.Separator className="menuSeparator" />
              <DropdownMenu.CheckboxItem className="menuItem" checked={planMode} onCheckedChange={(v) => changePlan(v === true)}>
                <ListTodo size={15} />
                <span className={styles.menuText}>
                  计划模式
                  <small>先调研并提交计划，批准后再动手</small>
                </span>
                <DropdownMenu.ItemIndicator className="menuHint">
                  <Check size={14} />
                </DropdownMenu.ItemIndicator>
              </DropdownMenu.CheckboxItem>
              {!session && (
                <DropdownMenu.CheckboxItem className="menuItem" checked={next.incognito} onCheckedChange={(v) => setNextSession({ incognito: v === true })}>
                  <EyeOff size={15} />
                  <span className={styles.menuText}>
                    无痕对话
                    <small>不使用、也不写入长期记忆</small>
                  </span>
                  <DropdownMenu.ItemIndicator className="menuHint">
                    <Check size={14} />
                  </DropdownMenu.ItemIndicator>
                </DropdownMenu.CheckboxItem>
              )}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
        {profile === 'engineering' && <WorkspacePicker value={cwd} locked={session !== undefined} />}
        {incognito && (
          <span className={clsx(styles.chip, styles.chipStatic)} title="本对话不写入长期记忆">
            <EyeOff size={13} /> 无痕
          </span>
        )}
        {planMode && (
          <button type="button" className={clsx(styles.chip, styles.chipPlan)} onClick={() => changePlan(false)} title="退出计划模式">
            <ListTodo size={13} /> 计划 <X size={12} />
          </button>
        )}
        {mode === 'full-access' && (
          <span className={clsx(styles.chip, styles.chipDanger)} title={modeInfo?.hint}>
            <ShieldAlert size={13} /> 完全放开
          </span>
        )}
        <span className={styles.spacer} />
        {running && session?.timeline.turnStartedAt ? <span className={styles.timer}>{elapsed(now - session.timeline.turnStartedAt)}</span> : null}
        <ModelPicker />
        {session && <ContextRing used={session.status.contextTokens} limit={session.status.compactAt} compacting={session.timeline.compacting ?? false} />}
        {running ? (
          <button type="button" className={clsx(styles.sendButton, styles.stopButton)} onClick={() => void cancel()} title="停止（Esc）">
            <Square size={11} fill="currentColor" />
          </button>
        ) : (
          <button type="button" className={styles.sendButton} disabled={disabled || !text.trim()} onClick={submit} title="发送（Enter）">
            <ArrowUp size={17} strokeWidth={2.4} />
          </button>
        )}
      </div>
    </div>
  )
}
