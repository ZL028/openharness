import type { ProtocolName } from '@openharness/protocol'
import clsx from 'clsx'
import { ExternalLink, Plus, Trash2, X } from 'lucide-react'
import { Dialog } from 'radix-ui'
import { useEffect, useState } from 'react'
import { create } from 'zustand'
import { useStore } from '../store.ts'
import styles from '../App.module.css'

const useDialog = create<{ open: boolean; provider: string | undefined }>(() => ({ open: false, provider: undefined }))

export function openModelsDialog(provider?: string): void {
  useDialog.setState({ open: true, provider })
}

const PROTOCOLS: Array<[ProtocolName, string]> = [
  ['openai-chat', 'OpenAI 兼容（Chat Completions）'],
  ['anthropic', 'Anthropic Messages'],
  ['openai-responses', 'OpenAI Responses'],
  ['gemini', 'Google Gemini'],
]

/** API keys and endpoints. Keys go to the local server only; it never sends them back (only a masked hint). */
export function ModelsDialog() {
  const { open, provider: initial } = useDialog()
  const providers = useStore((s) => s.providers)
  const [selected, setSelected] = useState<string>()
  const current = providers.find((p) => p.id === selected) ?? providers[0]

  useEffect(() => {
    if (open) setSelected(initial ?? providers[0]?.id)
  }, [open, initial, providers])

  return (
    <Dialog.Root open={open} onOpenChange={(value) => useDialog.setState({ open: value })}>
      <Dialog.Portal>
        <Dialog.Overlay className={styles.overlay} />
        <Dialog.Content className={clsx(styles.dialog, styles.modelsDialog, 'floating')} aria-describedby={undefined}>
          <div className={styles.modelsHead}>
            <Dialog.Title className={styles.dialogTitle}>模型与密钥</Dialog.Title>
            <Dialog.Close asChild>
              <button type="button" className={styles.iconButton} aria-label="关闭">
                <X size={16} />
              </button>
            </Dialog.Close>
          </div>
          <div className={styles.modelsBody}>
            <div className={styles.providerList}>
              {providers.map((p) => (
                <button type="button" key={p.id} className={clsx('menuItem', styles.providerItem, p.id === current?.id && styles.providerActive)} onClick={() => setSelected(p.id)}>
                  <span className={clsx(styles.keyDot, p.hasKey && styles.keyDotOn)} />
                  <span className={styles.providerName}>{p.name}</span>
                </button>
              ))}
              <button type="button" className={clsx('menuItem', styles.providerItem, selected === '__new' && styles.providerActive)} onClick={() => setSelected('__new')}>
                <Plus size={14} /> 自定义接入
              </button>
            </div>
            <div className={styles.providerForm}>{selected === '__new' ? <CustomForm onDone={(id) => setSelected(id)} /> : current && <KeyForm key={current.id} id={current.id} />}</div>
          </div>
          <p className={styles.settingsHint}>密钥只保存在本机 ~/.openharness/models.json，不会写进会话记录，也不会回传到浏览器。</p>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function KeyForm({ id }: { id: string }) {
  const provider = useStore((s) => s.providers.find((p) => p.id === id))!
  const { saveKey, removeCustom } = useStore.getState()
  const [key, setKey] = useState('')
  const [baseURL, setBaseURL] = useState(provider.baseURL)
  const [status, setStatus] = useState<string>()

  const save = async () => {
    try {
      await saveKey(id, key.trim() ? key.trim() : provider.hasKey ? '' : null, baseURL.trim() === provider.baseURL ? undefined : baseURL.trim() || null)
      setKey('')
      setStatus('已保存')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error))
    }
  }

  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      <h3>{provider.name}</h3>
      <label className={styles.field}>
        <span>
          API Key
          {provider.keyURL && (
            <a href={provider.keyURL} target="_blank" rel="noreferrer">
              获取 <ExternalLink size={11} />
            </a>
          )}
        </span>
        <input
          type="password"
          autoComplete="off"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder={provider.keyOptional ? '本地服务无需 Key' : provider.keyHint ? `已设置 ${provider.keyHint}${provider.keyFromEnv ? '（来自环境变量）' : ''}，输入新 Key 可替换` : '粘贴 API Key'}
        />
      </label>
      <label className={styles.field}>
        <span>接口地址</span>
        <input value={baseURL} onChange={(e) => setBaseURL(e.target.value)} spellCheck={false} />
      </label>
      <div className={styles.formMeta}>协议：{provider.protocol}</div>
      <div className={styles.dialogActions}>
        {provider.custom && (
          <button type="button" className={styles.secondaryButton} onClick={() => void removeCustom(id)}>
            <Trash2 size={13} /> 删除此接入
          </button>
        )}
        {provider.keyHint && !provider.keyFromEnv && (
          <button type="button" className={styles.secondaryButton} onClick={() => void saveKey(id, null).then(() => setStatus('已移除 Key'))}>
            移除 Key
          </button>
        )}
        <button type="submit" className={styles.primaryButton}>
          保存
        </button>
      </div>
      {status && <div className={styles.formStatus}>{status}</div>}
    </form>
  )
}

function CustomForm({ onDone }: { onDone: (id: string) => void }) {
  const addCustom = useStore((s) => s.addCustom)
  const [name, setName] = useState('')
  const [protocol, setProtocol] = useState<ProtocolName>('openai-chat')
  const [baseURL, setBaseURL] = useState('')
  const [key, setKey] = useState('')
  const [context, setContext] = useState('')
  const [error, setError] = useState<string>()

  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault()
        const before = new Set(useStore.getState().providers.map((p) => p.id))
        void addCustom({ name, protocol, baseURL, ...(key ? { apiKey: key } : {}), ...(Number(context) ? { contextWindow: Number(context) * 1000 } : {}) })
          .then(() => onDone(useStore.getState().providers.find((p) => !before.has(p.id))?.id ?? ''))
          .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))
      }}
    >
      <h3>自定义接入</h3>
      <label className={styles.field}>
        <span>名称</span>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：公司网关" required />
      </label>
      <label className={styles.field}>
        <span>协议</span>
        <select value={protocol} onChange={(e) => setProtocol(e.target.value as ProtocolName)}>
          {PROTOCOLS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className={styles.field}>
        <span>接口地址</span>
        <input value={baseURL} onChange={(e) => setBaseURL(e.target.value)} placeholder="https://example.com/v1" required spellCheck={false} />
      </label>
      <label className={styles.field}>
        <span>API Key</span>
        <input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder="可选" />
      </label>
      <label className={styles.field}>
        <span>上下文长度（k tokens，可选）</span>
        <input value={context} onChange={(e) => setContext(e.target.value.replace(/\D/g, ''))} placeholder="128" />
      </label>
      <div className={styles.dialogActions}>
        <button type="submit" className={styles.primaryButton}>
          添加
        </button>
      </div>
      {error && <div className={styles.formStatus}>{error}</div>}
    </form>
  )
}
