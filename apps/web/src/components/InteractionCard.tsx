import type { InteractionRequest, InteractionResponse } from '@openharness/protocol'
import { useState } from 'react'
import styles from './InteractionCard.module.css'
import { Markdown } from './Markdown.tsx'

export function InteractionCard({ request, onRespond }: { request: InteractionRequest; onRespond: (response: InteractionResponse) => void }) {
  switch (request.kind) {
    case 'approval':
      return <Approval request={request} onRespond={onRespond} />
    case 'plan':
      return <PlanReview request={request} onRespond={onRespond} />
    case 'questions':
      return <Questions request={request} onRespond={onRespond} />
  }
}

function Approval({ request, onRespond }: { request: Extract<InteractionRequest, { kind: 'approval' }>; onRespond: (r: InteractionResponse) => void }) {
  const [feedback, setFeedback] = useState('')
  return (
    <div id={`req-${request.requestId}`} className={styles.card} data-kind="approval">
      <div className={styles.title}>需要你的确认 · {request.tool}</div>
      <pre className={styles.target}>{request.target}</pre>
      <div className={styles.reason}>原因：this action {request.reason}</div>
      <input className={styles.input} placeholder="拒绝理由（可选，会反馈给模型）" value={feedback} onChange={(e) => setFeedback(e.target.value)} />
      <div className={styles.actions}>
        <button type="button" className={styles.primary} onClick={() => onRespond({ kind: 'approval', decision: 'allow_once' })}>
          允许一次
        </button>
        {request.rememberable && (
          <button type="button" className={styles.secondary} onClick={() => onRespond({ kind: 'approval', decision: 'allow_always' })}>
            本会话内始终允许
          </button>
        )}
        <button type="button" className={styles.danger} onClick={() => onRespond({ kind: 'approval', decision: 'reject', ...(feedback.trim() ? { feedback: feedback.trim() } : {}) })}>
          拒绝
        </button>
      </div>
    </div>
  )
}

function PlanReview({ request, onRespond }: { request: Extract<InteractionRequest, { kind: 'plan' }>; onRespond: (r: InteractionResponse) => void }) {
  const [feedback, setFeedback] = useState('')
  return (
    <div id={`req-${request.requestId}`} className={styles.card} data-kind="plan">
      <div className={styles.title}>计划待批准</div>
      <div className={styles.plan}>
        <Markdown source={request.plan} />
      </div>
      <textarea className={styles.input} rows={2} placeholder="修改意见（选“继续完善”时发给模型）" value={feedback} onChange={(e) => setFeedback(e.target.value)} />
      <div className={styles.actions}>
        <button type="button" className={styles.primary} onClick={() => onRespond({ kind: 'plan', approved: true })}>
          批准并开始执行
        </button>
        <button type="button" className={styles.secondary} onClick={() => onRespond({ kind: 'plan', approved: false, ...(feedback.trim() ? { feedback: feedback.trim() } : {}) })}>
          继续完善
        </button>
      </div>
    </div>
  )
}

function Questions({ request, onRespond }: { request: Extract<InteractionRequest, { kind: 'questions' }>; onRespond: (r: InteractionResponse) => void }) {
  const [answers, setAnswers] = useState<string[]>(() => request.questions.map(() => ''))
  const update = (index: number, value: string) => setAnswers((prev) => prev.map((a, i) => (i === index ? value : a)))
  return (
    <div id={`req-${request.requestId}`} className={styles.card} data-kind="questions">
      <div className={styles.title}>模型想问你</div>
      {request.questions.map((q, i) => (
        <div key={q.question} className={styles.question}>
          <div className={styles.questionText}>{q.question}</div>
          {q.options && (
            <div className={styles.options}>
              {q.options.map((option) => (
                <button type="button" key={option} className={answers[i] === option ? styles.optionActive : styles.option} onClick={() => update(i, option)}>
                  {option}
                </button>
              ))}
            </div>
          )}
          <input className={styles.input} placeholder="或输入你的回答" value={q.options?.includes(answers[i] ?? '') ? '' : answers[i]} onChange={(e) => update(i, e.target.value)} />
        </div>
      ))}
      <div className={styles.actions}>
        <button type="button" className={styles.primary} disabled={answers.some((a) => !a.trim())} onClick={() => onRespond({ kind: 'questions', answers })}>
          提交回答
        </button>
      </div>
    </div>
  )
}
