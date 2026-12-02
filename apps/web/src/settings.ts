import { create } from 'zustand'

export type ThemePreference = 'system' | 'light' | 'dark'
export type FontSize = 'small' | 'medium' | 'large'

interface Settings {
  theme: ThemePreference
  fontSize: FontSize
  sidebarOpen: boolean
  panelOpen: boolean
  notifications: boolean
  setTheme(theme: ThemePreference): void
  setFontSize(size: FontSize): void
  toggleSidebar(): void
  togglePanel(): void
  setNotifications(enabled: boolean): void
}

const KEY = 'openharness-settings'
const FONT_PX: Record<FontSize, string> = { small: '13px', medium: '14px', large: '15.5px' }

function load(): Partial<Settings> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Settings>
  } catch {
    return {}
  }
}

/** UI preferences, persisted per browser. Applying them only touches <html> attributes and CSS variables. */
export const useSettings = create<Settings>()((set, get) => {
  const saved = load()
  const persist = () => {
    const { theme, fontSize, sidebarOpen, panelOpen, notifications } = get()
    localStorage.setItem(KEY, JSON.stringify({ theme, fontSize, sidebarOpen, panelOpen, notifications }))
    apply()
  }
  return {
    theme: saved.theme ?? 'system',
    fontSize: saved.fontSize ?? 'medium',
    sidebarOpen: saved.sidebarOpen ?? true,
    panelOpen: saved.panelOpen ?? true,
    notifications: saved.notifications ?? false,
    setTheme: (theme) => (set({ theme }), persist()),
    setFontSize: (fontSize) => (set({ fontSize }), persist()),
    toggleSidebar: () => (set((s) => ({ sidebarOpen: !s.sidebarOpen })), persist()),
    togglePanel: () => (set((s) => ({ panelOpen: !s.panelOpen })), persist()),
    setNotifications: (notifications) => (set({ notifications }), persist()),
  }
})

export function apply(): void {
  const { theme, fontSize } = useSettings.getState()
  const root = document.documentElement
  root.style.colorScheme = theme === 'system' ? 'light dark' : theme
  root.style.setProperty('--font-size', FONT_PX[fontSize])
  // Desktop app: the Windows acrylic follows the OS theme unless told otherwise.
  ;(window as unknown as { openharnessDesktop?: { setTheme?: (t: ThemePreference) => void } }).openharnessDesktop?.setTheme?.(theme)
}
