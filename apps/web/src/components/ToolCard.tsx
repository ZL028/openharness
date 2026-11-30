import type { TimelineItem } from '@openharness/protocol'
import clsx from 'clsx'
import { useState } from 'react'
import { Markdown } from './Markdown.tsx'
import styles from './Timeline.module.css'

type ToolItem = Extract<TimelineItem, { kind: 'tool' }>

const SHELL_TOOLS = new Set(['powershell', 'bash'])

function category(name: string): string {
  if (SHELL_TOOLS.has(name)) return 'shell'
  if (name === 'read' || name === 'glob' || name === 'grep') return 'read'
  if (name === 'write' || name === 'edit') return 'write'
  if (name === 'subagent') return 'agent'
  if (name.startsWith('mcp__')) return 'mcp'
  return 'other'
}

function displayName(name: string): string {
  if (name.startsWith('mcp__')) return name.slice(5).replace('__', ' · ')
  return name
}

function duration(ms: number | undefined): string {
  if (ms === undefined) return ''
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`
}

export function ToolCard({ item }: { item: ToolItem }) {
  const isShell = SHELL_TOOLS.has(item.name)
  const [open, setOpen] = useState(item.status === 'error' || item.name === 'subagent')
  const expanded = open || (isShell && item.status === 'running')
  const input = (item.input ?? {}) as Record<string, unknown>

  if (item.name === 'todo_write') {
    const todos = (input.todos as Array<{ status: string }> | undefined) ?? []
    return (
      <div className={styles.toolCompact}>
        <span className={clsx(styles.dot, styles[item.status])} /> 更新待办 · {todos.filter((t) => t.status === 'completed').length}/{todos.length} 已完成
      </div>
    )
  }

  return (
    <div className={clsx(styles.tool, styles[`cat_${category(item.name)}`], item.status === 'error' && styles.toolError)}>
      <button type="button" className={styles.toolHeader} onClick={() => setOpen(!expanded)} aria-expanded={expanded}>
        <span className={clsx(styles.dot, styles[item.status])} />
        <span className={styles.toolName}>{displayName(item.name)}</span>
        <span className={styles.toolLabel}>{item.label || summarizeInput(input)}</span>
        <span className={styles.toolMeta}>{item.status === 'running' ? '执行中…' : duration(item.durationMs)}</span>
        <span className={clsx(styles.chevron, expanded && styles.chevronOpen)}>›</span>
      </button>
      {expanded && <div className={styles.toolBody}>{renderBody(item, input)}</div>}
    </div>
  )
}

function renderBody(item: ToolItem, input: Record<string, unknown>) {
  if (item.name === 'subagent') {
    return (
      <>
        <div className={styles.subPrompt}>{String(input.prompt ?? '')}</div>
        {item.children && item.children.length > 0 && (
          <div className={styles.subChildren}>
            {item.children.map((child) =>
              child.kind === 'tool' ? (
                <div key={child.id} className={styles.subChild}>
                  <span className={clsx(styles.dot, styles[child.status])} /> {displayName(child.name)} <span className={styles.toolLabel}>{child.label}</span>
                </div>
              ) : null,
            )}
          </div>
        )}
        {item.result && <Markdown source={item.result.replace(/\n\n\[subagent session [^\]]+\]$/, '')} />}
      </>
    )
  }
  if (item.name === 'exit_plan_mode') return <Markdown source={String(input.plan ?? '')} />
  if (item.name === 'edit' && typeof input.old_string === 'string') {
    return (
      <>
        <pre className={styles.diff}>
          {String(input.old_string)
            .split('\n')
            .map((line, i) => (
              <div key={`o${i}`} className={styles.del}>
                - {line}
              </div>
            ))}
          {String(input.new_string ?? '')
            .split('\n')
            .map((line, i) => (
              <div key={`n${i}`} className={styles.add}>
                + {line}
              </div>
            ))}
        </pre>
        {item.result && <div className={styles.resultLine}>{item.result}</div>}
      </>
    )
  }
  if (item.name === 'write' && typeof input.content === 'string') {
    return (
      <>
        <pre className={styles.output}>{truncate(input.content, 6000)}</pre>
        {item.result && <div className={styles.resultLine}>{item.result}</div>}
      </>
    )
  }
  if (SHELL_TOOLS.has(item.name)) {
    return (
      <>
        <pre className={styles.command}>{String(input.command ?? '')}</pre>
        <pre className={styles.output}>{truncate(item.result ?? item.output ?? '', 20_000) || '…'}</pre>
      </>
    )
  }
  return <pre className={styles.output}>{truncate(item.result ?? (item.output || '…'), 20_000)}</pre>
}

function summarizeInput(input: Record<string, unknown>): string {
  const first = Object.values(input).find((v) => typeof v === 'string')
  return typeof first === 'string' ? first.slice(0, 120) : ''
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}\n… (${text.length - max} more characters)` : text
}
