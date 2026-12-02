import type { InteractionRequest, InteractionResponse } from '@openharness/protocol'
import clsx from 'clsx'
import { FilePen, ListTodo, LocateFixed, Monitor, Plug, ShieldAlert, SquareTerminal, MessageCircleQuestion } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useState } from 'react'
import styles from './InteractionCard.module.css'
import { Markdown } from './Markdown.tsx'

type Approval = Extract<InteractionRequest, { kind: 'approval' }>

const DANGER: Array<[RegExp, string]> = [
  [/recursive or forced delete|recursive delete|recursive directory delete/, '递归删除文件或目录'],
  [/disk formatting/, '格式化或分区磁盘'],
  [/raw disk write/, '直接写入磁盘'],
  [/shutdown/, '关机或重启'],
  [/force push/, '强制推送 git'],
  [/reset --hard/, '丢弃未提交的修改'],
  [/git clean/, '删除未跟踪的文件'],
  [/pipes downloaded code/, '下载并直接执行代码'],
  [/Invoke-Expression/, '执行动态生成的代码'],
  [/registry/, '修改注册表'],
  [/execution policy/, '修改 PowerShell 执行策略'],
  [/chmod/, '递归放开全部权限'],
  [/fork bomb/, 'fork 炸弹'],
]

/** The gate's reasons are written for the model (English); show them to people in Chinese. */
const RISK: Record<string, string> = { payment: '付款 / 下单', trade: '证券交易', transfer: '转账', message: '以你的名义发送', account: '修改账号设置', delete: '不可恢复的删除', other: '敏感操作' }

/** Approvals that stay red and are never remembered: money, speaking for the user, irreversible steps. */
export const isSensitiveReason = (reason: string) => /^(is a high-risk|is a sensitive action|may pay, order)/.test(reason)

export function reasonText(reason: string): string {
  const sensitive = /^is a sensitive action \((\w+)\): ([\s\S]+)$/.exec(reason)
  if (sensitive) return `需要你确认的${RISK[sensitive[1]!] ?? '敏感操作'}：${sensitive[2]}`
  const pay = /^may pay, order, transfer or send on the user's behalf \(([\s\S]+)\)$/.exec(reason)
  if (pay) return `这一步可能涉及付款、下单、转账或代你发送：${pay[1]}`
  const high = /^is a high-risk command \((.+)\)$/.exec(reason)
  if (high) return `高风险操作：${DANGER.find(([p]) => p.test(high[1]!))?.[1] ?? high[1]}`
  if (reason === 'runs a command that may change the system') return '这条命令可能修改系统'
  if (reason === 'writes a file while the session is read-only') return '当前是只读模式，这一步要写入文件'
  const outside = /^writes outside the workspace: (.+)$/.exec(reason)
  if (outside) return `要写入工作区以外的位置：${outside[1]}`
  const desktop = /^controls the desktop \((.+)\)$/.exec(reason)
  if (desktop) return `要操作桌面（${desktop[1]}）`
  const mcp = /^calls MCP tool (\S+) on server (\S+)/.exec(reason)
  if (mcp) return `要调用 ${mcp[2]} 的工具 ${mcp[1]}，可能产生副作用`
  return reason
}

function approvalTitle(request: Approval): [typeof SquareTerminal, string] {
  if (request.tool === 'powershell' || request.tool === 'bash') return [SquareTerminal, '运行命令']
  if (request.tool === 'write' || request.tool === 'edit') return [FilePen, '修改文件']
  if (request.tool.startsWith('desktop_')) return [Monitor, '操作桌面']
  if (request.tool === 'confirm_action') return [ShieldAlert, '确认敏感操作']
  if (request.tool.startsWith('mcp__')) return [Plug, `调用 ${request.tool.split('__')[1]} 工具`]
  return [ShieldAlert, request.tool]
}

/**
 * The first pending request of the session, as a sheet that rises above the composer.
 * Approvals answer with Y / A / N when focus is not in a text field.
 */
