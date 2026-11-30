import { stat } from 'node:fs/promises'
import { defineTool } from '@openharness/core'
import { rgPath } from '@vscode/ripgrep'
import { z } from 'zod'
import { resolvePath } from './paths.ts'
import { runProcess } from './process.ts'

const MAX_FILES = 200

/** The packaged ripgrep binary, so no system install is required. */
export const RIPGREP_PATH = process.env.OPENHARNESS_RG_PATH || rgPath

async function searchRoot(cwd: string, path: string | undefined): Promise<string | { error: string }> {
  const root = resolvePath(cwd, path ?? '.')
  const info = await stat(root).catch(() => null)
  if (!info) return { error: `Path not found: ${root}` }
  return root
}

export const globTool = defineTool({
  name: 'glob',
  description: `Find files by glob pattern (e.g. "**/*.ts", "src/**/test_*.py"). Respects .gitignore. Returns paths relative to the search directory, at most ${MAX_FILES}.`,
  schema: z.object({
    pattern: z.string().describe('Glob pattern matched against file paths'),
    path: z.string().optional().describe('Directory to search (default: working directory)'),
  }),
  concurrencySafe: true,
  label: (input) => input.pattern,
  async execute(input, context) {
    const root = await searchRoot(context.cwd, input.path)
    if (typeof root !== 'string') return { content: root.error, isError: true }
    const result = await runProcess(RIPGREP_PATH, ['--files', '--hidden', '--glob', '!.git', '--glob', input.pattern], { cwd: root, signal: context.signal, timeoutMs: 60_000 })
    if (result.exitCode !== 0 && result.exitCode !== 1) return { content: `glob failed: ${result.output.trim()}`, isError: true }
    const files = result.stdout.split(/\r?\n/).filter(Boolean).map((f) => f.replaceAll('\\', '/')).toSorted()
    if (files.length === 0) return { content: 'No files matched.' }
    const shown = files.slice(0, MAX_FILES)
    const more = files.length > MAX_FILES ? `\n\n(${files.length - MAX_FILES} more files not shown; narrow the pattern or path.)` : ''
    return { content: shown.join('\n') + more }
  },
})

export const grepTool = defineTool({
  name: 'grep',
  description: 'Search file contents with a regular expression (ripgrep / Rust regex syntax). Respects .gitignore. output_mode "files_with_matches" (default) lists files, "content" shows matching lines with line numbers, "count" shows match counts per file.',
  schema: z.object({
    pattern: z.string().describe('Regular expression'),
    path: z.string().optional().describe('File or directory to search (default: working directory)'),
    glob: z.string().optional().describe('Only search files matching this glob, e.g. "*.ts"'),
    case_insensitive: z.boolean().optional(),
    output_mode: z.enum(['files_with_matches', 'content', 'count']).optional(),
    context: z.number().int().min(0).max(20).optional().describe('Lines of context around matches (content mode)'),
    max_results: z.number().int().min(1).max(2000).optional().describe('Maximum lines of output (default 200)'),
  }),
  concurrencySafe: true,
  label: (input) => input.pattern,
  async execute(input, context) {
    const root = await searchRoot(context.cwd, input.path)
    if (typeof root !== 'string') return { content: root.error, isError: true }
    const mode = input.output_mode ?? 'files_with_matches'
    const args = ['--hidden', '--glob', '!.git', '--color', 'never', '--max-columns', '400', '--max-columns-preview']
    if (mode === 'files_with_matches') args.push('--files-with-matches')
    else if (mode === 'count') args.push('--count')
    else {
      args.push('--line-number', '--no-heading')
      if (input.context) args.push('--context', String(input.context))
    }
    if (input.case_insensitive) args.push('--ignore-case')
    if (input.glob) args.push('--glob', input.glob)
    args.push('--regexp', input.pattern, '--', root)
    const result = await runProcess(RIPGREP_PATH, args, { cwd: context.cwd, signal: context.signal, timeoutMs: 60_000 })
    if (result.exitCode === 1) return { content: 'No matches found.' }
    if (result.exitCode !== 0) return { content: `grep failed: ${result.output.trim()}`, isError: true }
    const lines = result.stdout.split(/\r?\n/).filter(Boolean)
    const max = input.max_results ?? 200
    const more = lines.length > max ? `\n\n(${lines.length - max} more lines not shown; narrow the search.)` : ''
    return { content: lines.slice(0, max).join('\n') + more }
  },
})
