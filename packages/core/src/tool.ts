import type { ImageBlock, TextBlock, ToolResultContent, ToolSpec, Usage } from '@openharness/llm'
import { z } from 'zod'
import type { GoalStatus } from './events.ts'
import type { Interaction } from './interaction.ts'

export type PermissionRequest =
  | { kind: 'write'; paths: string[]; summary: string }
  | { kind: 'execute'; command: string; summary: string }
  /** target: the human-facing words of an action (button name, typed text), checked for paying / ordering / sending. */
  | { kind: 'mcp'; server: string; tool: string; readOnly: boolean; summary: string; target?: string }
  | { kind: 'desktop'; action: string; summary: string }
  /** Payments, trades, transfers, messages sent as the user, account changes, irreversible deletion: always asks. */
  | { kind: 'sensitive'; category: string; summary: string; amount?: number }

export interface SubagentRequest {
  description: string
  prompt: string
  /** `explore` subagents are read-only; `general` ones inherit the parent's permissions. */
  type: 'explore' | 'general'
}

export interface SubagentResult {
  sessionId: string
  text: string
  reason: string
  usage: Usage
}

/** What a tool may ask of the agent that runs it. */
export interface AgentHandle {
  readonly depth: number
  readonly planMode: boolean
  exitPlanMode(): void
  spawnSubagent(request: SubagentRequest, signal: AbortSignal): Promise<SubagentResult>
  /** Runs another tool through the full pipeline (validation, plan mode, approval), e.g. from run_code. */
  callTool(name: string, input: unknown, signal: AbortSignal): Promise<ToolResult>
  readonly goal: GoalState | undefined
  setGoal(status: GoalStatus, summary: string): void
}

export interface GoalState {
  objective: string
  status: GoalStatus
  summary?: string
}

export interface ToolContext {
  cwd: string
  sessionId: string
  callId: string
  signal: AbortSignal
  agent: AgentHandle
  /** Channel to a human; absent in headless runs and subagents. */
  interaction?: Interaction
  /** Streams partial output (e.g. a running command) to UIs. Not model-visible. */
  onOutput?: (text: string) => void
}

export interface ToolResult {
  content: string | Array<TextBlock | ImageBlock>
  isError?: boolean
}

export interface ToolDefinition<S extends z.ZodType = z.ZodType> {
  name: string
  description: string
  schema: S
  /** Raw JSON Schema sent to the model instead of one derived from `schema` (e.g. MCP tools). */
  jsonSchema?: Record<string, unknown>
  /** Whether subagents get this tool (default true). Interactive and delegation tools opt out. */
  availableToSubagents?: boolean
  /** Side-effect-free calls may run in parallel with each other. */
  concurrencySafe?: boolean | ((input: z.infer<S>) => boolean)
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
  if (tool.jsonSchema) return { name: tool.name, description: tool.description, input_schema: tool.jsonSchema }
  const schema = z.toJSONSchema(tool.schema, { io: 'input' }) as Record<string, unknown>
  delete schema.$schema
  return { name: tool.name, description: tool.description, input_schema: schema }
}

export function isConcurrencySafe(tool: ToolDefinition | undefined, input: unknown): boolean {
  if (!tool?.concurrencySafe) return false
  if (typeof tool.concurrencySafe === 'boolean') return tool.concurrencySafe
  const parsed = tool.schema.safeParse(input)
  return parsed.success && tool.concurrencySafe(parsed.data)
}

export function resultText(content: ToolResultContent): string {
  if (typeof content === 'string') return content
  return content.map((block) => (block.type === 'text' ? block.text : '[image]')).join('\n')
}
