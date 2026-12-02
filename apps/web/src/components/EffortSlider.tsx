import type { EffortName } from '@openharness/protocol'
import clsx from 'clsx'
import { useRef } from 'react'
import styles from '../App.module.css'

export type Level = 'off' | EffortName

const LABELS: Record<Level, string> = { off: '关', low: '低', medium: '中', high: '高', max: '极高' }

/** Display name of a level; a model with a single on-level just shows "开". */
export function levelLabel(level: Level, levels: readonly Level[]): string {
  if (level !== 'off' && levels.filter((l) => l !== 'off').length === 1) return '开'
  return LABELS[level]
}

/**
 * Discrete slider over the levels the current model supports (and only those). Drag, click a
 * stop, or use the arrow keys.
 */
export function EffortSlider({ levels, value, onChange }: { levels: Level[]; value: Level; onChange: (level: Level) => void }) {
  const track = useRef<HTMLDivElement>(null)
  const index = Math.max(0, levels.indexOf(value))
  const ratio = levels.length > 1 ? index / (levels.length - 1) : 0

  const fromPointer = (clientX: number) => {
    const rect = track.current?.getBoundingClientRect()
    if (!rect || levels.length < 2) return
    const position = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width))
    const next = levels[Math.round(position * (levels.length - 1))]!
    if (next !== value) onChange(next)
  }

  return (
    <div className={styles.slider}>
      <div
        ref={track}
        className={styles.sliderTrack}
        role="slider"
        tabIndex={0}
        aria-label="推理等级"
        aria-valuemin={0}
        aria-valuemax={levels.length - 1}
        aria-valuenow={index}
        aria-valuetext={levelLabel(value, levels)}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          fromPointer(e.clientX)
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) fromPointer(e.clientX)
        }}
        onKeyDown={(e) => {
          const step = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0
          if (!step) return
          e.preventDefault()
          const next = levels[Math.min(levels.length - 1, Math.max(0, index + step))]!
          if (next !== value) onChange(next)
        }}
      >
        <div className={styles.sliderFill} style={{ width: `${ratio * 100}%` }} />
        {levels.map((level, i) => (
          <span key={level} className={clsx(styles.sliderStop, i <= index && styles.sliderStopOn)} style={{ left: `${(i / Math.max(1, levels.length - 1)) * 100}%` }} />
        ))}
        <span className={styles.sliderThumb} style={{ left: `${ratio * 100}%` }} />
      </div>
      <div className={styles.sliderLabels}>
        {levels.map((level, i) => (
          <button
            type="button"
            key={level}
            tabIndex={-1}
            className={clsx(styles.sliderLabel, level === value && styles.sliderLabelOn)}
            style={{ left: `${(i / Math.max(1, levels.length - 1)) * 100}%` }}
            onClick={() => onChange(level)}
          >
            {levelLabel(level, levels)}
          </button>
        ))}
      </div>
    </div>
  )
}
