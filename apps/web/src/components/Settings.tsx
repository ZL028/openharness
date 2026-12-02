import clsx from 'clsx'
import { Bell, KeyRound, Monitor, Moon, Settings2, Sun } from 'lucide-react'
import { Popover } from 'radix-ui'
import { useSettings, type FontSize, type ThemePreference } from '../settings.ts'
import styles from '../App.module.css'
import { openModelsDialog } from './ModelsDialog.tsx'

const THEMES: Array<[ThemePreference, string, typeof Sun]> = [
  ['system', '跟随系统', Monitor],
  ['light', '亮色', Sun],
  ['dark', '暗色', Moon],
]
const SIZES: Array<[FontSize, string]> = [
  ['small', '小'],
  ['medium', '中'],
  ['large', '大'],
]

export function SettingsButton() {
  const { theme, fontSize, notifications, setTheme, setFontSize, setNotifications } = useSettings()
  const toggleNotifications = async () => {
    if (notifications) return setNotifications(false)
    if (!('Notification' in window)) return
    const permission = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission
    setNotifications(permission === 'granted')
  }
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button type="button" className={styles.footerButton}>
          <Settings2 size={15} /> 设置
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className={clsx('floating', styles.settings)} side="top" align="start" sideOffset={8}>
          <div className={styles.settingsRow}>
            <span>外观</span>
            <div className={styles.segmented}>
              {THEMES.map(([value, label, Icon]) => (
                <button type="button" key={value} title={label} className={clsx(styles.segment, theme === value && styles.segmentActive)} onClick={() => setTheme(value)}>
                  <Icon size={13} /> {label}
                </button>
              ))}
            </div>
          </div>
          <div className={styles.settingsRow}>
            <span>字号</span>
            <div className={styles.segmented}>
              {SIZES.map(([value, label]) => (
                <button type="button" key={value} className={clsx(styles.segment, fontSize === value && styles.segmentActive)} onClick={() => setFontSize(value)}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className={styles.settingsRow}>
            <span>
              <Bell size={13} /> 后台通知
            </span>
            <button type="button" role="switch" aria-checked={notifications} className={clsx(styles.switch, notifications && styles.switchOn)} onClick={() => void toggleNotifications()}>
              <span />
            </button>
          </div>
          <button type="button" className={styles.footerButton} onClick={() => openModelsDialog()}>
            <KeyRound size={14} /> 模型与密钥
          </button>
          <p className={styles.settingsHint}>窗口在后台时，有审批或提问会闪烁标题；开启后还会发送系统通知。</p>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
