import { agentTools, type ToolDefinition } from '@openharness/core'
import { editTool, readTool, writeTool } from './fs-tools.ts'
import { askUserTool, todoWriteTool } from './interaction-tools.ts'
import { jobTools, type JobManager } from './jobs.ts'
import { globTool, grepTool } from './search-tools.ts'
import { createShellTool, detectShell, type ShellInfo } from './shell-tool.ts'

export * from './fs-tools.ts'
export * from './interaction-tools.ts'
export * from './jobs.ts'
export * from './paths.ts'
export * from './process.ts'
export * from './search-tools.ts'
export * from './shell-tool.ts'

/** The default tool set, in a fixed order (the order is part of the cache-stable prompt prefix). */
export function builtinTools(shell: ShellInfo = detectShell(), options: { jobs?: JobManager } = {}): ToolDefinition[] {
  return [
    createShellTool(shell, options.jobs),
    ...(options.jobs ? jobTools(options.jobs) : []),
    readTool,
    writeTool,
    editTool,
    globTool,
    grepTool,
    todoWriteTool,
    askUserTool,
    ...agentTools,
  ] as ToolDefinition[]
}
