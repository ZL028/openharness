import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface OutputLimits {
  /** Maximum characters of a text result kept in the model context. */
  maxChars: number
  headChars: number
  tailChars: number
}

export const DEFAULT_OUTPUT_LIMITS: OutputLimits = { maxChars: 30_000, headChars: 20_000, tailChars: 8_000 }

/**
 * Keeps the head and tail of an oversized result in context and spills the
 * full text to a file the model can read or grep later.
 */
export function limitOutput(text: string, options: { limits?: OutputLimits; spillDir?: string; name: string }): string {
  const limits = options.limits ?? DEFAULT_OUTPUT_LIMITS
  if (text.length <= limits.maxChars) return text
  let location = ''
  if (options.spillDir) {
    mkdirSync(options.spillDir, { recursive: true })
    const file = join(options.spillDir, `${options.name}.txt`)
    writeFileSync(file, text, 'utf8')
    location = ` Full output saved to ${file}; use read or grep on it if you need the omitted part.`
  }
  const omitted = text.length - limits.headChars - limits.tailChars
  return `${text.slice(0, limits.headChars)}\n\n[... ${omitted} characters omitted.${location} ...]\n\n${text.slice(-limits.tailChars)}`
}
