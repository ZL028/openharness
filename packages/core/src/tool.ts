import type { ImageBlock, TextBlock, ToolResultContent, ToolSpec } from '@openharness/llm'
import { z } from 'zod'

export type PermissionRequest =
  | { kind: 'write'; paths: string[]; summary: string }
  | { kind: 'execute'; command: string; summary: string }

export interface ToolContext {
  cwd: string
  sessionId: string
  callId: string
  signal: AbortSignal
}

export interface ToolResult {
  content: string | Array<TextBlock | ImageBlock>
  isError?: boolean
}

export interface ToolDefinition<S extends z.ZodType = z.ZodType> {
  name: string
  description: string
  schema: S
  /** Read-only, side-effect-free tools may run in parallel with each other. */
  concurrencySafe?: boolean
  /** Returns what this call needs permission for, or null when it needs none. */
  permission?(input: z.infer<S>, context: ToolContext): PermissionRequest | null
  /** One-line label for UIs, e.g. the path or command. */
  label?(input: z.infer<S>): string
  execute(input: z.infer<S>, context: ToolContext): Promise<ToolResult>
}

export function defineTool<S extends z.ZodType>(definition: ToolDefinition<S>): ToolDefinition<S> {
  return definition
}

export function toolSpec(tool: ToolDefinition): ToolSpec {
  const schema = z.toJSONSchema(tool.schema, { io: 'input' }) as Record<string, unknown>
  delete schema.$schema
  return { name: tool.name, description: tool.description, input_schema: schema }
}

export function resultText(content: ToolResultContent): string {
  if (typeof content === 'string') return content
  return content.map((block) => (block.type === 'text' ? block.text : '[image]')).join('\n')
}
