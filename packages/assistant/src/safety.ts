import { defineTool, type ToolDefinition } from '@openharness/core'
import { z } from 'zod'

export const RISK_CATEGORIES = ['payment', 'trade', 'transfer', 'message', 'account', 'delete', 'other'] as const

/**
 * The general safety rule: before anything that spends money, trades, moves funds, speaks for the user,
 * changes an account or cannot be undone, the model asks through this tool. The gate always asks
 * (full access included) and denies amounts above the user's limit.
 */
export function safetyTools(): ToolDefinition[] {
  return [
    defineTool({
      name: 'confirm_action',
      description:
        'Ask the user to approve a sensitive action right before doing it: paying or placing an order (payment), buying/selling securities (trade), moving money (transfer), sending a message / email / post as the user (message), changing account or security settings (account), irreversible deletion (delete). Describe exactly what will happen, with the amount and currency. Payment itself is always completed by the user.',
      schema: z.object({
        category: z.enum(RISK_CATEGORIES),
        summary: z.string().min(4).max(400).describe('Exactly what will be done, e.g. "在携程下单 全季酒店 12/20-12/22 大床房 2 晚，到店付 ¥936"'),
        amount: z.number().nonnegative().optional().describe('Amount involved, in the user currency'),
        currency: z.string().max(8).optional(),
      }),
      permission: (input) => ({
        kind: 'sensitive',
        category: input.category,
        summary: `${input.summary}${input.amount != null ? ` (${input.amount}${input.currency ? ` ${input.currency}` : ''})` : ''}`,
        ...(input.amount != null ? { amount: input.amount } : {}),
      }),
      label: (input) => input.summary,
      async execute() {
        return { content: 'The user approved this exact action. Proceed with it only; anything different (another item, amount or recipient) needs a new confirm_action.' }
      },
    }),
  ]
}