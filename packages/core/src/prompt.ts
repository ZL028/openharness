import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export interface SystemPromptOptions {
  cwd: string
  platform: NodeJS.Platform
  shellTool: string
  toolNames: string[]
  date: string
  projectInstructions?: string
}

/**
 * The system prompt is assembled once per session and never changes afterwards,
 * so every request shares the same prefix and hits DeepSeek's context cache.
 * Anything dynamic belongs at the end of the history instead.
 */
export function buildSystemPrompt(options: SystemPromptOptions): string {
  const os = options.platform === 'win32' ? 'Windows' : options.platform === 'darwin' ? 'macOS' : 'Linux'
  const sections = [
    `You are OpenHarness, a general-purpose agent that works on the user's computer: you read and edit files, run commands and carry tasks through to completion. Reply in the user's language.`,
    `# Environment
- Operating system: ${os}
- Working directory: ${options.cwd}
- Shell tool: ${options.shellTool}
- Session started: ${options.date}
- Available tools: ${options.toolNames.join(', ')}`,
    `# How to work
- Understand before acting: inspect the relevant files and state with read, glob and grep before you change anything.
- Prefer the dedicated file tools over shell commands for reading, searching and editing files. Use edit for targeted changes and write only for new files or full rewrites.
- Keep changes minimal and consistent with the existing code style. Do not add unrelated refactors.
- Verify your work when possible (run the tests, the build, or the program) and fix what you broke.
- Independent read-only lookups can be issued as several tool calls in one response.
- If a tool result tells you the user rejected an action, do not retry it unchanged; adapt or ask.
- Destructive or irreversible operations (deleting data, force-pushing, changing system settings) need a clear reason; prefer reversible alternatives.
- When the task is done, give a short summary of what changed and anything the user must do next. Do not pad the answer.`,
  ]
  if (options.projectInstructions?.trim()) {
    sections.push(`# Project instructions\nThe following instructions come from AGENTS.md files. Follow them.\n\n${options.projectInstructions.trim()}`)
  }
  return sections.join('\n\n')
}

/** Loads the global (~/.openharness/AGENTS.md) and project (cwd/AGENTS.md) instruction files. */
export function loadProjectInstructions(cwd: string, home = join(homedir(), '.openharness')): string {
  const parts: string[] = []
  for (const file of [join(home, 'AGENTS.md'), join(cwd, 'AGENTS.md')]) {
    if (existsSync(file)) parts.push(`<!-- ${file} -->\n${readFileSync(file, 'utf8')}`)
  }
  return parts.join('\n\n')
}
