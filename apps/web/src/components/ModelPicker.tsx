import type { EffortName, ModelInfoView, ModelSelectionView, ProviderView } from '@openharness/protocol'
import clsx from 'clsx'
import { Check, ChevronLeft, ChevronRight, ChevronDown, Loader2, Settings2 } from 'lucide-react'
import { Popover } from 'radix-ui'
import { useEffect, useMemo, useState } from 'react'
import { useCurrentSession, useStore } from '../store.ts'
import styles from '../App.module.css'
import { EffortSlider, levelLabel, type Level } from './EffortSlider.tsx'
import { openSettings } from './SettingsDialog.tsx'

const ORDER: EffortName[] = ['low', 'medium', 'high', 'max']

/** The model currently in effect: the session's, or the one the next new session will use. */
export function useSelection(): ModelSelectionView | undefined {
  const session = useCurrentSession()
  const next = useStore((s) => s.nextSession.model)
  const info = useStore((s) => s.info)
  if (session) {
    const { provider, model, effort, fast } = session.status
    return { provider, model, thinking: effort !== 'off', effort: effort === 'off' ? 'high' : (effort as EffortName), fast: !!fast }
  }
  // Older servers did not report a selection: fall back to the configured model.
  return next ?? info?.selection ?? (info ? { provider: 'deepseek', model: info.model, thinking: info.effort !== 'off', effort: 'high' } : undefined)
}

/** All known models of a provider: live list when loaded, else curated + user-added. */
function modelsOf(provider: ProviderView, lists: Record<string, { models: ModelInfoView[] }>): ModelInfoView[] {
  const live = lists[provider.id]?.models
  return live?.length ? live : provider.models
}

function levelsOf(model: ModelInfoView | undefined): Level[] {
  if (!model || model.efforts.length === 0) return []
  const efforts = ORDER.filter((e) => model.efforts.includes(e))
  return model.canDisable ? ['off', ...efforts] : efforts
}

/** Keeps the current level if the model supports it, otherwise the nearest one. */
function fitLevel(level: Level, levels: Level[]): Level {
  if (levels.length === 0 || levels.includes(level)) return level
  if (level === 'off') return levels[0]!
  const rank = ORDER.indexOf(level)
  return levels.filter((l) => l !== 'off').toSorted((a, b) => Math.abs(ORDER.indexOf(a as EffortName) - rank) - Math.abs(ORDER.indexOf(b as EffortName) - rank))[0] ?? levels[0]!
}

function toSelection(base: ModelSelectionView, provider: string, model: string, level: Level, fast: boolean): ModelSelectionView {
  return level === 'off' ? { ...base, provider, model, thinking: false, fast } : { ...base, provider, model, thinking: true, effort: level, fast }
}

