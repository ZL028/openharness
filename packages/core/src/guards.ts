/**
 * Nudges the model out of loops where it repeats the same tool call with the
 * same arguments. Advisory only: the call still runs, and a reminder is
 * appended to its result at the configured repeat counts.
 */
export class RepeatToolGuard {
  readonly #thresholds: Set<number>
  readonly #counts = new Map<string, number>()

  constructor(thresholds: number[] = [3, 5, 8]) {
    this.#thresholds = new Set(thresholds)
  }

  reset(): void {
    this.#counts.clear()
  }

  record(tool: string, input: unknown): string | null {
    const key = `${tool}:${stableStringify(input)}`
    const count = (this.#counts.get(key) ?? 0) + 1
    this.#counts.set(key, count)
    if (!this.#thresholds.has(count)) return null
    return `You have called ${tool} with identical arguments ${count} times in this turn. Inspect the previous results; if they did not help, change your approach, or stop and report what is blocking you.`
  }
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined'
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>).toSorted(([a], [b]) => a.localeCompare(b))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`
}
