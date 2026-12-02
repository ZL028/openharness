import clsx from 'clsx'
import { Tooltip } from 'radix-ui'
import styles from '../App.module.css'

function k(n: number): string {
  return n >= 1000 ? `${Math.round(n / 1000)}k` : String(n)
}

/**
 * How full the context is relative to the auto-compaction threshold. Turns amber near the
 * threshold and spins while compacting; there is no manual button (`/compact` still works).
 */
export function ContextRing({ used, limit, compacting }: { used: number; limit: number; compacting: boolean }) {
  const ratio = limit > 0 ? Math.min(1, used / limit) : 0
  const r = 7
  const c = 2 * Math.PI * r
  const tone = ratio >= 0.85 ? styles.ringHot : ratio >= 0.6 ? styles.ringWarm : undefined
  return (
    <Tooltip.Provider delayDuration={150}>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>
          <span className={clsx(styles.ring, tone, compacting && styles.ringSpin)} aria-label={`上下文 ${Math.round(ratio * 100)}%`}>
            <svg viewBox="0 0 18 18" width="18" height="18">
              <circle cx="9" cy="9" r={r} className={styles.ringTrack} />
              <circle
                cx="9"
                cy="9"
                r={r}
                className={styles.ringValue}
                strokeDasharray={compacting ? `${c * 0.3} ${c}` : `${c * Math.max(ratio, 0.02)} ${c}`}
                transform="rotate(-90 9 9)"
              />
            </svg>
          </span>
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content className={clsx('floating', styles.tooltip)} side="top" sideOffset={8}>
            {compacting ? (
              '正在压缩上下文…'
            ) : (
              <>
                <strong>上下文 {Math.round(ratio * 100)}%</strong>
                <span>
                  已用 {k(used)} / {k(limit)} tokens，到达后自动压缩
                </span>
              </>
            )}
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  )
}
