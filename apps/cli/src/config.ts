import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { ApprovalPolicy, PermissionMode } from '@openharness/core'
import type { ReasoningEffort } from '@openharness/llm'

export function harnessHome(): string {
  return process.env.OPENHARNESS_HOME ? resolve(process.env.OPENHARNESS_HOME) : join(homedir(), '.openharness')
}

/** Loads ~/.openharness/.env and ./.env. Existing environment variables are never overridden. */
export function loadEnvFiles(): void {
  for (const file of [join(harnessHome(), '.env'), join(process.cwd(), '.env')]) {
    if (existsSync(file)) process.loadEnvFile(file)
  }
}

export interface RunConfig {
  cwd: string
  /** Provider preset id (deepseek, openai, gemini, …); see packages/llm/src/providers.ts. */
  provider: string
  model: string
  /** Provider / model given on the command line or in the environment: overrides the saved default. */
  modelOverride: boolean
  effort: ReasoningEffort
  thinking: boolean
  mode: PermissionMode
  approval: ApprovalPolicy
  apiKey: string
  baseURL: string | undefined
  showThinking: boolean
  plan: boolean
  /** Fixed auto-compaction threshold; undefined = 80% of the model's context window. */
  compactThreshold: number | undefined
  browser: boolean
  desktop: boolean
}

export interface CliOptions {
  cwd?: string
  provider?: string
  model?: string
  effort?: string
  thinking?: boolean
  mode?: string
  approval?: string
  hideThinking?: boolean
  plan?: boolean
  browser?: boolean
  desktop?: boolean
}

const EFFORTS = ['low', 'medium', 'high', 'max'] as const
const MODES = ['read-only', 'workspace-write', 'full-access'] as const
const POLICIES = ['ask', 'never'] as const

export function resolveConfig(options: CliOptions, interactive: boolean): RunConfig {
  const effort = options.effort ?? process.env.OPENHARNESS_EFFORT ?? 'high'
  const mode = options.mode ?? 'workspace-write'
  const approval = options.approval ?? (interactive ? 'ask' : 'never')
  return {
    cwd: resolve(options.cwd ?? process.cwd()),
    provider: options.provider ?? process.env.OPENHARNESS_PROVIDER ?? 'deepseek',
    model: options.model ?? process.env.OPENHARNESS_MODEL ?? 'deepseek-flash',
    modelOverride: !!(options.provider ?? options.model ?? process.env.OPENHARNESS_PROVIDER ?? process.env.OPENHARNESS_MODEL),
    effort: oneOf('--effort', effort, EFFORTS),
    thinking: options.thinking ?? true,
    mode: oneOf('--mode', mode, MODES),
    approval: oneOf('--approval', approval, POLICIES),
    apiKey: process.env.DEEPSEEK_API_KEY ?? '',
    baseURL: process.env.DEEPSEEK_BASE_URL,
    showThinking: !options.hideThinking,
    plan: options.plan ?? false,
    compactThreshold: Number(process.env.OPENHARNESS_COMPACT_TOKENS) || undefined,
    browser: options.browser ?? process.env.OPENHARNESS_BROWSER === '1',
    desktop: options.desktop ?? process.env.OPENHARNESS_DESKTOP === '1',
  }
}

function oneOf<T extends string>(flag: string, value: string, allowed: readonly T[]): T {
  if ((allowed as readonly string[]).includes(value)) return value as T
  throw new Error(`${flag} must be one of: ${allowed.join(', ')} (got "${value}")`)
}
