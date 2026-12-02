import type { TimelineItem } from '@openharness/protocol'
import clsx from 'clsx'
import {
  Bot,
  Braces,
  ChevronRight,
  FilePen,
  FilePlus,
  FileText,
  FolderSearch,
  Globe,
  ListChecks,
  type LucideIcon,
  Monitor,
  Plug,
  Search,
  SquareTerminal,
  Wrench,
} from 'lucide-react'
import { useState } from 'react'
import { Markdown } from './Markdown.tsx'
import styles from './Timeline.module.css'

export type ToolItem = Extract<TimelineItem, { kind: 'tool' }>

const SHELL_TOOLS = new Set(['powershell', 'bash'])

function iconOf(name: string): LucideIcon {
  if (SHELL_TOOLS.has(name) || name.startsWith('job_')) return SquareTerminal
  if (name === 'read') return FileText
  if (name === 'write') return FilePlus
  if (name === 'edit') return FilePen
  if (name === 'glob') return FolderSearch
  if (name === 'grep') return Search
  if (name === 'subagent') return Bot
  if (name === 'run_code') return Braces
  if (name === 'todo_write' || name === 'exit_plan_mode' || name === 'update_goal') return ListChecks
  if (name.startsWith('desktop_')) return Monitor
  if (name.startsWith('mcp__browser__')) return Globe
  if (name.startsWith('mcp__')) return Plug
  return Wrench
}

function category(name: string): string {
  if (SHELL_TOOLS.has(name) || name.startsWith('job_')) return 'shell'
  if (name === 'read' || name === 'glob' || name === 'grep') return 'read'
  if (name === 'write' || name === 'edit') return 'write'
  if (name === 'subagent' || name === 'run_code') return 'agent'
  if (name.startsWith('desktop_') || name.startsWith('mcp__')) return 'mcp'
  return 'other'
}

export function displayName(name: string): string {
  if (name.startsWith('mcp__')) return name.slice(5).replace('__', ' · ')
  return name
}

function duration(ms: number | undefined): string {
  if (ms === undefined) return ''
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`
}

export function StatusDot({ status }: { status: ToolItem['status'] }) {
  return <span className={clsx(styles.dot, styles[status])} />
}

export function ToolCard({ item }: { item: ToolItem }) {
  const isShell = SHELL_TOOLS.has(item.name)
  const [open, setOpen] = useState(item.status === 'error' || item.name === 'subagent' || item.name === 'exit_plan_mode')
  const expanded = open || (isShell && item.status === 'running')
  const input = (item.input ?? {}) as Record<string, unknown>
  const Icon = iconOf(item.name)

  if (item.name === 'todo_write') {
    const todos = (input.todos as Array<{ status: string }> | undefined) ?? []
    return (
      <div className={styles.toolCompact}>
        <ListChecks size={14} /> 更新待办 · {todos.filter((t) => t.status === 'completed').length}/{todos.length} 已完成
      </div>
    )
  }

  return (
    <div className={clsx(styles.tool, styles[`cat_${category(item.name)}`], item.status === 'error' && styles.toolError)}>
      <button type="button" className={styles.toolHeader} onClick={() => setOpen(!expanded)} aria-expanded={expanded}>
        <Icon size={15} className={styles.toolIcon} />
        <span className={styles.toolName}>{displayName(item.name)}</span>
        <span className={styles.toolLabel}>{item.label || summarizeInput(input)}</span>
        <span className={styles.toolMeta}>
          <StatusDot status={item.status} />
          {item.status === 'running' ? '执行中' : duration(item.durationMs)}
        </span>
        <ChevronRight size={14} className={clsx(styles.chevron, expanded && styles.chevronOpen)} />
      </button>
      {item.images && item.images.length > 0 && <Thumbnails images={item.images} />}
      {expanded && <div className={styles.toolBody}>{renderBody(item, input)}</div>}
    </div>
  )
}

function Thumbnails({ images }: { images: string[] }) {
  const [zoom, setZoom] = useState<string | null>(null)
  return (
    <div className={styles.thumbs}>
      {images.map((src, i) => (
        <button type="button" key={i} className={styles.thumb} onClick={() => setZoom(src)} title="点击放大">
          <img src={src} alt={`截图 ${i + 1}`} />
        </button>
      ))}
      {zoom && (
        <div className={styles.lightbox} onClick={() => setZoom(null)} role="presentation">
          <img src={zoom} alt="截图" />
        </div>
      )}
    </div>
  )
}

function Diff({ oldText, newText }: { oldText: string; newText: string }) {
  const oldLines = oldText.split('\n')
  const newLines = newText.split('\n')
  return (
    <div className={styles.diff}>
      {oldLines.map((line, i) => (
        <div key={`o${i}`} className={styles.del}>
          <span className={styles.lineNo}>{i + 1}</span>
          <span className={styles.sign}>-</span>
          <span>{line || ' '}</span>
        </div>
      ))}
      {newLines.map((line, i) => (
        <div key={`n${i}`} className={styles.add}>
          <span className={styles.lineNo}>{i + 1}</span>
          <span className={styles.sign}>+</span>
          <span>{line || ' '}</span>
        </div>
      ))}
    </div>
  )
}

function renderBody(item: ToolItem, input: Record<string, unknown>) {
  if (item.name === 'subagent') {
    return (
      <>
        <div className={styles.subPrompt}>{String(input.prompt ?? '')}</div>
        {item.children && item.children.length > 0 && <Children items={item.children} />}
        {item.result && <Markdown source={item.result.replace(/\n\n\[subagent session [^\]]+\]$/, '')} />}
      </>
    )
  }
  if (item.name === 'run_code') {
    return (
      <>
        <pre className={styles.output}>{String(input.code ?? '')}</pre>
        {item.children && item.children.length > 0 && <Children items={item.children} />}
        {item.result && <pre className={styles.output}>{truncate(item.result, 20_000)}</pre>}
      </>
    )
  }
  if (item.name === 'exit_plan_mode') return <Markdown source={String(input.plan ?? '')} />
  if (item.name === 'edit' && typeof input.old_string === 'string') {
    return (
      <>
        <Diff oldText={input.old_string} newText={String(input.new_string ?? '')} />
        {item.result && <div className={styles.resultLine}>{item.result}</div>}
      </>
    )
  }
  if (item.name === 'write' && typeof input.content === 'string') {
    return (
      <>
        <Diff oldText="" newText={truncate(input.content, 6000)} />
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

function Children({ items }: { items: TimelineItem[] }) {
  return (
    <div className={styles.subChildren}>
      {items.map((child) => {
        if (child.kind !== 'tool') return null
        const Icon = iconOf(child.name)
        return (
          <div key={child.id} className={styles.subChild}>
            <StatusDot status={child.status} />
            <Icon size={13} />
            {displayName(child.name)} <span className={styles.toolLabel}>{child.label}</span>
          </div>
        )
      })}
    </div>
  )
}

function summarizeInput(input: Record<string, unknown>): string {
  const first = Object.values(input).find((v) => typeof v === 'string')
  return typeof first === 'string' ? first.slice(0, 120) : ''
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}\n… (${text.length - max} more characters)` : text
}
