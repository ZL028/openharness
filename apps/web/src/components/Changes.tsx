import type { CheckpointView, GitChangesView } from '@openharness/protocol'
import clsx from 'clsx'
import { ChevronRight, RotateCcw } from 'lucide-react'
import { useEffect, useState } from 'react'
import { callRpc } from '../store.ts'
import styles from '../App.module.css'

const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
const join = (root: string, rel: string) => `${root.replace(/[\\/]+$/, '')}/${rel}`

const STATUS: Record<string, string> = { M: '修改', A: '新增', D: '删除', R: '重命名', '??': '未跟踪', U: '冲突' }

/**
 * The 改动 tab: per-turn checkpoints (undo everything since a turn) and the folder's git changes with
 * per-file diffs; files changed by the agent's file tools can be reverted one by one.
 */
export function Changes({ sessionId, cwd, running, turns }: { sessionId: string; cwd: string; running: boolean; turns: number }) {
  const [checkpoints, setCheckpoints] = useState<CheckpointView[]>([])
  const [git, setGit] = useState<GitChangesView>()
  const [open, setOpen] = useState<string>()
  const [diff, setDiff] = useState<string>()
  const [confirm, setConfirm] = useState<string>()
  const [message, setMessage] = useState<string>()

  const load = () => {
    void callRpc('session/checkpoints', { sessionId }).then(setCheckpoints).catch(() => setCheckpoints([]))
    void callRpc('session/changes', { sessionId }).then(setGit).catch(() => setGit({ repo: false, files: [] }))
  }
  useEffect(() => {
    if (!running) load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, running, turns])

  useEffect(() => {
    setDiff(undefined)
    if (open) void callRpc('session/changes', { sessionId, path: open }).then((r) => setDiff(r.diff ?? '')).catch(() => setDiff(''))
  }, [open, sessionId])

  const tracked = new Set(checkpoints.flatMap((c) => c.files.map((f) => norm(f.path))))
  const restore = (key: string, params: { turn?: number; path?: string }) => {
    if (confirm !== key) return setConfirm(key)
    setConfirm(undefined)
    void callRpc('session/restore', { sessionId, ...params })
      .then((r) => {
        setMessage(r.restored.length ? `已恢复 ${r.restored.length} 个文件${r.skipped.length ? `，${r.skipped.length} 个过大无法恢复` : ''}` : '没有需要恢复的文件')
        load()
      })
      .catch((e: unknown) => setMessage(e instanceof Error ? e.message : String(e)))
  }
  const rel = (path: string) => (norm(path).startsWith(norm(cwd)) ? path.slice(cwd.length).replace(/^[\\/]/, '') : path)

  return (
    <div className={styles.changes}>
      {message && <div className={styles.changesMessage}>{message}</div>}
      <div className={styles.changesTitle}>按轮次撤销</div>
      {checkpoints.length === 0 ? (
        <div className={styles.panelEmpty}>模型用文件工具修改文件前会自动存档，可以一键回到某一轮之前。命令行里改的文件不在其中。</div>
      ) : (
        checkpoints.toReversed().map((c) => (
          <div key={c.turn} className={styles.checkpoint}>
            <div className={styles.checkpointHead}>
              <span>
                第 {c.turn} 轮 · {c.files.length} 个文件
              </span>
              <button type="button" className={clsx(styles.changesButton, confirm === `t${c.turn}` && styles.changesDanger)} disabled={running} onClick={() => restore(`t${c.turn}`, { turn: c.turn })} onBlur={() => setConfirm(undefined)}>
                <RotateCcw size={12} /> {confirm === `t${c.turn}` ? '确认撤销' : '撤销本轮及之后'}
              </button>
            </div>
            {c.files.map((f) => (
              <div key={f.path} className={styles.checkpointFile} title={f.path}>
                {f.existed ? '' : '新建 · '}
                {rel(f.path)}
              </div>
            ))}
          </div>
        ))
      )}
      <div className={styles.changesTitle}>Git 改动</div>
      {!git ? (
        <div className={styles.panelEmpty}>加载中…</div>
      ) : !git.repo ? (
        <div className={styles.panelEmpty}>这个文件夹不是 git 仓库。</div>
      ) : git.files.length === 0 ? (
        <div className={styles.panelEmpty}>没有未提交的改动。</div>
      ) : (
        git.files.map((f) => {
          const abs = join(git.root ?? cwd, f.path)
          const key = `f${f.path}`
          return (
            <div key={f.path} className={styles.gitFile}>
              <div className={styles.gitFileHead}>
                <button type="button" className={styles.gitFileName} onClick={() => setOpen(open === f.path ? undefined : f.path)}>
                  <ChevronRight size={12} className={clsx(styles.chevron, open === f.path && styles.chevronOpen)} />
                  <span className={styles.gitStatus} data-status={f.status}>
                    {STATUS[f.status] ?? f.status}
                  </span>
                  {f.path}
                </button>
                {tracked.has(norm(abs)) && (
                  <button type="button" className={clsx(styles.changesButton, confirm === key && styles.changesDanger)} disabled={running} onClick={() => restore(key, { path: abs })} onBlur={() => setConfirm(undefined)} title="恢复到模型第一次修改它之前">
                    <RotateCcw size={12} /> {confirm === key ? '确认' : '撤回'}
                  </button>
                )}
              </div>
              {open === f.path && (
                <pre className={styles.gitDiff}>
                  {diff === undefined
                    ? '加载中…'
                    : diff
                        .split('\n')
                        .filter((l) => !/^(diff --git|index |--- |\+\+\+ )/.test(l))
                        .map((l, i) => (
                          <span key={i} className={l.startsWith('+') ? styles.diffAdd : l.startsWith('-') ? styles.diffDel : l.startsWith('@@') ? styles.diffHunk : undefined}>
                            {l}
                            {'\n'}
                          </span>
                        ))}
                </pre>
              )}
            </div>
          )
        })
      )}
    </div>
  )
}