export function ActionSheet({ requests, onRespond }: { requests: InteractionRequest[]; onRespond: (requestId: string, response: InteractionResponse) => void }) {
  const request = requests[0]
  return (
    <AnimatePresence initial={false}>
      {request && (
        <motion.div
          key={request.requestId}
          className={styles.sheet}
          data-kind={request.kind}
          initial={{ opacity: 0, y: 16, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 10, scale: 0.98 }}
          transition={{ type: 'spring', stiffness: 460, damping: 36 }}
        >
          {request.kind === 'approval' && <ApprovalSheet request={request} onRespond={(r) => onRespond(request.requestId, r)} />}
          {request.kind === 'plan' && <PlanSheet request={request} onRespond={(r) => onRespond(request.requestId, r)} />}
          {request.kind === 'questions' && <QuestionsSheet request={request} onRespond={(r) => onRespond(request.requestId, r)} />}
          {request.kind === 'location' && <LocationSheet request={request} onRespond={(r) => onRespond(request.requestId, r)} />}
          {requests.length > 1 && <div className={styles.more}>还有 {requests.length - 1} 项等待处理</div>}
        </motion.div>
      )}
    </AnimatePresence>
  )
}

function ApprovalSheet({ request, onRespond }: { request: Approval; onRespond: (r: InteractionResponse) => void }) {
  const [feedback, setFeedback] = useState('')
  const [explain, setExplain] = useState(false)
  const [Icon, title] = approvalTitle(request)
  const reject = () => onRespond({ kind: 'approval', decision: 'reject', ...(feedback.trim() ? { feedback: feedback.trim() } : {}) })

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return
      if (event.ctrlKey || event.metaKey || event.altKey) return
      const key = event.key.toLowerCase()
      if (key === 'y') onRespond({ kind: 'approval', decision: 'allow_once' })
      else if (key === 'a' && request.rememberable) onRespond({ kind: 'approval', decision: 'allow_always' })
      else if (key === 'n') reject()
      else return
      event.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  return (
    <>
      <div className={styles.head}>
        <span className={clsx(styles.badge, isSensitiveReason(request.reason) && styles.badgeDanger)}>
          <Icon size={15} />
        </span>
        <div className={styles.headText}>
          <div className={styles.title}>{title}</div>
          <div className={styles.reason}>{reasonText(request.reason)}</div>
        </div>
      </div>
      <pre className={styles.target}>{request.target}</pre>
      {explain && <input className={styles.input} autoFocus placeholder="告诉模型为什么拒绝（可选）" value={feedback} onChange={(e) => setFeedback(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && reject()} />}
      <div className={styles.actions}>
        {!explain && (
          <button type="button" className={styles.link} onClick={() => setExplain(true)}>
            附理由拒绝
          </button>
        )}
        <span className={styles.spacer} />
        <button type="button" className={styles.secondary} onClick={reject}>
          拒绝 <kbd>N</kbd>
        </button>
        {request.rememberable && (
          <button type="button" className={styles.secondary} onClick={() => onRespond({ kind: 'approval', decision: 'allow_always' })}>
            本会话始终允许 <kbd>A</kbd>
          </button>
        )}
        <button type="button" className={styles.primary} onClick={() => onRespond({ kind: 'approval', decision: 'allow_once' })}>
          允许 <kbd>Y</kbd>
        </button>
      </div>
    </>
  )
}

/** Device location for the assistant: asked every time, answered by the browser's geolocation (WGS-84). */
function LocationSheet({ request, onRespond }: { request: Extract<InteractionRequest, { kind: 'location' }>; onRespond: (r: InteractionResponse) => void }) {
  const [locating, setLocating] = useState(false)
  const decline = (error?: string) => onRespond({ kind: 'location', position: null, ...(error ? { error } : {}) })
  const allow = () => {
    if (!('geolocation' in navigator)) return decline('geolocation unavailable')
    setLocating(true)
    navigator.geolocation.getCurrentPosition(
      (p) => onRespond({ kind: 'location', position: { latitude: p.coords.latitude, longitude: p.coords.longitude, accuracy: p.coords.accuracy } }),
      (e) => decline(e.message || `error ${e.code}`),
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000 },
    )
  }
  return (
    <>
      <div className={styles.head}>
        <span className={styles.badge}>
          <LocateFixed size={15} />
        </span>
        <div className={styles.headText}>
          <div className={styles.title}>获取你的位置</div>
          <div className={styles.reason}>{request.reason}。只用于这一次，不会记进长期记忆；不允许时会改用 IP 粗略估算城市。</div>
        </div>
      </div>
      <div className={styles.actions}>
        <span className={styles.spacer} />
        <button type="button" className={styles.secondary} disabled={locating} onClick={() => decline()}>
          不允许
        </button>
        <button type="button" className={styles.primary} disabled={locating} onClick={allow}>
          {locating ? '正在定位…' : '允许这一次'}
        </button>
      </div>
    </>
  )
}

