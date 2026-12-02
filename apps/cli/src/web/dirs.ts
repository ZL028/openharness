import { existsSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, parse, resolve } from 'node:path'
import type { DirListing } from '@openharness/protocol'

const HIDDEN = new Set(['node_modules', '$RECYCLE.BIN', 'System Volume Information'])

/**
 * Directory names for the workspace picker. Only lists folders (never file names or contents);
 * the RPC socket that exposes this is token- and Origin-checked like every other method.
 */
export function listDirs(path?: string): DirListing {
  if (!path?.trim()) {
    const home = homedir()
    const roots = process.platform === 'win32' ? 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((d) => `${d}:\\`).filter((d) => existsSync(d)) : ['/']
    const desktop = join(home, 'Desktop')
    const quick = [home, ...(existsSync(desktop) ? [desktop] : []), ...roots]
    return { path: '', parent: null, dirs: quick.map((p) => ({ name: p === home ? `主目录 (${p})` : p === desktop ? '桌面' : p, path: p })) }
  }
  const full = resolve(path)
  if (!existsSync(full) || !statSync(full).isDirectory()) throw new Error(`不是文件夹：${full}`)
  let entries: string[] = []
  try {
    entries = readdirSync(full, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !HIDDEN.has(e.name))
      .map((e) => e.name)
      .toSorted((a, b) => a.localeCompare(b, 'zh-CN'))
  } catch {
    // unreadable (permissions): show it as empty
  }
  const isRoot = parse(full).root === full
  return { path: full, parent: isRoot ? '' : dirname(full), dirs: entries.slice(0, 500).map((name) => ({ name, path: join(full, name) })) }
}
