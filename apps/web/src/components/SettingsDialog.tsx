import type { EffortName, MemoryView, ModelInfoView, ProtocolName, SkillView, ConnectorCatalogView, ConnectorView, ScheduleView } from '@openharness/protocol'
import clsx from 'clsx'
import { AlarmClock, Bell, BookOpen, Brain, Download, ExternalLink, KeyRound, Monitor, Moon, Palette, Pencil, Pin, PinOff, Plug, Plus, ShieldAlert, Sparkles, Sun, Trash2, X } from 'lucide-react'
import { Dialog } from 'radix-ui'
import { useEffect, useState } from 'react'
import { create } from 'zustand'
import { useSettings, type FontSize, type ThemePreference } from '../settings.ts'
import { callRpc, searchConfig, useStore } from '../store.ts'
import styles from '../App.module.css'

type Tab = 'appearance' | 'models' | 'assistant' | 'skills' | 'connectors' | 'reminders' | 'memory' | 'permissions'

const useDialog = create<{ open: boolean; tab: Tab; provider: string | undefined }>(() => ({ open: false, tab: 'appearance', provider: undefined }))

export function openSettings(tab: Tab = 'appearance', provider?: string): void {
  useDialog.setState({ open: true, tab, provider })
}

const TABS: Array<[Tab, string, typeof Palette]> = [
  ['appearance', '外观', Palette],
  ['models', '模型与密钥', KeyRound],
  ['assistant', '助手', Sparkles],
  ['skills', '技能', BookOpen],
  ['connectors', '连接器', Plug],
  ['reminders', '提醒', AlarmClock],
  ['memory', '关于我', Brain],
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
            {tab === 'assistant' && <AssistantPage />}
            {tab === 'skills' && <SkillsPage />}
            {tab === 'connectors' && <ConnectorsPage />}
            {tab === 'reminders' && <RemindersPage />}
            {tab === 'memory' && <MemoryPage />}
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

function AssistantPage() {
  const [config, setConfig] = useState<{ hasKey: boolean; keyHint: string | null }>()
  const [key, setKey] = useState('')
  const [status, setStatus] = useState<string>()
  useEffect(() => {
    void searchConfig().then(setConfig).catch(() => undefined)
  }, [])
  const save = (value: string | null) =>
    void searchConfig(value)
      .then((next) => {
        setConfig(next)
        setKey('')
        setStatus(value ? '已保存' : '已移除')
      })
      .catch((error: unknown) => setStatus(error instanceof Error ? error.message : String(error)))
  return (
    <>
      <h3 className={styles.pageTitle}>助手</h3>
      <Group title="联网搜索" hint="不填也能用：会读取必应的搜索结果页。填入 Tavily API Key 后搜索更快、更稳定。Key 只保存在本机 ~/.openharness/models.json。">
        <label className={styles.cardField}>
          <span>
            Tavily API Key
            <a href="https://app.tavily.com/" target="_blank" rel="noreferrer">
              获取 <ExternalLink size={11} />
            </a>
          </span>
          <input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder={config?.keyHint ? `已设置 ${config.keyHint}` : '可选'} />
        </label>
        <div className={styles.cardActions}>
          {status && <span className={styles.formStatus}>{status}</span>}
          {config?.hasKey && (
            <button type="button" className={styles.secondaryButton} onClick={() => save(null)}>
              移除
            </button>
          )}
          <button type="button" className={styles.primaryButton} disabled={!key.trim()} onClick={() => save(key.trim())}>
            保存
          </button>
        </div>
      </Group>
      <Group title="浏览器" hint="助手模式会打开一个专用浏览器（登录状态保存在 ~/.openharness/browser-profile）。在里面登录一次携程、美团等网站，之后它就能看到会员价和可领的优惠券；遇到验证码或短信登录会请你来完成。付款永远由你自己操作。">
        <div className={styles.cardRow}>
          <span className={styles.rowLabel}>
            天气与地图
            <small>天气来自 Open-Meteo，地图用高德 / 百度的网页链接，都不需要 Key</small>
          </span>
        </div>
      </Group>
      <Group title="场景清单" hint="内置：订酒店、机票火车票、找餐厅、出行规划、购物比价、办事流程。在 ~/.openharness/skills 里放 Markdown 文件（文件名即场景名）可以添加或覆盖清单。">
        <div className={styles.cardRow}>
          <span className={styles.rowLabel}>助手开始这类任务前会先加载清单，按清单逐项检查后再给出建议</span>
        </div>
      </Group>
    </>
  )
}

const CATEGORIES: Array<[MemoryView['category'], string]> = [
  ['basic', '基本情况'],
  ['life', '兴趣与生活'],
  ['tech', '技术背景'],
  ['people', '重要的人'],
  ['project', '项目记忆'],
]

function RemindersPage() {
  const [entries, setEntries] = useState<ScheduleView[]>([])
  const [permission, setPermission] = useState(typeof Notification === 'undefined' ? 'unsupported' : Notification.permission)
  const load = () => void callRpc('schedules/list', {}).then(setEntries).catch(() => undefined)
  useEffect(load, [])
  const active = entries.filter((e) => e.enabled)
  const done = entries.filter((e) => !e.enabled)
  const row = (e: ScheduleView) => (
    <div key={e.id} className={styles.connectorRow}>
      <span className={styles.rowLabel}>
        {e.title}
        <em className={styles.connectorBadge}>{e.kind === 'task' ? '定时任务' : '提醒'}</em>
        <small>
          {e.enabled ? `下次 ${new Date(e.at).toLocaleString('zh-CN')}` : `已完成 · ${e.lastRun ? new Date(e.lastRun).toLocaleString('zh-CN') : ''}`}
          {e.every ? ` · 每 ${e.every >= 60 && e.every % 60 === 0 ? `${e.every / 60} 小时` : `${e.every} 分钟`}` : ''}
          {e.runs ? ` · 已运行 ${e.runs} 次` : ''}
          {e.prompt ? ` · ${e.prompt.slice(0, 80)}` : ''}
        </small>
      </span>
      <div className={styles.connectorActions}>
        <button type="button" className={styles.secondaryButton} onClick={() => void callRpc('schedules/cancel', { id: e.id }).then(load)}>
          {e.enabled ? '取消' : '删除'}
        </button>
      </div>
    </div>
  )
  return (
    <>
      <h3 className={styles.pageTitle}>提醒</h3>
      <Group hint="对助手说“明早 8 点提醒我出发”“每 6 小时看一下这家酒店的价格，降到 400 以下告诉我”就会在这里出现。定时任务到点后会在新对话里自动运行，结果通过通知告诉你。OpenHarness 开着时才会运行；桌面版关闭窗口后会留在系统托盘继续运行。">
        <div className={styles.cardRow}>
          <span className={styles.rowLabel}>
            系统通知
            <small>{permission === 'granted' ? '已开启：窗口不在前台时也会弹出系统通知' : permission === 'denied' ? '已被浏览器禁止，请在浏览器的网站设置里允许通知' : permission === 'unsupported' ? '当前环境不支持系统通知' : '开启后，窗口不在前台时也能收到通知'}</small>
          </span>
          {permission === 'default' && (
            <button type="button" className={styles.primaryButton} onClick={() => void Notification.requestPermission().then(setPermission)}>
              开启
            </button>
          )}
        </div>
      </Group>
      <Group title={`进行中（${active.length}）`}>{active.length ? active.map(row) : <p className={styles.groupHint}>还没有提醒或定时任务。</p>}</Group>
      {done.length > 0 && <Group title="已完成">{done.map(row)}</Group>}
    </>
  )
}

function ConnectorsPage() {
  const [catalog, setCatalog] = useState<ConnectorCatalogView[]>([])
  const [installed, setInstalled] = useState<ConnectorView[]>([])
  const [env, setEnv] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<string>()
  const [error, setError] = useState<string>()
  const load = () =>
    void callRpc('connectors/list', {})
      .then((r) => {
        setCatalog(r.catalog)
        setInstalled(r.installed)
      })
      .catch(() => undefined)
  useEffect(load, [])
  const act = (name: string, run: () => Promise<unknown>) => {
    setBusy(name)
    setError(undefined)
    void run()
      .then(() => {
        setEnv({})
        load()
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(undefined))
  }
  const install = (name: string, keys: string[]) =>
    act(name, () => callRpc('connectors/install', { name, env: Object.fromEntries(keys.map((k) => [k, env[`${name}:${k}`] ?? '']).filter(([, v]) => v)) }))
  const envInputs = (name: string, keys: string[], have: string[] = []) =>
    keys.map((k) => (
      <input
        key={k}
        className={styles.inlineInput}
        type="password"
        autoComplete="off"
        placeholder={have.includes(k) ? `${k}（已设置）` : k}
        value={env[`${name}:${k}`] ?? ''}
        onChange={(e) => setEnv({ ...env, [`${name}:${k}`]: e.target.value })}
      />
    ))
  const custom = installed.filter((i) => !catalog.some((c) => c.id === i.name))
  return (
    <>
      <h3 className={styles.pageTitle}>连接器</h3>
      <Group hint="连接器（MCP 服务器）让助手直接调用某个服务，比点网页更快更稳。助手也会自己推荐并请你确认安装。安装或修改后在新对话里生效。Key 只保存在本机 ~/.openharness/mcp.json，不会显示出来。">
        {error && <p className={styles.formStatus}>{error}</p>}
        {catalog.map((c) => {
          const have = installed.find((i) => i.name === c.id)
          return (
            <div key={c.id} className={styles.connectorRow}>
              <span className={styles.rowLabel}>
                {c.title}
                {have && <em className={styles.connectorBadge}>{have.missing.length ? '缺少 Key' : '已安装'}</em>}
                <small>
                  {c.description} ·{' '}
                  <a href={c.homepage} target="_blank" rel="noreferrer">
                    官网 <ExternalLink size={10} />
                  </a>
                </small>
              </span>
              <div className={styles.connectorActions}>
                {envInputs(c.id, c.env, have?.env)}
                {have && (
                  <button type="button" className={styles.secondaryButton} disabled={busy === c.id} onClick={() => act(c.id, () => callRpc('connectors/remove', { name: c.id }))}>
                    移除
                  </button>
                )}
                {(!have || c.env.length > 0) && (
                  <button type="button" className={styles.primaryButton} disabled={busy === c.id || (!have && c.env.some((k) => !env[`${c.id}:${k}`]))} onClick={() => install(c.id, c.env)}>
                    {have ? '保存' : '安装'}
                  </button>
                )}
              </div>
            </div>
          )
        })}
      </Group>
      {custom.length > 0 && (
        <Group title="其他已安装">
          {custom.map((i) => (
            <div key={i.name} className={styles.connectorRow}>
              <span className={styles.rowLabel}>
                {i.name}
                <small>
                  {i.command} {i.args.join(' ')}
                </small>
              </span>
              <div className={styles.connectorActions}>
                <button type="button" className={styles.secondaryButton} disabled={busy === i.name} onClick={() => act(i.name, () => callRpc('connectors/remove', { name: i.name }))}>
                  移除
                </button>
              </div>
            </div>
          ))}
        </Group>
      )}
    </>
  )
}

function SkillsPage() {
  const [skills, setSkills] = useState<SkillView[]>([])
  const [open, setOpen] = useState<string>()
  const [draft, setDraft] = useState<{ name: string; title: string; body: string }>()
  const [error, setError] = useState<string>()
  const load = () => void callRpc('skills/list', {}).then(setSkills).catch(() => undefined)
  useEffect(load, [])
  const save = () => {
    if (!draft) return
    void callRpc('skills/save', draft)
      .then(() => {
        setDraft(undefined)
        setError(undefined)
        load()
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
  }
  const remove = (name: string) => void callRpc('skills/delete', { name }).then(load)
  const learned = skills.filter((s) => !s.builtin)
  const builtin = skills.filter((s) => s.builtin)
  const row = (s: SkillView) => (
    <div key={s.name} className={styles.skillRow}>
      <button type="button" className={styles.memoryText} onClick={() => setOpen(open === s.name ? undefined : s.name)}>
        {s.title}
        <small>
          {s.name}
          {s.updatedAt ? ` · ${new Date(s.updatedAt).toLocaleDateString('zh-CN')}` : ' · 内置'}
        </small>
      </button>
      <button type="button" className={styles.iconButton} title="编辑" onClick={() => setDraft({ name: s.name, title: s.title, body: s.body })}>
        <Pencil size={13} />
      </button>
      {!s.builtin && (
        <button type="button" className={styles.iconButton} title="删除" onClick={() => remove(s.name)}>
          <Trash2 size={13} />
        </button>
      )}
      {open === s.name && <pre className={styles.skillBody}>{s.body}</pre>}
    </div>
  )
  return (
    <>
      <h3 className={styles.pageTitle}>技能</h3>
      <Group hint="助手每完成一类新任务，会把有效的做法（去哪个网站或软件、步骤、要检查什么、踩过的坑）记成一份技能，下次遇到同类任务先照着做。技能存在 ~/.openharness/skills，是普通的 Markdown 文件，可以在这里查看、修改、删除。修改内置清单会另存一份你的版本。">
        <div className={styles.cardRow}>
          <span className={styles.rowLabel}>
            新建技能
            <small>也可以直接对助手说“把刚才的做法记成技能”</small>
          </span>
          <button type="button" className={styles.secondaryButton} onClick={() => setDraft({ name: '', title: '', body: '' })}>
            <Plus size={13} /> 新建
          </button>
        </div>
      </Group>
      {draft && (
        <Group title={skills.some((s) => s.name === draft.name) ? '编辑技能' : '新建技能'}>
          <div className={styles.skillForm}>
            <input className={styles.inlineInput} value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} placeholder="标题，例如：12306 买火车票" />
            <input className={styles.inlineInput} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value.toLowerCase() })} placeholder="英文标识，例如 train-12306" />
            <textarea className={styles.skillEditor} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} placeholder="适用场景、渠道、步骤、检查项、注意事项（Markdown）" rows={10} />
            <div className={styles.cardActions}>
              {error && <span className={styles.formStatus}>{error}</span>}
              <button type="button" className={styles.secondaryButton} onClick={() => setDraft(undefined)}>
                取消
              </button>
              <button type="button" className={styles.primaryButton} disabled={!draft.name || !draft.title.trim() || !draft.body.trim()} onClick={save}>
                保存
              </button>
            </div>
          </div>
        </Group>
      )}
      <Group title={`学到的技能（${learned.length}）`}>{learned.length ? learned.map(row) : <p className={styles.groupHint}>还没有。助手完成新类型的任务后会自动记下来。</p>}</Group>
      <Group title="内置清单">{builtin.map(row)}</Group>
    </>
  )
}

