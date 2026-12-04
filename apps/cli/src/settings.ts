import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { harnessHome } from './config.ts'

/** User preferences that the server needs (UI-only ones stay in the browser). */
export interface AppSettings {
  /** In full-access mode, run even high-risk commands without asking. Off by default. */
  fullAccessNoConfirm: boolean
  /** Folders removed from the "recent workspaces" list (the folders themselves are untouched). */
  hiddenWorkspaces: string[]
  /** Long-term memory: recall into conversations and extract after each turn. On by default. */
  memoryEnabled: boolean
  /** Largest amount (in the user's currency) one sensitive action may involve; null = no limit, still always asks. */
  spendLimit: number | null
  /** Engineering project folders the user added (projects also come from existing sessions' folders). */
  projects: string[]
}

const DEFAULTS: AppSettings = { fullAccessNoConfirm: false, hiddenWorkspaces: [], memoryEnabled: true, spendLimit: null, projects: [] }

let cache: { file: string; mtimeMs: number; value: AppSettings } | undefined

function file(): string {
  return join(harnessHome(), 'settings.json')
}

/** Cached by mtime: cheap enough to call on every permission check. */
export function readSettings(): AppSettings {
  const path = file()
  if (!existsSync(path)) return { ...DEFAULTS }
  const mtimeMs = statSync(path).mtimeMs
  if (cache?.file === path && cache.mtimeMs === mtimeMs) return cache.value
  try {
    const value = { ...DEFAULTS, ...(JSON.parse(readFileSync(path, 'utf8')) as Partial<AppSettings>) }
    cache = { file: path, mtimeMs, value }
    return value
  } catch {
    return { ...DEFAULTS }
  }
}

export function writeSettings(patch: Partial<AppSettings>): AppSettings {
  const value = { ...readSettings(), ...patch }
  const path = file()
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  cache = undefined
  return value
}
