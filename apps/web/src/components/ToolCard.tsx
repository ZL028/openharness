import type { TimelineItem } from '@openharness/protocol'
import clsx from 'clsx'
import {
  AppWindow,
  Bot,
  Brain,
  CloudSun,
  LayoutList,
  ExternalLink,
  MapPin,
  Braces,
  Camera,
  ChevronRight,
  FilePen,
  FilePlus,
  FileText,
  Flag,
  FolderSearch,
  Globe,
  Keyboard,
  ListChecks,
  type LucideIcon,
  MessageCircleQuestion,
  MousePointerClick,
  Plug,
  Rocket,
  ScanSearch,
  Search,
  SquareTerminal,
  Telescope,
  Wrench,
} from 'lucide-react'
import { useState } from 'react'
import { Markdown } from './Markdown.tsx'
import styles from './Timeline.module.css'

export type ToolItem = Extract<TimelineItem, { kind: 'tool' }>

const SHELL_TOOLS = new Set(['powershell', 'bash'])
/** Read-only exploration; consecutive calls collapse into one "已探索" row. */
export const EXPLORE_TOOLS = new Set(['read', 'glob', 'grep'])

interface Description {
  icon: LucideIcon
  verb: string
  target: string
  meta?: string
  mono?: boolean
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** Last few path segments: enough to recognise the file, short enough for one line. */
export function shortPath(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts.length > 3 ? `…/${parts.slice(-3).join('/')}` : parts.join('/') || path
}

function lineCount(text: string): number {
  return text ? text.split('\n').length : 0
}

function firstLine(text: string, max = 140): string {
  const line = text.trim().split('\n')[0] ?? ''
  return line.length > max ? `${line.slice(0, max)}…` : line
}

const DESKTOP: Record<string, [LucideIcon, string]> = {
  desktop_windows: [AppWindow, '列出窗口'],
  desktop_inspect: [ScanSearch, '读取界面'],
  desktop_screenshot: [Camera, '截图'],
  desktop_click: [MousePointerClick, '点击'],
  desktop_type: [Keyboard, '输入'],
  desktop_key: [Keyboard, '按键'],
  desktop_launch: [Rocket, '启动程序'],
}

const BROWSER: Record<string, [LucideIcon, string]> = {
  browser_navigate: [Globe, '打开网页'],
  browser_snapshot: [ScanSearch, '读取页面'],
  browser_click: [MousePointerClick, '点击'],
  browser_type: [Keyboard, '输入'],
  browser_press_key: [Keyboard, '按键'],
  browser_take_screenshot: [Camera, '网页截图'],
  browser_close: [Globe, '关闭浏览器'],
}

export function describe(item: ToolItem): Description {
  const input = (item.input ?? {}) as Record<string, unknown>
  const name = item.name
  if (SHELL_TOOLS.has(name)) return { icon: SquareTerminal, verb: '运行', target: firstLine(str(input.command)), mono: true, ...(input.run_in_background ? { meta: '后台' } : {}) }
  if (name === 'read') return { icon: FileText, verb: '读取', target: shortPath(str(input.path) || str(input.file_path)) }
  if (name === 'write') return { icon: FilePlus, verb: '写入', target: shortPath(str(input.path) || str(input.file_path)), meta: `+${lineCount(str(input.content))}` }
  if (name === 'edit') {
    return { icon: FilePen, verb: '修改', target: shortPath(str(input.path) || str(input.file_path)), meta: `+${lineCount(str(input.new_string))} −${lineCount(str(input.old_string))}` }
  }
  if (name === 'glob') return { icon: FolderSearch, verb: '查找文件', target: str(input.pattern), mono: true }
  if (name === 'grep') return { icon: Search, verb: '搜索', target: str(input.pattern), mono: true }
  if (name === 'todo_write') {
    const todos = (input.todos as Array<{ status: string }> | undefined) ?? []
    return { icon: ListChecks, verb: '更新待办', target: `${todos.filter((t) => t.status === 'completed').length}/${todos.length} 已完成` }
  }
  if (name === 'ask_user_question') return { icon: MessageCircleQuestion, verb: '提问', target: '' }
  if (name === 'exit_plan_mode') return { icon: ListChecks, verb: '提交计划', target: '' }
  if (name === 'update_goal') return { icon: Flag, verb: '更新目标', target: str(input.status) }
  if (name === 'weather') return { icon: CloudSun, verb: '查天气', target: str(input.place) }
  if (name === 'web_search') return { icon: Search, verb: '搜索网页', target: str(input.query) }
  if (name === 'web_fetch') return { icon: Globe, verb: '阅读网页', target: str(input.url) }
  if (name === 'map_link') return { icon: MapPin, verb: '地图', target: input.kind === 'route' ? `${str(input.from)} → ${str(input.to)}` : str(input.query) }
  if (name === 'checklist') return { icon: ListChecks, verb: '加载清单', target: str(input.scenario) }
  if (name === 'present_options') return { icon: LayoutList, verb: '推荐方案', target: str(input.title) }
  if (name === 'memory_save') return { icon: Brain, verb: '记住', target: str(input.content) }
  if (name === 'memory_search') return { icon: Brain, verb: '回忆', target: str(input.query) }
  if (name === 'memory_forget') return { icon: Brain, verb: '忘记', target: `#${String(input.id ?? '')}` }
  if (name === 'subagent') return { icon: Bot, verb: str(input.type) === 'general' ? '子智能体' : '调研', target: firstLine(str(input.description) || str(input.prompt)) }
  if (name === 'run_code') return { icon: Braces, verb: '运行程序', target: item.children?.length ? `${item.children.length} 次工具调用` : '' }
  if (name.startsWith('job_')) return { icon: SquareTerminal, verb: name === 'job_kill' ? '停止后台任务' : name === 'job_list' ? '后台任务列表' : '读取后台输出', target: str(input.id) }
  const desktop = DESKTOP[name]
  if (desktop) return { icon: desktop[0], verb: desktop[1], target: item.label || str(input.window) || str(input.text) || str(input.name) }
  if (name.startsWith('mcp__')) {
    const [, server = '', tool = ''] = name.split('__')
    const browser = server === 'browser' ? BROWSER[tool] : undefined
    if (browser) return { icon: browser[0], verb: browser[1], target: str(input.url) || str(input.element) || str(input.text) || str(input.key) }
    return { icon: Plug, verb: `${server} · ${tool}`, target: item.label || firstLine(Object.values(input).map(str).find(Boolean) ?? '') }
  }
  return { icon: Wrench, verb: name, target: item.label }
}

function duration(ms: number | undefined): string {
  if (ms === undefined) return ''
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`
}

/** One activity line; expands into a detail panel. Errors start expanded. */
export function ActivityRow({ item, nested = false }: { item: ToolItem; nested?: boolean }) {
  const d = describe(item)
  const autoOpen = item.status === 'error' || item.name === 'exit_plan_mode' || (item.name === 'subagent' && item.status === 'running')
  const [open, setOpen] = useState<boolean | null>(null)
  const expanded = !nested && (open ?? autoOpen)
  const Icon = d.icon
  const hasDetail = !nested && item.name !== 'todo_write'
  return (
    <div className={clsx(styles.activity, item.status === 'error' && styles.activityError, nested && styles.activityNested)}>
      <button type="button" className={styles.activityLine} onClick={() => hasDetail && setOpen(!expanded)} aria-expanded={hasDetail ? expanded : undefined} disabled={!hasDetail}>
        <Icon size={14} className={styles.activityIcon} />
        <span className={clsx(styles.verb, item.status === 'running' && styles.shimmer)}>{d.verb}</span>
        {d.target && <span className={clsx(styles.target, d.mono && styles.mono)}>{d.target}</span>}
        <span className={styles.activityMeta}>
          {d.meta && <span className={d.meta.startsWith('+') ? styles.diffMeta : undefined}>{d.meta}</span>}
          {item.status === 'running' ? <span className={styles.spinner} /> : item.status === 'error' ? <span className={styles.failed}>失败</span> : <span>{duration(item.durationMs)}</span>}
        </span>
        {hasDetail && <ChevronRight size={13} className={clsx(styles.chevron, expanded && styles.chevronOpen)} />}
      </button>
      {!nested && item.images && item.images.length > 0 && <Thumbnails images={item.images} />}
      {!nested && item.name === 'present_options' && <OptionCards input={item.input} />}
      {!nested && item.name === 'map_link' && item.status === 'done' && item.result?.startsWith('http') && (
        <a className={styles.mapButton} href={item.result} target="_blank" rel="noreferrer">
          <MapPin size={13} /> 打开地图
        </a>
      )}
      {expanded && <div className={styles.detail}>{renderDetail(item)}</div>}
    </div>
  )
}

/** Consecutive read / glob / grep calls as a single summarised line. */
export function ExploreGroup({ tools }: { tools: ToolItem[] }) {
  const [open, setOpen] = useState(false)
  const reads = tools.filter((t) => t.name === 'read').length
  const searches = tools.length - reads
  const running = tools.some((t) => t.status === 'running')
  const failed = tools.some((t) => t.status === 'error')
  const parts = [reads ? `读取 ${reads} 个文件` : '', searches ? `搜索 ${searches} 次` : ''].filter(Boolean).join(' · ')
  const expanded = open || failed
  return (
    <div className={clsx(styles.activity, failed && styles.activityError)}>
      <button type="button" className={styles.activityLine} onClick={() => setOpen(!expanded)} aria-expanded={expanded}>
        <Telescope size={14} className={styles.activityIcon} />
        <span className={clsx(styles.verb, running && styles.shimmer)}>{running ? '探索中' : '已探索'}</span>
        <span className={styles.target}>{parts}</span>
        <span className={styles.activityMeta}>{running ? <span className={styles.spinner} /> : <span>{duration(tools.reduce((sum, t) => sum + (t.durationMs ?? 0), 0))}</span>}</span>
        <ChevronRight size={13} className={clsx(styles.chevron, expanded && styles.chevronOpen)} />
      </button>
      {expanded && (
        <div className={styles.subList}>
          {tools.map((tool) => (
            <ActivityRow key={tool.id} item={tool} />
          ))}
        </div>
      )}
    </div>
  )
}

interface OptionInput {
  name: string
  price?: string
  rating?: string
  address?: string
  highlights?: string[]
  drawbacks?: string[]
  url?: string
  mapUrl?: string
  source?: string
}

const amapSearch = (name: string, address?: string) => `https://uri.amap.com/search?${new URLSearchParams({ keyword: address ? `${name} ${address}` : name, src: 'openharness', callnative: '0' })}`

/**
 * Recommendations from present_options as a quiet list: name and price first, one line of context,
 * two key points; the rest (more points, caveats) behind 详情. Every option gets a map link.
 */
function OptionCards({ input }: { input: unknown }) {
  const options = ((input ?? {}) as { options?: OptionInput[] }).options ?? []
  const [open, setOpen] = useState<number | null>(null)
  if (!options.length) return null
  return (
    <div className={styles.options}>
      {options.map((o, i) => {
        const expanded = open === i
        const points = o.highlights ?? []
        const cons = o.drawbacks ?? []
        const more = points.length > 2 || cons.length > 0
        const meta = [o.rating, o.address].filter(Boolean).join(' · ')
        return (
          <div key={`${o.name}-${i}`} className={styles.option}>
            <span className={styles.optionIndex}>{i + 1}</span>
            <div className={styles.optionBody}>
              <div className={styles.optionHead}>
                <span className={styles.optionName}>{o.name}</span>
                {o.price && <span className={styles.optionPrice}>{o.price}</span>}
              </div>
              {meta && <div className={styles.optionMeta}>{meta}</div>}
              {points.length > 0 && <div className={styles.optionPoints}>{(expanded ? points : points.slice(0, 2)).join('　·　')}</div>}
              {expanded &&
                cons.map((c) => (
                  <div key={c} className={styles.optionCon}>
                    注意：{c}
                  </div>
                ))}
              <div className={styles.optionFoot}>
                {o.source && <span className={styles.optionSource}>{o.source}</span>}
                <span className={styles.optionSpacer} />
                {more && (
                  <button type="button" className={styles.optionLink} onClick={() => setOpen(expanded ? null : i)}>
                    {expanded ? '收起' : '详情'}
                  </button>
                )}
                {o.url && (
                  <a className={styles.optionLink} href={o.url} target="_blank" rel="noreferrer">
                    <ExternalLink size={12} /> 查看
                  </a>
                )}
                <a className={styles.optionLink} href={o.mapUrl ?? amapSearch(o.name, o.address)} target="_blank" rel="noreferrer">
                  <MapPin size={12} /> 地图
                </a>
              </div>
            </div>
          </div>
        )
      })}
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

function Diff({ path, oldText, newText }: { path: string; oldText: string; newText: string }) {
  const oldLines = oldText ? oldText.split('\n') : []
  const newLines = newText.split('\n')
  return (
    <div className={styles.panel}>
      <div className={styles.panelHead}>{path}</div>
      <div className={styles.diff}>
        {oldLines.map((line, i) => (
          <div key={`o${i}`} className={styles.del}>
            <span className={styles.lineNo}>{i + 1}</span>
            <span className={styles.sign}>−</span>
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
    </div>
  )
}

function Output({ text, head }: { text: string; head?: React.ReactNode }) {
  return (
    <div className={styles.panel}>
      {head && <div className={styles.panelHead}>{head}</div>}
      <pre className={styles.output}>{truncate(text, 20_000) || '（无输出）'}</pre>
    </div>
  )
}

function renderDetail(item: ToolItem) {
  const input = (item.input ?? {}) as Record<string, unknown>
  if (item.name === 'subagent') {
    return (
      <>
        <div className={styles.subPrompt}>{str(input.prompt)}</div>
        {item.children && item.children.length > 0 && <Children items={item.children} />}
        {item.result && (
          <div className={styles.report}>
            <Markdown source={item.result.replace(/\n\n\[subagent session [^\]]+\]$/, '')} />
          </div>
        )}
      </>
    )
  }
  if (item.name === 'run_code') {
    return (
      <>
        <Output head="程序" text={str(input.code)} />
        {item.children && item.children.length > 0 && <Children items={item.children} />}
        {item.result !== undefined && <Output head="结果" text={item.result} />}
      </>
    )
  }
  if (item.name === 'exit_plan_mode') {
    return (
      <div className={styles.report}>
        <Markdown source={str(input.plan)} />
      </div>
    )
  }
  if (item.name === 'edit' && typeof input.old_string === 'string') {
    return <Diff path={str(input.path) || str(input.file_path)} oldText={input.old_string} newText={str(input.new_string)} />
  }
  if (item.name === 'write' && typeof input.content === 'string') {
    return <Diff path={str(input.path) || str(input.file_path)} oldText="" newText={truncate(input.content, 6000)} />
  }
  if (SHELL_TOOLS.has(item.name)) {
    return (
      <div className={clsx(styles.panel, styles.terminalPanel)}>
        <pre className={styles.command}>
          <span className={styles.prompt}>$</span> {str(input.command)}
        </pre>
        <pre className={styles.output}>{truncate(item.result ?? item.output ?? '', 20_000) || (item.status === 'running' ? '…' : '（无输出）')}</pre>
      </div>
    )
  }
  return <Output text={item.result ?? (item.output || '…')} />
}

function Children({ items }: { items: TimelineItem[] }) {
  return (
    <div className={styles.subList}>
      {items.map((child) => (child.kind === 'tool' ? <ActivityRow key={child.id} item={child} nested /> : null))}
    </div>
  )
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}\n… (还有 ${text.length - max} 个字符)` : text
}
