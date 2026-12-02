import type { EffortName, ModelSelectionView } from '@openharness/protocol'
import clsx from 'clsx'
import { Brain, Check, ChevronDown, KeyRound, Loader2, RefreshCw } from 'lucide-react'
import { Popover } from 'radix-ui'
import { useEffect, useState } from 'react'
import { useCurrentSession, useStore } from '../store.ts'
import styles from '../App.module.css'
import { openModelsDialog } from './ModelsDialog.tsx'

type Level = 'off' | EffortName
const LEVELS: Array<[Level, string]> = [
  ['off', '关'],
  ['low', '低'],
  ['high', '中'],
  ['max', '高'],
]

function k(n: number | undefined): string {
  if (!n) return ''
  return n >= 1_000_000 ? `${Math.round(n / 100_000) / 10}M` : `${Math.round(n / 1000)}k`
}

/** The model currently in effect: the session's, or the one the next new session will use. */
export function useSelection(): ModelSelectionView | undefined {
  const session = useCurrentSession()
  const next = useStore((s) => s.nextSession.model)
  const info = useStore((s) => s.info)
  if (session) {
    const { provider, model, effort } = session.status
    return { provider, model, thinking: effort !== 'off', effort: effort === 'off' ? 'high' : (effort as EffortName) }
  }
  return next ?? info?.selection
}

export function ModelPicker() {
  const selection = useSelection()
  const session = useCurrentSession()
  const providers = useStore((s) => s.providers)
  const lists = useStore((s) => s.modelLists)
  const { fetchModels, chooseModel } = useStore.getState()
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState<string>()
  const [custom, setCustom] = useState('')

  const provider = providers.find((p) => p.id === (active ?? selection?.provider))
  const list = provider ? lists[provider.id] : undefined
  const models = provider ? (list?.models.length ? list.models : provider.models) : []
  const current = providers.find((p) => p.id === selection?.provider)
  const currentModel = [...(current?.models ?? []), ...(lists[current?.id ?? '']?.models ?? [])].find((m) => m.id === selection?.model)

  useEffect(() => {
    if (open && provider?.hasKey && !list) void fetchModels(provider.id)
  }, [open, provider?.id, provider?.hasKey, list, fetchModels])
  useEffect(() => {
    if (!open) setActive(undefined)
  }, [open])

  if (!selection) return null
  const level: Level = selection.thinking ? selection.effort : 'off'
  const pick = (model: string) => {
    if (!provider) return
    void chooseModel({ ...selection, provider: provider.id, model, thinking: provider.thinking ? selection.thinking : false })
    setOpen(false)
  }
  const setLevel = (value: Level) => void chooseModel(value === 'off' ? { ...selection, thinking: false } : { ...selection, thinking: true, effort: value })

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" className={styles.modelButton} title={`${current?.name ?? selection.provider} · ${selection.model}`}>
          {currentModel?.name ?? selection.model}
          {level !== 'off' && <Brain size={12} className={styles.modelThinking} />}
          <ChevronDown size={12} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className={clsx('floating', styles.modelPicker)} side="top" align="end" sideOffset={8}>
          <div className={styles.modelColumns}>
            <div className={styles.providerList}>
              {providers.map((p) => (
                <button type="button" key={p.id} className={clsx('menuItem', styles.providerItem, p.id === provider?.id && styles.providerActive)} onClick={() => setActive(p.id)}>
                  <span className={clsx(styles.keyDot, p.hasKey && styles.keyDotOn)} />
                  <span className={styles.providerName}>{p.name}</span>
                  {p.id === selection.provider && <Check size={13} className="menuHint" />}
                </button>
              ))}
            </div>
            <div className={styles.modelList}>
              {provider && !provider.hasKey ? (
                <div className={styles.noKey}>
                  <KeyRound size={18} />
                  <p>还没有配置 {provider.name} 的 API Key</p>
                  <button
                    type="button"
                    className={styles.primaryButton}
                    onClick={() => {
                      setOpen(false)
                      openModelsDialog(provider.id)
                    }}
                  >
                    添加 Key
                  </button>
                </div>
              ) : (
                <>
                  <div className={styles.modelListHead}>
                    <span>{provider?.name}</span>
                    {provider && (
                      <button type="button" className={styles.iconButton} onClick={() => void fetchModels(provider.id, true)} title="刷新模型列表">
                        {list?.loading ? <Loader2 size={14} className={styles.spin} /> : <RefreshCw size={14} />}
                      </button>
                    )}
                  </div>
                  <div className={styles.modelScroll}>
                    {models.map((m) => (
                      <button type="button" key={m.id} className="menuItem" onClick={() => pick(m.id)} title={m.id}>
                        <span className={styles.pickerName}>
                          {m.name ?? m.id}
                          {m.name && <small>{m.id}</small>}
                        </span>
                        <span className="menuHint">{k(m.contextWindow)}</span>
                        {provider?.id === selection.provider && m.id === selection.model && <Check size={13} />}
                      </button>
                    ))}
                    {models.length === 0 && !list?.loading && <div className={styles.pickerEmpty}>{list?.error ?? '没有获取到模型列表，可以在下方直接输入模型 ID'}</div>}
                  </div>
                  <form
                    className={styles.customModel}
                    onSubmit={(e) => {
                      e.preventDefault()
                      if (custom.trim()) pick(custom.trim())
                      setCustom('')
                    }}
                  >
                    <input value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="输入模型 ID 后回车" />
                  </form>
                </>
              )}
            </div>
          </div>
          <div className={styles.thinkingRow}>
            <span>
              <Brain size={13} /> 思考
            </span>
            <div className={styles.segmented}>
              {LEVELS.map(([value, label]) => (
                <button
                  type="button"
                  key={value}
                  disabled={!current?.thinking && value !== 'off'}
                  className={clsx(styles.segment, level === value && styles.segmentActive)}
                  onClick={() => setLevel(value)}
                >
                  {label}
                </button>
              ))}
            </div>
            <button
              type="button"
              className={styles.linkButton}
              onClick={() => {
                setOpen(false)
                openModelsDialog()
              }}
            >
              管理密钥
            </button>
          </div>
          {session && <p className={styles.settingsHint}>从下一次请求起生效；换到别的服务商时，这一轮缓存不会命中。</p>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
