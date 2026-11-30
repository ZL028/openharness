import type { PermissionModeName } from '@openharness/protocol'
import clsx from 'clsx'
import { useRef, useState } from 'react'
import { useCurrentSession, useStore } from '../store.ts'
import styles from '../App.module.css'

export function Composer() {
  const session = useCurrentSession()
  const connection = useStore((s) => s.connection)
  const send = useStore((s) => s.send)
  const cancel = useStore((s) => s.cancel)
  const setMode = useStore((s) => s.setMode)
  const setPlanMode = useStore((s) => s.setPlanMode)
  const compact = useStore((s) => s.compact)
  const [text, setText] = useState('')
  const ref = useRef<HTMLTextAreaElement>(null)

  const running = session?.timeline.running ?? false
  const planMode = session?.status.planMode ?? false
  const disabled = connection !== 'open'

  const submit = () => {
    const value = text.trim()
    if (!value || disabled) return
    setText('')
    void send(value)
    ref.current?.focus()
  }

  return (
    <div className={styles.composerWrap}>
      <div className={clsx(styles.composer, planMode && styles.composerPlan)}>
        <textarea
          ref={ref}
          className={styles.textarea}
          rows={Math.min(8, Math.max(2, text.split('\n').length))}
          placeholder={running ? '输入补充说明，会在下一步插入给模型…' : planMode ? '计划模式：描述任务，模型会先调研并给出计划' : '描述你要完成的任务（Enter 发送，Shift+Enter 换行）'}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              submit()
            }
          }}
        />
        <div className={styles.composerBar}>
          <select
            className={styles.select}
            value={session?.status.mode ?? 'workspace-write'}
            disabled={!session}
            onChange={(e) => void setMode(e.target.value as PermissionModeName)}
            title="权限模式"
          >
            <option value="read-only">只读</option>
            <option value="workspace-write">工作区可写</option>
            <option value="full-access">完全放开</option>
          </select>
          <button type="button" className={clsx(styles.chip, planMode && styles.chipPlan)} disabled={!session} onClick={() => void setPlanMode(!planMode)}>
            {planMode ? '计划模式：开' : '计划模式'}
          </button>
          <button type="button" className={styles.chip} disabled={!session || running} onClick={() => void compact()} title="压缩上下文">
            压缩
          </button>
          <span className={styles.status}>
            {session ? `${session.status.model} · 思考 ${session.status.effort} · 上下文 ${Math.round(session.status.contextTokens / 1000)}k` : ''}
          </span>
          {running && (
            <button type="button" className={styles.stopButton} onClick={() => void cancel()}>
              停止
            </button>
          )}
          <button type="button" className={styles.sendButton} disabled={disabled || !text.trim()} onClick={submit}>
            {running ? '插话' : '发送'}
          </button>
        </div>
      </div>
    </div>
  )
}
