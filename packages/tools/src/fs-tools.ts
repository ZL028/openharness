import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { defineTool } from '@openharness/core'
import { z } from 'zod'
import { displayPath, resolvePath } from './paths.ts'

const MAX_LINES = 2000
const MAX_LINE_CHARS = 2000

export const readTool = defineTool({
  name: 'read',
  description: `Read a text file. Returns lines prefixed with their 1-based line number and a tab. Reads up to ${MAX_LINES} lines by default; use offset and limit for large files. Lines longer than ${MAX_LINE_CHARS} characters are truncated.`,
  schema: z.object({
    path: z.string().describe('Absolute path, or a path relative to the working directory'),
    offset: z.number().int().min(1).optional().describe('1-based line number to start from'),
    limit: z.number().int().min(1).max(10_000).optional().describe(`Number of lines to read (default ${MAX_LINES})`),
  }),
  concurrencySafe: true,
  label: (input) => input.path,
  async execute(input, context) {
    const file = resolvePath(context.cwd, input.path)
    const info = await stat(file).catch(() => null)
    if (!info) return { content: `File not found: ${file}`, isError: true }
    if (info.isDirectory()) return { content: `${file} is a directory. Use glob to list files.`, isError: true }
    const buffer = await readFile(file)
    if (buffer.subarray(0, 8000).includes(0)) return { content: `${file} looks like a binary file (${info.size} bytes); it cannot be read as text.`, isError: true }
    const lines = stripBom(buffer.toString('utf8')).split(/\r?\n/)
    if (lines.length > 1 && lines.at(-1) === '') lines.pop()
    const start = (input.offset ?? 1) - 1
    const count = input.limit ?? MAX_LINES
    if (start >= lines.length && lines.length > 0) return { content: `offset ${start + 1} is past the end of the file (${lines.length} lines).`, isError: true }
    const slice = lines.slice(start, start + count)
    const body = slice
      .map((line, i) => `${start + i + 1}\t${line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}… [line truncated]` : line}`)
      .join('\n')
    const end = start + slice.length
    const note = end < lines.length || start > 0 ? `\n\n(Showing lines ${start + 1}-${end} of ${lines.length}. Use offset/limit to read more.)` : ''
    return { content: (body || '(empty file)') + note }
  },
})

export const writeTool = defineTool({
  name: 'write',
  description: 'Create a new file or completely overwrite an existing one. Parent directories are created as needed. Prefer edit for changes to existing files.',
  schema: z.object({
    path: z.string().describe('Absolute path, or a path relative to the working directory'),
    content: z.string().describe('Full file content'),
  }),
  label: (input) => input.path,
  permission: (input, context) => {
    const file = resolvePath(context.cwd, input.path)
    return { kind: 'write', paths: [file], summary: `write ${displayPath(context.cwd, file)}` }
  },
  async execute(input, context) {
    const file = resolvePath(context.cwd, input.path)
    const existed = await stat(file).then(() => true, () => false)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, input.content, 'utf8')
    const lines = input.content === '' ? 0 : input.content.split('\n').length
    return { content: `${existed ? 'Overwrote' : 'Created'} ${displayPath(context.cwd, file)} (${lines} lines).` }
  },
})

export const editTool = defineTool({
  name: 'edit',
  description: 'Replace an exact string in a file. old_string must match the file content exactly (including indentation) and be unique unless replace_all is true; include enough surrounding lines to make it unique. Read the file first. Line endings are handled automatically.',
  schema: z.object({
    path: z.string().describe('Absolute path, or a path relative to the working directory'),
    old_string: z.string().min(1).describe('Exact text to replace'),
    new_string: z.string().describe('Replacement text'),
    replace_all: z.boolean().optional().describe('Replace every occurrence (default false)'),
  }),
  label: (input) => input.path,
  permission: (input, context) => {
    const file = resolvePath(context.cwd, input.path)
    return { kind: 'write', paths: [file], summary: `edit ${displayPath(context.cwd, file)}` }
  },
  async execute(input, context) {
    const file = resolvePath(context.cwd, input.path)
    const raw = await readFile(file, 'utf8').catch(() => null)
    if (raw === null) return { content: `File not found: ${file}. Use write to create it.`, isError: true }
    if (input.old_string === input.new_string) return { content: 'old_string and new_string are identical; nothing to change.', isError: true }

    const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : ''
    const crlf = raw.includes('\r\n')
    const text = stripBom(raw).replaceAll('\r\n', '\n')
    const oldString = input.old_string.replaceAll('\r\n', '\n')
    const newString = input.new_string.replaceAll('\r\n', '\n')
    const occurrences = text.split(oldString).length - 1
    if (occurrences === 0) return { content: `old_string was not found in ${displayPath(context.cwd, file)}. Re-read the file and copy the text exactly, including whitespace.`, isError: true }
    if (occurrences > 1 && !input.replace_all) {
      return { content: `old_string matches ${occurrences} places in ${displayPath(context.cwd, file)}. Add surrounding context to make it unique, or set replace_all.`, isError: true }
    }
    const updated = input.replace_all ? text.replaceAll(oldString, newString) : text.replace(oldString, () => newString)
    await writeFile(file, bom + (crlf ? updated.replaceAll('\n', '\r\n') : updated), 'utf8')
    return { content: `Edited ${displayPath(context.cwd, file)}: replaced ${input.replace_all ? occurrences : 1} occurrence(s).` }
  },
})

function stripBom(text: string): string {
  return text.startsWith('\uFEFF') ? text.slice(1) : text
}
