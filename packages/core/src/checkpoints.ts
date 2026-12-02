import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

export interface CheckpointFile {
  path: string
  /** false: the file did not exist before this turn (restoring deletes it). */
  existed: boolean
  /** Too large to keep a copy; cannot be restored. */
  skipped?: boolean
}

export interface Checkpoint {
  turn: number
  createdAt: string
  files: CheckpointFile[]
}

const MAX_BYTES = 20 * 1024 * 1024

interface Manifest extends Checkpoint {
  blobs: Record<string, string>
}

/**
 * Per-session file snapshots: before a tool writes a file for the first time in a turn, its previous
 * content is copied to `<dir>/<turn>/`. Restoring a turn puts every file touched in that turn or later
 * back to how it was when the turn started. Shell commands are not tracked.
 */
export class CheckpointStore {
  constructor(readonly dir: string) {}

  #manifest(turn: number): Manifest | undefined {
    const file = join(this.dir, String(turn), 'manifest.json')
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Manifest) : undefined
  }

  snapshot(turn: number, paths: string[]): void {
    const manifest = this.#manifest(turn) ?? { turn, createdAt: new Date().toISOString(), files: [], blobs: {} }
    const base = join(this.dir, String(turn))
    let changed = false
    for (const raw of paths) {
      const path = resolve(raw)
      if (manifest.files.some((f) => f.path === path)) continue
      changed = true
      if (!existsSync(path)) {
        manifest.files.push({ path, existed: false })
        continue
      }
      if (!statSync(path).isFile()) continue
      if (statSync(path).size > MAX_BYTES) {
        manifest.files.push({ path, existed: true, skipped: true })
        continue
      }
      mkdirSync(base, { recursive: true })
      const blob = `${manifest.files.length}.bin`
      copyFileSync(path, join(base, blob))
      manifest.blobs[path] = blob
      manifest.files.push({ path, existed: true })
    }
    if (!changed) return
    mkdirSync(base, { recursive: true })
    writeFileSync(join(base, 'manifest.json'), JSON.stringify(manifest), 'utf8')
  }

  list(): Checkpoint[] {
    if (!existsSync(this.dir)) return []
    return readdirSync(this.dir)
      .map(Number)
      .filter((n) => Number.isInteger(n))
      .toSorted((a, b) => a - b)
      .flatMap((turn) => {
        const m = this.#manifest(turn)
        return m ? [{ turn: m.turn, createdAt: m.createdAt, files: m.files }] : []
      })
  }

  /** Restores files touched in `turn` and later (optionally only `onlyPath`) to their state before `turn`. */
  restore(turn: number, onlyPath?: string): { restored: string[]; skipped: string[] } {
    const done = new Set<string>()
    const restored: string[] = []
    const skipped: string[] = []
    const target = onlyPath ? resolve(onlyPath) : undefined
    for (const checkpoint of this.list().filter((c) => c.turn >= turn)) {
      const manifest = this.#manifest(checkpoint.turn)!
      for (const file of manifest.files) {
        if (done.has(file.path) || (target && file.path !== target)) continue
        done.add(file.path)
        if (file.skipped) {
          skipped.push(file.path)
          continue
        }
        if (file.existed) {
          mkdirSync(dirname(file.path), { recursive: true })
          copyFileSync(join(this.dir, String(checkpoint.turn), manifest.blobs[file.path]!), file.path)
        } else rmSync(file.path, { force: true })
        restored.push(file.path)
      }
    }
    return { restored, skipped }
  }

  /** Earliest turn that touched `path`, for "revert this file". */
  firstTurn(path: string): number | undefined {
    const target = resolve(path)
    return this.list().find((c) => c.files.some((f) => f.path === target))?.turn
  }

  clear(): void {
    rmSync(this.dir, { recursive: true, force: true })
  }
}
