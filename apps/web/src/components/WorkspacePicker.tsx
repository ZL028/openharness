import type { DirListing } from '@openharness/protocol'
import clsx from 'clsx'
import { ChevronDown, ChevronLeft, Folder, FolderOpen, HardDrive, Check } from 'lucide-react'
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

/** Workspace chip in the composer. Locked once a session exists: a session's cwd never changes. */
export function WorkspacePicker({ value, locked }: { value: string; locked: boolean }) {
  const sessions = useStore((s) => s.sessions)
  const setNextSession = useStore((s) => s.setNextSession)
  const [open, setOpen] = useState(false)
  const [browsing, setBrowsing] = useState<DirListing | null>(null)
  const [error, setError] = useState<string>()

  const recent = useMemo(() => [...new Set([value, ...sessions.map((s) => s.cwd)])].slice(0, 6), [sessions, value])
  const choose = (path: string) => {
    setNextSession({ cwd: path })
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
  useEffect(() => {
    if (!open) setBrowsing(null)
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
        <button type="button" className={styles.chip} title={value}>
          <Folder size={13} /> {folderName(value)} <ChevronDown size={12} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className={clsx('floating', styles.picker)} side="top" align="start" sideOffset={8}>
          {browsing ? (
            <>
              <div className={styles.pickerHead}>
                <button type="button" className={styles.iconButton} onClick={() => void (browsing.parent === null ? setBrowsing(null) : browse(browsing.parent || undefined))} title="上一级">
                  <ChevronLeft size={15} />
                </button>
                <span className={styles.pickerPath} title={browsing.path}>
                  {browsing.path || '此电脑'}
                </span>
              </div>
              <div className={styles.pickerList}>
                {browsing.dirs.length === 0 && <div className={styles.pickerEmpty}>没有子文件夹</div>}
                {browsing.dirs.map((dir) => (
                  <button type="button" key={dir.path} className="menuItem" onClick={() => void browse(dir.path)}>
                    {browsing.path ? <Folder size={15} /> : <HardDrive size={15} />}
                    <span className={styles.pickerName}>{dir.name}</span>
                  </button>
                ))}
              </div>
              {browsing.path && (
                <button type="button" className={styles.primaryButton} onClick={() => choose(browsing.path)}>
                  使用此文件夹
                </button>
              )}
            </>
          ) : (
            <>
              <div className="menuLabel">最近使用</div>
              {recent.map((path) => (
                <button type="button" key={path} className="menuItem" onClick={() => choose(path)} title={path}>
                  <Folder size={15} />
                  <span className={styles.pickerName}>
                    {folderName(path)}
                    <small>{path}</small>
                  </span>
                  {path === value && <Check size={14} className="menuHint" />}
                </button>
              ))}
              <div className="menuSeparator" />
              {desktop ? (
                <button
                  type="button"
                  className="menuItem"
                  onClick={() =>
                    void desktop.pickFolder(value).then((path) => {
                      if (path) choose(path)
                    })
                  }
                >
                  <FolderOpen size={15} /> 选择文件夹…
                </button>
              ) : (
                <button type="button" className="menuItem" onClick={() => void browse(value)}>
                  <FolderOpen size={15} /> 浏览文件夹…
                </button>
              )}
            </>
          )}
          {error && <div className={styles.pickerError}>{error}</div>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