export function ModelPicker() {
  const selection = useSelection()
  const session = useCurrentSession()
  const providers = useStore((s) => s.providers)
  const lists = useStore((s) => s.modelLists)
  const { fetchModels, chooseModel } = useStore.getState()
  const [open, setOpen] = useState(false)
  const [page, setPage] = useState<'main' | 'models'>('main')
  const [toast, setToast] = useState<string>()

  const configured = providers.filter((p) => p.hasKey)
  const provider = providers.find((p) => p.id === selection?.provider)
  const model = useMemo((): ModelInfoView | undefined => {
    if (!provider || !selection) return undefined
    const known = modelsOf(provider, lists).find((m) => m.id === selection.model)
    // Unknown IDs (typed in, not listed): assume adjustable reasoning when the provider has it.
    return known ?? { id: selection.model, efforts: provider.thinking ? ['low', 'medium', 'high'] : [], canDisable: provider.thinking, fast: false }
  }, [provider, selection, lists])
  const levels = levelsOf(model)
  const level: Level = selection?.thinking ? selection.effort : 'off'
  const shown = fitLevel(level, levels)

  useEffect(() => {
    if (!open) return
    for (const p of configured) if (!lists[p.id]) void fetchModels(p.id)
  }, [open, configured, lists, fetchModels])
  useEffect(() => {
    if (!open) setPage('main')
  }, [open])

  // Alt+, / Alt+. step the reasoning level, like Codex.
  useEffect(() => {
    if (!selection || levels.length < 2) return
    const onKey = (event: KeyboardEvent) => {
      if (!event.altKey || (event.code !== 'Comma' && event.code !== 'Period')) return
      event.preventDefault()
      const i = levels.indexOf(shown) + (event.code === 'Period' ? 1 : -1)
      const next = levels[Math.min(levels.length - 1, Math.max(0, i))]!
      if (next === shown) return
      void chooseModel(toSelection(selection, selection.provider, selection.model, next, !!selection.fast))
      setToast(`推理等级：${levelLabel(next, levels)}`)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selection, levels, shown, chooseModel])
  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(undefined), 1400)
    return () => clearTimeout(timer)
  }, [toast])

  if (!selection) return null
  const name = model?.name ?? selection.model

  const pick = (p: ProviderView, m: ModelInfoView) => {
    const next = levelsOf(m)
    void chooseModel(toSelection(selection, p.id, m.id, next.length ? fitLevel(level === 'off' && !m.canDisable ? 'high' : level, next) : 'off', !!selection.fast && m.fast))
    setPage('main')
  }

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" className={styles.modelButton} title={`${provider?.name ?? selection.provider} · ${selection.model}`}>
          <span className={styles.modelButtonName}>{name}</span>
          {levels.length > 1 && <span className={styles.modelButtonLevel}>{levelLabel(shown, levels)}</span>}
          {selection.fast && model?.fast && <span className={styles.modelButtonLevel}>快速</span>}
          <ChevronDown size={12} />
        </button>
      </Popover.Trigger>
      {toast && <span className={styles.toast}>{toast}</span>}
      <Popover.Portal>
        <Popover.Content className={clsx('floating', styles.modelPanel)} side="top" align="end" sideOffset={10}>
          <div className={styles.pages} data-page={page}>
            <div className={styles.page}>
              <button type="button" className={styles.panelRow} onClick={() => setPage('models')}>
                <span>模型</span>
                <span className={styles.panelValue}>{name}</span>
                <ChevronRight size={15} className={styles.panelChevron} />
              </button>
              <div className={styles.panelDivider} />
              <div className={styles.panelBlock}>
                <div className={styles.panelRowStatic}>
                  <span>推理等级</span>
                  <span className={styles.panelValue}>{levels.length ? levelLabel(shown, levels) : '不支持调节'}</span>
                </div>
                {levels.length > 1 && <EffortSlider levels={levels} value={shown} onChange={(next) => void chooseModel(toSelection(selection, selection.provider, selection.model, next, !!selection.fast))} />}
              </div>
              {model?.fast && (
                <>
                  <div className={styles.panelDivider} />
                  <div className={styles.panelRowStatic}>
                    <span className={styles.panelLabel}>
                      快速模式
                      <small>同一模型，推理更快，价格更高</small>
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={!!selection.fast}
                      className={clsx(styles.switch, selection.fast && styles.switchOn)}
                      onClick={() => void chooseModel({ ...selection, fast: !selection.fast })}
                    >
                      <span />
                    </button>
                  </div>
                </>
              )}
              {session && <p className={styles.panelNote}>从下一次请求起生效</p>}
            </div>
            <div className={styles.page}>
              <div className={styles.pageHead}>
                <button type="button" className={styles.backButton} onClick={() => setPage('main')}>
                  <ChevronLeft size={16} /> 返回
                </button>
                <span>选择模型</span>
              </div>
              <div className={styles.pageScroll}>
                {configured.length === 0 && <div className={styles.pickerEmpty}>还没有配置任何模型服务商</div>}
                {configured.map((p) => (
                  <section key={p.id}>
                    <div className={styles.groupHead}>
                      {p.name}
                      {lists[p.id]?.loading && <Loader2 size={12} className={styles.spin} />}
                    </div>
                    {modelsOf(p, lists).map((m) => (
                      <button type="button" key={m.id} className={styles.modelRow} onClick={() => pick(p, m)} title={m.id}>
                        <span className={styles.pickerName}>
                          {m.name ?? m.id}
                          {m.name && <small>{m.id}</small>}
                        </span>
                        {p.id === selection.provider && m.id === selection.model && <Check size={15} className={styles.check} />}
                      </button>
                    ))}
                    {lists[p.id]?.error && <div className={styles.pickerError}>{lists[p.id]!.error}</div>}
                  </section>
                ))}
              </div>
              <button
                type="button"
                className={styles.manageRow}
                onClick={() => {
                  setOpen(false)
                  openSettings('models')
                }}
              >
                <Settings2 size={14} /> 添加或管理模型…
              </button>
            </div>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