function MemoryPage() {
  const settings = useStore((s) => s.settings)
  const memories = useStore((s) => s.memories)
  const { updateSettings, loadMemories, addMemory, clearMemories, exportMemories } = useStore.getState()
  const [query, setQuery] = useState('')
  const [draft, setDraft] = useState('')
  const [kind, setKind] = useState<MemoryView['category']>('basic')
  const [confirmClear, setConfirmClear] = useState(false)

  useEffect(() => {
    const timer = setTimeout(() => void loadMemories(query.trim() || undefined), 200)
    return () => clearTimeout(timer)
  }, [query, loadMemories])

  const download = async () => {
    const markdown = await exportMemories()
    const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url
    a.download = 'openharness-memory.md'
    a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <>
      <h3 className={styles.pageTitle}>关于我</h3>
      <Group hint="记忆只保存在本机 ~/.openharness/memory.db。每轮对话后会自动记下值得长期保留的信息，界面会提示“已记住”，可以撤销。密码、密钥、证件号等不会被记录。">
        <div className={styles.cardRow}>
          <span className={styles.rowLabel}>
            长期记忆
            <small>关闭后不再自动记忆，也不会在对话中使用记忆</small>
          </span>
          <Switch on={settings?.memoryEnabled ?? true} onChange={(on) => void updateSettings({ memoryEnabled: on })} label="长期记忆" />
        </div>
      </Group>
      <Group title="添加">
        <form
          className={styles.cardRow}
          onSubmit={(e) => {
            e.preventDefault()
            if (draft.trim()) void addMemory(draft.trim(), kind).then(() => setDraft(''))
          }}
        >
          <select className={styles.inlineSelect} value={kind} onChange={(e) => setKind(e.target.value as MemoryView['category'])}>
            {CATEGORIES.filter(([value]) => value !== 'project').map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <input className={styles.inlineInput} value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="例如：出差订酒店要含早餐、靠近地铁" />
          <button type="submit" className={styles.secondaryButton} disabled={!draft.trim()}>
            添加
          </button>
        </form>
      </Group>
      <div className={styles.memoryToolbar}>
        <input className={styles.inlineInput} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索记忆" />
        <button type="button" className={styles.secondaryButton} onClick={() => void download()}>
          <Download size={13} /> 导出
        </button>
        <button
          type="button"
          className={confirmClear ? styles.dangerButton : styles.secondaryButton}
          onClick={() => (confirmClear ? void clearMemories().then(() => setConfirmClear(false)) : setConfirmClear(true))}
          onBlur={() => setConfirmClear(false)}
        >
          {confirmClear ? '确认清空全部' : '清空'}
        </button>
      </div>
      {memories.length === 0 && <p className={styles.groupHint}>{query ? '没有匹配的记忆' : '还没有记忆。和助手聊聊你的偏好，它会自动记下来。'}</p>}
      {CATEGORIES.map(([value, label]) => {
        const items = memories.filter((m) => m.category === value)
        if (!items.length) return null
        if (value === 'project') {
          const projects = [...new Set(items.map((m) => m.project ?? ''))]
          return projects.map((project) => (
            <Group key={`project:${project}`} title={`项目：${project.split(/[\\/]/).filter(Boolean).pop() ?? '未指定'}`} hint={project || undefined}>
              {items
                .filter((m) => (m.project ?? '') === project)
                .map((m) => (
                  <MemoryRow key={m.id} memory={m} />
                ))}
            </Group>
          ))
        }
        return (
          <Group key={value} title={label}>
            {items.map((m) => (
              <MemoryRow key={m.id} memory={m} />
            ))}
          </Group>
        )
      })}
    </>
  )
}

function MemoryRow({ memory }: { memory: MemoryView }) {
  const { updateMemory, deleteMemory } = useStore.getState()
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(memory.content)
  const save = () => {
    setEditing(false)
    if (text.trim() && text.trim() !== memory.content) void updateMemory(memory.id, { content: text.trim() })
  }
  return (
    <div className={styles.memoryRow}>
      {editing ? (
        <input className={styles.inlineInput} autoFocus value={text} onChange={(e) => setText(e.target.value)} onBlur={save} onKeyDown={(e) => e.key === 'Enter' && save()} />
      ) : (
        <button type="button" className={styles.memoryText} onClick={() => setEditing(true)} title="点击编辑">
          {memory.content}
          <small>
            {memory.origin === 'auto' ? '自动记录' : memory.origin === 'model' ? '助手记录' : '手动添加'} · {new Date(memory.updatedAt).toLocaleDateString('zh-CN')}
            {memory.project ? ` · ${memory.project}` : ''}
            {memory.expiresAt ? ` · 到 ${new Date(memory.expiresAt).toLocaleDateString('zh-CN')} 为止` : ''}
          </small>
        </button>
      )}
      <button type="button" className={styles.iconButton} title={memory.pinned ? '取消置顶' : '置顶（每次对话都会带上）'} onClick={() => void updateMemory(memory.id, { pinned: !memory.pinned })}>
        {memory.pinned ? <PinOff size={14} /> : <Pin size={14} />}
      </button>
      <button type="button" className={styles.iconButton} title="删除" onClick={() => void deleteMemory(memory.id, true)}>
        <Trash2 size={14} />
      </button>
    </div>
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
      <Group title="敏感操作" hint="付款下单、证券交易、转账、以你的名义发消息、修改账号设置、不可恢复的删除，在任何模式下都会先问你，上面的开关也不影响。浏览器里点“支付”“提交订单”“转账”这类按钮同样会先确认。">
        <div className={styles.cardRow}>
          <span className={styles.rowLabel}>
            单笔金额上限
            <small>超过上限的操作直接拒绝，不会弹出确认；留空表示不限（仍然每次确认）</small>
          </span>
          <SpendLimit value={settings?.spendLimit ?? null} onChange={(spendLimit) => void updateSettings({ spendLimit })} />
        </div>
      </Group>
    </>
  )
}

function SpendLimit({ value, onChange }: { value: number | null; onChange: (value: number | null) => void }) {
  const [text, setText] = useState(value == null ? '' : String(value))
  useEffect(() => setText(value == null ? '' : String(value)), [value])
  const commit = () => {
    const n = Number(text)
    const next = text.trim() === '' || !Number.isFinite(n) || n <= 0 ? null : n
    if (next !== value) onChange(next)
    else setText(value == null ? '' : String(value))
  }
  return (
    <input
      className={styles.inlineInput}
      style={{ width: 120, flex: 'none', textAlign: 'right' }}
      inputMode="decimal"
      value={text}
      placeholder="不限"
      onChange={(e) => setText(e.target.value.replace(/[^\d.]/g, ''))}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && commit()}
      aria-label="单笔金额上限"
    />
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
