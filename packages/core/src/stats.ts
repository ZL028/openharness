import { addUsage, emptyUsage, type Usage } from '@openharness/llm'
import type { SessionEvent } from './events.ts'

export interface ToolStats {
  calls: number
  errors: number
  totalMs: number
}

export interface SessionStats {
  turns: number
  steps: number
  usage: Usage
  /** Share of input tokens served from the context cache. */
  cacheHitRate: number
  modelMs: number
  toolCalls: number
  toolErrors: number
  byTool: Record<string, ToolStats>
  approvals: { allowed: number; rejected: number; askedUser: number }
  compactions: number
  modelErrors: number
  turnsByReason: Record<string, number>
}

/** Price per million tokens (USD). Defaults: deepseek-flash peak rates; off-peak is half. */
export interface TokenPrices {
  cacheHit: number
  cacheMiss: number
  output: number
}

export const DEEPSEEK_FLASH_PEAK: TokenPrices = { cacheHit: 0.006, cacheMiss: 0.3, output: 1.2 }

/** Everything here is derived from the durable log, so it works for any past session. */
export function sessionStats(events: readonly SessionEvent[]): SessionStats {
  const stats: SessionStats = {
    turns: 0,
    steps: 0,
    usage: emptyUsage(),
    cacheHitRate: 0,
    modelMs: 0,
    toolCalls: 0,
    toolErrors: 0,
    byTool: {},
    approvals: { allowed: 0, rejected: 0, askedUser: 0 },
    compactions: 0,
    modelErrors: 0,
    turnsByReason: {},
  }
  for (const event of events) {
    switch (event.type) {
      case 'turn_start':
        stats.turns++
        break
      case 'assistant_message':
        if (event.interrupted) break
        stats.steps++
        stats.usage = addUsage(stats.usage, event.usage)
        stats.modelMs += event.durationMs
        break
      case 'compaction':
        stats.compactions++
        stats.usage = addUsage(stats.usage, event.usage)
        break
      case 'tool_result': {
        stats.toolCalls++
        const tool = (stats.byTool[event.name] ??= { calls: 0, errors: 0, totalMs: 0 })
        tool.calls++
        tool.totalMs += event.durationMs
        if (event.isError) {
          stats.toolErrors++
          tool.errors++
        }
        break
      }
      case 'approval':
        if (event.decision === 'allowed') stats.approvals.allowed++
        else stats.approvals.rejected++
        if (event.by === 'user') stats.approvals.askedUser++
        break
      case 'model_error':
        stats.modelErrors++
        break
      case 'turn_end':
        stats.turnsByReason[event.reason] = (stats.turnsByReason[event.reason] ?? 0) + 1
        break
      default:
        break
    }
  }
  const input = stats.usage.inputTokens + stats.usage.cacheReadTokens
  stats.cacheHitRate = input > 0 ? stats.usage.cacheReadTokens / input : 0
  return stats
}

export function estimateCostUsd(usage: Usage, prices: TokenPrices = DEEPSEEK_FLASH_PEAK): number {
  return (usage.cacheReadTokens * prices.cacheHit + usage.inputTokens * prices.cacheMiss + usage.outputTokens * prices.output) / 1_000_000
}

/** What the same tokens would cost without any cache hits: shows the saving from the cache-stable prefix. */
export function costWithoutCache(usage: Usage, prices: TokenPrices = DEEPSEEK_FLASH_PEAK): number {
  return ((usage.cacheReadTokens + usage.inputTokens) * prices.cacheMiss + usage.outputTokens * prices.output) / 1_000_000
}
