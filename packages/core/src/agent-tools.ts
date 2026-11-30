import { z } from 'zod'
import { defineTool, type ToolDefinition } from './tool.ts'

export const PLAN_MODE_ON = `Plan mode is active. Research the task with read-only means only (read, glob, grep, read-only shell commands, explore subagents). Do not edit files, run state-changing commands or make any other change. When you understand the task, call exit_plan_mode with a concise, concrete plan (goal, steps, files to change, how to verify) for the user to approve. If the user asked a question rather than for a change, simply answer it.`

export const PLAN_MODE_OFF = 'Plan mode is off. You may now edit files and run commands, following the approved plan if there is one.'

export const PLAN_MODE_DENIED = 'Plan mode is active, so this action is not allowed: only read-only research is permitted. When your plan is ready, call exit_plan_mode to present it to the user.'

export const exitPlanModeTool = defineTool({
  name: 'exit_plan_mode',
  description: 'Present your implementation plan to the user for approval and leave plan mode. Only use it while plan mode is active and after you have researched the task. The plan should be Markdown: the goal, concrete steps, files to change, and how you will verify the result.',
  schema: z.object({
    plan: z.string().min(1).describe('The plan in Markdown'),
  }),
  availableToSubagents: false,
  async execute(input, context) {
    if (!context.agent.planMode) return { content: 'Plan mode is not active; there is nothing to exit. Continue with the task.', isError: true }
    if (!context.interaction) {
      return { content: 'Nobody can review the plan in this session. Stay in plan mode, stop here, and give the plan as your final answer.' }
    }
    let review
    try {
      review = await context.interaction.reviewPlan(input.plan, context.signal)
    } catch {
      return { content: 'The plan review was cancelled. Stay in plan mode.', isError: true }
    }
    if (review.approved) {
      context.agent.exitPlanMode()
      return { content: 'The user approved the plan. Plan mode is now off; implement the plan and keep the todo list up to date.' }
    }
    const feedback = review.feedback?.trim()
    return { content: `The user did not approve the plan. Stay in plan mode and revise it.${feedback ? ` User feedback: ${feedback}` : ''}` }
  },
})

export const subagentTool = defineTool({
  name: 'subagent',
  description: `Delegate a self-contained task to a subagent with its own fresh context, and get back its final report. Use it to keep your own context small: broad codebase exploration, researching several independent questions, or isolated subtasks. Launch several subagents in one response to run them in parallel.
- type "explore" (default): read-only; it can read, search and run read-only commands. Explore subagents run in parallel.
- type "general": same permissions as you (writes may need user approval); runs one at a time.
The subagent sees none of this conversation: write a complete prompt with all needed context, paths and the exact output you expect. It cannot ask the user questions. Do not delegate trivial lookups you can do with one tool call.`,
  schema: z.object({
    description: z.string().min(1).describe('3-8 word summary of the task, shown to the user'),
    prompt: z.string().min(1).describe('Complete, self-contained instructions for the subagent'),
    type: z.enum(['explore', 'general']).optional().describe('Default "explore" (read-only)'),
  }),
  availableToSubagents: false,
  concurrencySafe: (input) => (input.type ?? 'explore') === 'explore',
  label: (input) => `${input.description} (${input.type ?? 'explore'})`,
  async execute(input, context) {
    if (context.agent.depth > 0) return { content: 'Subagents cannot start further subagents.', isError: true }
    const result = await context.agent.spawnSubagent({ description: input.description, prompt: input.prompt, type: input.type ?? 'explore' }, context.signal)
    const footer = `[subagent session ${result.sessionId} · ${result.reason}]`
    return { content: `${result.text.trim() || '(the subagent returned no report)'}\n\n${footer}`, isError: result.reason !== 'completed' }
  },
})

export const updateGoalTool = defineTool({
  name: 'update_goal',
  description: 'Report the outcome of the active long-running goal (only when a goal is active): "complete" once the objective is fully achieved and verified, or "blocked" when you cannot continue without the user. Include a concise summary.',
  schema: z.object({
    status: z.enum(['complete', 'blocked']),
    summary: z.string().min(1),
  }),
  availableToSubagents: false,
  async execute(input, context) {
    if (!context.agent.goal) return { content: 'No goal is active in this session; just answer normally.', isError: true }
    context.agent.setGoal(input.status, input.summary)
    return { content: input.status === 'complete' ? 'Goal marked complete. End with a short summary for the user.' : 'Goal marked blocked. Tell the user exactly what you need from them.' }
  },
})

export const agentTools: ToolDefinition[] = [subagentTool, exitPlanModeTool, updateGoalTool] as ToolDefinition[]