function PlanSheet({ request, onRespond }: { request: Extract<InteractionRequest, { kind: 'plan' }>; onRespond: (r: InteractionResponse) => void }) {
  const [feedback, setFeedback] = useState('')
  return (
    <>
      <div className={styles.head}>
        <span className={styles.badge}>
          <ListTodo size={15} />
        </span>
        <div className={styles.headText}>
          <div className={styles.title}>计划待批准</div>
          <div className={styles.reason}>批准后模型才会开始修改；也可以写下意见让它继续完善</div>
        </div>
      </div>
      <div className={styles.plan}>
        <Markdown source={request.plan} />
      </div>
      <textarea className={styles.input} rows={2} placeholder="修改意见（选“继续完善”时发给模型）" value={feedback} onChange={(e) => setFeedback(e.target.value)} />
      <div className={styles.actions}>
        <span className={styles.spacer} />
        <button type="button" className={styles.secondary} onClick={() => onRespond({ kind: 'plan', approved: false, ...(feedback.trim() ? { feedback: feedback.trim() } : {}) })}>
          继续完善
        </button>
        <button type="button" className={styles.primary} onClick={() => onRespond({ kind: 'plan', approved: true })}>
          批准并执行
        </button>
      </div>
    </>
  )
}

function QuestionsSheet({ request, onRespond }: { request: Extract<InteractionRequest, { kind: 'questions' }>; onRespond: (r: InteractionResponse) => void }) {
  const [answers, setAnswers] = useState<string[]>(() => request.questions.map(() => ''))
  const update = (index: number, value: string) => setAnswers((prev) => prev.map((a, i) => (i === index ? value : a)))
  return (
    <>
      <div className={styles.head}>
        <span className={styles.badge}>
          <MessageCircleQuestion size={15} />
        </span>
        <div className={styles.headText}>
          <div className={styles.title}>模型想问你</div>
        </div>
      </div>
      {request.questions.map((q, i) => (
        <div key={q.question} className={styles.question}>
          <div className={styles.questionText}>{q.question}</div>
          {q.options && (
            <div className={styles.options}>
              {q.options.map((option) => (
                <button type="button" key={option} className={clsx(styles.option, answers[i] === option && styles.optionOn)} onClick={() => update(i, option)}>
                  {option}
                </button>
              ))}
            </div>
          )}
          <input className={styles.input} placeholder={q.options ? '或输入你的回答' : '输入你的回答'} value={q.options?.includes(answers[i] ?? '') ? '' : answers[i]} onChange={(e) => update(i, e.target.value)} />
        </div>
      ))}
      <div className={styles.actions}>
        <span className={styles.spacer} />
        <button type="button" className={styles.primary} disabled={answers.some((a) => !a.trim())} onClick={() => onRespond({ kind: 'questions', answers })}>
          提交回答
        </button>
      </div>
    </>
  )
}
