import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CheckpointStore } from '../src/index.ts'

describe('checkpoints', () => {
  it('restores files to their state before a turn, including deleting new ones', () => {
    const root = mkdtempSync(join(tmpdir(), 'oh-ckpt-'))
    const a = join(root, 'a.txt')
    const b = join(root, 'b.txt')
    writeFileSync(a, 'v0')
    const store = new CheckpointStore(join(root, '.checkpoints'))

    store.snapshot(1, [a])
    writeFileSync(a, 'v1')
    store.snapshot(1, [a]) // second write in the same turn keeps the first snapshot
    writeFileSync(a, 'v1b')
    store.snapshot(2, [a, b])
    writeFileSync(a, 'v2')
    writeFileSync(b, 'new')

    expect(store.list().map((c) => [c.turn, c.files.map((f) => f.existed)])).toEqual([
      [1, [true]],
      [2, [true, false]],
    ])
    expect(store.firstTurn(b)).toBe(2)

    expect(store.restore(2).restored.toSorted()).toEqual([a, b].toSorted())
    expect(readFileSync(a, 'utf8')).toBe('v1b')
    expect(existsSync(b)).toBe(false)

    writeFileSync(a, 'v3')
    expect(store.restore(1, a).restored).toEqual([a])
    expect(readFileSync(a, 'utf8')).toBe('v0')
    store.clear()
    expect(store.list()).toEqual([])
  })
})