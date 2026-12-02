import type { EffortName, ModelInfoView, ProtocolName } from '@openharness/protocol'
import clsx from 'clsx'
import { Bell, ExternalLink, KeyRound, Monitor, Moon, Palette, Plus, ShieldAlert, Sun, Trash2, X } from 'lucide-react'
import { Dialog } from 'radix-ui'
import { useEffect, useState } from 'react'
import { create } from 'zustand'
import { useSettings, type FontSize, type ThemePreference } from '../settings.ts'
import { useStore } from '../store.ts'
import styles from '../App.module.css'

type Tab = 'appearance' | 'models' | 'permissions'

const useDialog = create<{ open: boolean; tab: Tab; provider: string | undefined }>(() => ({ open: false, tab: 'appearance', provider: undefined }))

export function openSettings(tab: Tab = 'appearance', provider?: string): void {
  useDialog.setState({ open: true, tab, provider })
}

const TABS: Array<[Tab, string, typeof Palette]> = [
  ['appearance', '外观', Palette],
  ['models', '模型与密钥', KeyRound],
  ['permissions', '权限', ShieldAlert],
]

export function SettingsDialog() {
  const { open, tab } = useDialog()
  return (
    <Dialog.Root open={open} onOpenChange={(value) => useDialog.setState({ open: value })}>
      <Dialog.Portal>
        <Dialog.Overlay className={styles.overlay} />
        <Dialog.Content className={clsx(styles.settingsSheet, 'floating')} aria-describedby={undefined}>
          <nav className={styles.settingsNav}>
            <Dialog.Title className={styles.settingsTitle}>设置</Dialog.Title>
            {TABS.map(([value, label, Icon]) => (
              <button type="button" key={value} className={clsx(styles.navItem, tab === value && styles.navItemOn)} onClick={() => useDialog.setState({ tab: value })}>
                <Icon size={15} /> {label}
              </button>
            ))}
          </nav>
          <div className={styles.settingsBody}>
            <Dialog.Close asChild>
              <button type="button" className={clsx(styles.iconButton, styles.sheetClose)} aria-label="关闭">
                <X size={16} />
              </button>
            </Dialog.Close>
            {tab === 'appearance' && <Appearance />}
            {tab === 'models' && <Models />}
            {tab === 'permissions' && <Permissions />}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function Group({ title, children, hint }: { title?: string; children: React.ReactNode; hint?: string }) {
  return (
    <section className={styles.group}>
      {title && <h4 className={styles.groupTitle}>{title}</h4>}
      <div className={styles.groupCard}>{children}</div>
      {hint && <p className={styles.groupHint}>{hint}</p>}
    </section>
  )
}

function Switch({ on, onChange, label }: { on: boolean; onChange: (on: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} className={clsx(styles.switch, on && styles.switchOn)} onClick={() => onChange(!on)}>
      <span />
    </button>
  )
}

function Appearance() {
  const { theme, fontSize, notifications, setTheme, setFontSize, setNotifications } = useSettings()
  const themes: Array<[ThemePreference, string, typeof Sun]> = [
    ['system', '跟随系统', Monitor],
    ['light', '浅色', Sun],
    ['dark', '深色', Moon],
  ]
  const sizes: Array<[FontSize, string]> = [
    ['small', '小'],
    ['medium', '标准'],
    ['large', '大'],
  ]
  const toggleNotifications = async (on: boolean) => {
    if (!on) return setNotifications(false)
    if (!('Notification' in window)) return
    const permission = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission
    setNotifications(permission === 'granted')
  }
  return (
    <>
      <h3 className={styles.pageTitle}>外观</h3>
      <Group title="主题">
        <div className={styles.cardRow}>
          <span>外观</span>
          <div className={styles.segmented}>
            {themes.map(([value, label, Icon]) => (
              <button type="button" key={value} className={clsx(styles.segment, theme === value && styles.segmentActive)} onClick={() => setTheme(value)}>
                <Icon size={13} /> {label}
              </button>
            ))}
          </div>
        </div>
        <div className={styles.cardRow}>
          <span>字号</span>
          <div className={styles.segmented}>
            {sizes.map(([value, label]) => (
              <button type="button" key={value} className={clsx(styles.segment, fontSize === value && styles.segmentActive)} onClick={() => setFontSize(value)}>
                {label}
              </button>
            ))}
          </div>
        </div>
      </Group>
      <Group hint="窗口在后台时，有审批或提问会闪烁标题；开启后还会发送系统通知。">
        <div className={styles.cardRow}>
          <span className={styles.rowLabel}>
            <Bell size={14} /> 后台通知
          </span>
          <Switch on={notifications} onChange={(on) => void toggleNotifications(on)} label="后台通知" />
        </div>
      </Group>
    </>
  )
}

function Permissions() {
  const settings = useStore((s) => s.settings)
  const updateSettings = useStore((s) => s.updateSettings)
  return (
    <>
      <h3 className={styles.pageTitle}>权限</h3>
      <Group hint="选择“完全放开”后，普通命令和文件改动都不再确认。打开此开关后，删除目录、格式化磁盘、关机、改注册表等高风险命令也直接执行，请谨慎使用。">
        <div className={styles.cardRow}>
          <span className={styles.rowLabel}>
            完全放开时连高风险命令也不确认
            <small>默认关闭</small>
          </span>
          <Switch on={!!settings?.fullAccessNoConfirm} onChange={(on) => void updateSettings({ fullAccessNoConfirm: on })} label="完全放开时连高风险命令也不确认" />
        </div>
      </Group>
    </>
  )
}

function Models() {
  const providers = useStore((s) => s.providers)
  const initial = useDialog((s) => s.provider)
  const [selected, setSelected] = useState<string>(initial ?? providers[0]?.id ?? '')
  useEffect(() => {
    if (initial) setSelected(initial)
  }, [initial])
  return (
    <div className={styles.modelsSplit}>
      <div className={styles.providerColumn}>
        {providers.map((p) => (
          <button type="button" key={p.id} className={clsx(styles.navItem, p.id === selected && styles.navItemOn)} onClick={() => setSelected(p.id)}>
            <span className={clsx(styles.keyDot, p.hasKey && styles.keyDotOn)} />
            <span className={styles.providerName}>{p.name}</span>
          </button>
        ))}
        <button type="button" className={clsx(styles.navItem, selected === '__new' && styles.navItemOn)} onClick={() => setSelected('__new')}>
          <Plus size={14} /> 自定义接入
        </button>
      </div>
      <div className={styles.providerDetail}>{selected === '__new' ? <CustomProvider onDone={setSelected} /> : <ProviderDetail key={selected} id={selected} />}</div>
    </div>
  )
}

function ProviderDetail({ id }: { id: string }) {
  const provider = useStore((s) => s.providers.find((p) => p.id === id))
  const list = useStore((s) => s.modelLists[id])
  const { saveKey, removeCustom, fetchModels, addModel } = useStore.getState()
  const [key, setKey] = useState('')
  const [baseURL, setBaseURL] = useState(provider?.baseURL ?? '')
  const [newModel, setNewModel] = useState('')
  const [status, setStatus] = useState<string>()
  useEffect(() => {
    if (provider?.hasKey && !list) void fetchModels(id)
  }, [provider?.hasKey, list, id, fetchModels])
  if (!provider) return null
  const models = list?.models.length ? list.models : provider.models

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
    <>
      <h3 className={styles.pageTitle}>{provider.name}</h3>
      <Group title="连接" hint="密钥只保存在本机 ~/.openharness/models.json，不写进会话记录，也不会回传到浏览器。">
        <label className={styles.cardField}>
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
            placeholder={provider.keyOptional ? '本地服务无需 Key' : provider.keyHint ? `已设置 ${provider.keyHint}${provider.keyFromEnv ? '（环境变量）' : ''}` : '粘贴 API Key'}
          />
        </label>
        <label className={styles.cardField}>
          <span>接口地址</span>
          <input value={baseURL} onChange={(e) => setBaseURL(e.target.value)} spellCheck={false} />
        </label>
        <div className={styles.cardActions}>
          {status && <span className={styles.formStatus}>{status}</span>}
          {provider.custom && (
            <button type="button" className={styles.secondaryButton} onClick={() => void removeCustom(id)}>
              <Trash2 size={13} /> 删除接入
            </button>
          )}
          {provider.keyHint && !provider.keyFromEnv && (
            <button type="button" className={styles.secondaryButton} onClick={() => void saveKey(id, null).then(() => setStatus('已移除 Key'))}>
              移除 Key
            </button>
          )}
          <button type="button" className={styles.primaryButton} onClick={() => void save()}>
            保存
          </button>
        </div>
      </Group>
      <Group title="模型" hint="推理等级、能否关闭思考、快速模式决定输入框里滑块和开关的选项。接口不提供能力信息时按模型名推断，可在这里修改。">
        {list?.loading && <div className={styles.cardRow}>正在获取模型列表…</div>}
        {list?.error && <div className={clsx(styles.cardRow, styles.formError)}>{list.error}</div>}
        {models.map((m) => (
          <ModelRow key={m.id} provider={id} model={m} />
        ))}
        <form
          className={styles.cardRow}
          onSubmit={(e) => {
            e.preventDefault()
            if (newModel.trim()) void addModel(id, newModel.trim()).then(() => setNewModel(''))
          }}
        >
          <input className={styles.inlineInput} value={newModel} onChange={(e) => setNewModel(e.target.value)} placeholder="添加模型 ID，例如 my-model-1" spellCheck={false} />
          <button type="submit" className={styles.secondaryButton} disabled={!newModel.trim()}>
            添加
          </button>
        </form>
      </Group>
    </>
  )
}

const EFFORTS: Array<[EffortName, string]> = [
  ['low', '低'],
  ['medium', '中'],
  ['high', '高'],
  ['max', '极高'],
]

function ModelRow({ provider, model }: { provider: string; model: ModelInfoView }) {
  const { setCapabilities, removeModel } = useStore.getState()
  const update = (patch: { efforts?: EffortName[]; canDisable?: boolean; fast?: boolean }) =>
    void setCapabilities(provider, model.id, { efforts: model.efforts, canDisable: model.canDisable, fast: model.fast, ...patch })
  return (
    <div className={styles.modelCard}>
      <div className={styles.modelCardHead}>
        <span className={styles.pickerName}>
          {model.name ?? model.id}
          {model.name && <small>{model.id}</small>}
        </span>
        {model.custom && (
          <button type="button" className={styles.iconButton} title="移除" onClick={() => void removeModel(provider, model.id)}>
            <Trash2 size={13} />
          </button>
        )}
      </div>
      <div className={styles.capRow}>
        <span>推理</span>
        {EFFORTS.map(([value, label]) => (
          <button
            type="button"
            key={value}
            className={clsx(styles.capChip, model.efforts.includes(value) && styles.capChipOn)}
            onClick={() => update({ efforts: model.efforts.includes(value) ? model.efforts.filter((e) => e !== value) : [...model.efforts, value] })}
          >
            {label}
          </button>
        ))}
        <button type="button" className={clsx(styles.capChip, model.canDisable && styles.capChipOn)} onClick={() => update({ canDisable: !model.canDisable })}>
          可关闭
        </button>
        <button type="button" className={clsx(styles.capChip, model.fast && styles.capChipOn)} onClick={() => update({ fast: !model.fast })}>
          快速模式
        </button>
      </div>
    </div>
  )
}

const PROTOCOLS: Array<[ProtocolName, string]> = [
  ['openai-chat', 'OpenAI 兼容（Chat Completions）'],
  ['anthropic', 'Anthropic Messages'],
  ['openai-responses', 'OpenAI Responses'],
  ['gemini', 'Google Gemini'],
]

function CustomProvider({ onDone }: { onDone: (id: string) => void }) {
  const addCustom = useStore((s) => s.addCustom)
  const [name, setName] = useState('')
  const [protocol, setProtocol] = useState<ProtocolName>('openai-chat')
  const [baseURL, setBaseURL] = useState('')
  const [key, setKey] = useState('')
  const [context, setContext] = useState('')
  const [error, setError] = useState<string>()
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        const before = new Set(useStore.getState().providers.map((p) => p.id))
        void addCustom({ name, protocol, baseURL, ...(key ? { apiKey: key } : {}), ...(Number(context) ? { contextWindow: Number(context) * 1000 } : {}) })
          .then(() => onDone(useStore.getState().providers.find((p) => !before.has(p.id))?.id ?? ''))
          .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))
      }}
    >
      <h3 className={styles.pageTitle}>自定义接入</h3>
      <Group hint="添加后在左侧选择它，填入模型 ID，就会出现在输入框的模型列表里。">
        <label className={styles.cardField}>
          <span>名称</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：公司网关" required />
        </label>
        <label className={styles.cardField}>
          <span>协议</span>
          <select value={protocol} onChange={(e) => setProtocol(e.target.value as ProtocolName)}>
            {PROTOCOLS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className={styles.cardField}>
          <span>接口地址</span>
          <input value={baseURL} onChange={(e) => setBaseURL(e.target.value)} placeholder="https://example.com/v1" required spellCheck={false} />
        </label>
        <label className={styles.cardField}>
          <span>API Key</span>
          <input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder="可选" />
        </label>
        <label className={styles.cardField}>
          <span>上下文长度（k tokens，可选）</span>
          <input value={context} onChange={(e) => setContext(e.target.value.replace(/\D/g, ''))} placeholder="128" />
        </label>
        <div className={styles.cardActions}>
          {error && <span className={styles.formError}>{error}</span>}
          <button type="submit" className={styles.primaryButton}>
            添加
          </button>
        </div>
      </Group>
    </form>
  )
}
