import type { DirListing } from '@openharness/protocol'
import clsx from 'clsx'
import { Check, ChevronDown, ChevronRight, Folder, FolderOpen, HardDrive, Monitor, X } from 'lucide-react'
import { Popover } from 'radix-ui'
import { useEffect, useMemo, useState } from 'react'
import { listDirs, useStore } from '../store.ts'
import styles from '../App.module.css'

interface DesktopBridge {
  pickFolder(defaultPath?: string): Promise<string | null>
}

const desktop = (window as unknown as { openharnessDesktop?: DesktopBridge }).openharnessDesktop

export function folderName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}

/** Clickable path segments: "此电脑 › C: › Users › ROG". */
function crumbs(path: string): Array<{ label: string; path: string }> {
  if (!path) return [{ label: '此电脑', path: '' }]
  const windows = /^[a-z]:/i.test(path)
  const parts = path.split(/[\\/]/).filter(Boolean)
  const out = [{ label: '此电脑', path: '' }]
  let acc = windows ? '' : '/'
  for (const [i, part] of parts.entries()) {
    acc = windows ? (i === 0 ? `${part}\\` : `${acc.replace(/\\$/, '')}\\${part}`) : `${acc.replace(/\/$/, '')}/${part}`
    out.push({ label: part, path: acc })
  }
  return out
}

/** Workspace chip in the composer. Locked once a session exists: a session's cwd never changes. */
/** Folder picker. By default it sets the next session's folder; `onChoose` + `children` reuse it elsewhere (e.g. adding a project). */
export function WorkspacePicker({ value, locked, onChoose, children, side = 'top' }: { value: string; locked: boolean; onChoose?: (path: string) => void; children?: React.ReactNode; side?: 'top' | 'bottom' | 'right' }) {
  const sessions = useStore((s) => s.sessions)
  const hidden = useStore((s) => s.settings?.hiddenWorkspaces)
  const { setNextSession, updateSettings } = useStore.getState()
  const [open, setOpen] = useState(false)
  const [browsing, setBrowsing] = useState<DirListing | null>(null)
  const [error, setError] = useState<string>()

  const recent = useMemo(() => {
    const skip = new Set((hidden ?? []).map((p) => p.toLowerCase()))
    const seen = new Set<string>()
    return [value, ...sessions.map((s) => s.cwd)].filter((p) => {
      const key = p.toLowerCase()
      if (!p || seen.has(key) || (p !== value && skip.has(key))) return false
      seen.add(key)
      return true
    }).slice(0, 8)
  }, [sessions, value, hidden])

  const choose = (path: string) => {
    if (onChoose) onChoose(path)
    else setNextSession({ cwd: path })
    setOpen(false)
  }
  const browse = async (path?: string) => {
    try {
      setError(undefined)
      setBrowsing(await listDirs(path))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }
  const forget = (path: string) => void updateSettings({ hiddenWorkspaces: [...(hidden ?? []), path] })

  useEffect(() => {
    if (!open) {
      setBrowsing(null)
      setError(undefined)
    }
  }, [open])

  if (locked) {
    return (
      <span className={clsx(styles.chip, styles.chipStatic)} title={`工作区：${value}（创建后不可更改）`}>
        <Folder size={13} /> {folderName(value)}
      </span>
    )
  }

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        {children ?? (
          <button type="button" className={styles.chip} title={value}>
            <Folder size={13} /> {folderName(value)} <ChevronDown size={12} />
          </button>
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className={clsx('floating', styles.folderPanel)} side={side} align="start" sideOffset={10}>
          {browsing ? (
            <>
              <div className={styles.crumbs}>
                {crumbs(browsing.path).map((c, i, all) => (
                  <span key={c.path || 'root'} className={styles.crumb}>
                    <button type="button" className={clsx(i === all.length - 1 && styles.crumbOn)} onClick={() => void browse(c.path || undefined)}>
                      {c.label}
                    </button>
                    {i < all.length - 1 && <ChevronRight size={12} />}
                  </span>
                ))}
              </div>
              <div className={styles.folderScroll}>
                <div className={styles.groupCard}>
                  {browsing.dirs.length === 0 && <div className={styles.folderEmpty}>没有子文件夹</div>}
                  {browsing.dirs.map((dir) => (
                    <button type="button" key={dir.path} className={styles.folderRow} onClick={() => void browse(dir.path)}>
                      {browsing.path ? <Folder size={16} className={styles.folderIcon} /> : dir.name === '桌面' ? <Monitor size={16} className={styles.folderIcon} /> : <HardDrive size={16} className={styles.folderIcon} />}
                      <span className={styles.folderName}>{dir.name}</span>
                      <ChevronRight size={14} className={styles.panelChevron} />
                    </button>
                  ))}
                </div>
              </div>
              <div className={styles.folderFooter}>
                <button type="button" className={styles.secondaryButton} onClick={() => setBrowsing(null)}>
                  返回
                </button>
                <button type="button" className={styles.primaryButton} disabled={!browsing.path} onClick={() => choose(browsing.path)}>
                  使用此文件夹
                </button>
              </div>
            </>
          ) : (
            <>
              <div className={styles.groupTitle}>最近使用</div>
              <div className={styles.groupCard}>
                {recent.map((path) => (
                  <div key={path} className={styles.folderRow} role="button" tabIndex={0} onClick={() => choose(path)} onKeyDown={(e) => e.key === 'Enter' && choose(path)} title={path}>
                    <Folder size={16} className={styles.folderIcon} />
                    <span className={styles.folderName}>
                      {folderName(path)}
                      <small>{path}</small>
                    </span>
                    {path === value ? (
                      <Check size={15} className={styles.check} />
                    ) : (
                      <button
                        type="button"
                        className={styles.folderRemove}
                        title="从最近使用中移除（不会删除文件夹）"
                        onClick={(e) => {
                          e.stopPropagation()
                          forget(path)
                        }}
                      >
                        <X size={13} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
              <div className={styles.groupCard} style={{ marginTop: 8 }}>
                <button
                  type="button"
                  className={clsx(styles.folderRow, styles.folderAction)}
                  onClick={() =>
                    desktop
                      ? void desktop.pickFolder(value).then((path) => {
                          if (path) choose(path)
                        })
                      : void browse(value)
                  }
                >
                  <FolderOpen size={16} /> {desktop ? '选择文件夹…' : '浏览文件夹…'}
                </button>
              </div>
            </>
          )}
          {error && <div className={styles.pickerError}>{error}</div>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
