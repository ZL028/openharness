import { defineTool } from '@openharness/core'
import { z } from 'zod'

export const todoItemSchema = z.object({
  content: z.string().min(1).describe('Imperative description, e.g. "Add input validation"'),
  status: z.enum(['pending', 'in_progress', 'completed']),
})

export type TodoItem = z.infer<typeof todoItemSchema>

export const todoWriteTool = defineTool({
  name: 'todo_write',
  description: `Create or replace your task list for the current work. Use it for tasks with three or more steps or when the user gives several tasks; skip it for trivial ones. Send the complete list every time. Keep exactly one item in_progress while working, mark items completed as soon as they are done, and add items you discover. Never mark an item completed if it failed or is only partly done.`,
  schema: z.object({
    todos: z.array(todoItemSchema).describe('The full, updated list'),
  }),
  concurrencySafe: false,
  label: (input) => {
    const done = input.todos.filter((t) => t.status === 'completed').length
    return `${done}/${input.todos.length} done`
  },
  async execute(input) {
    const lines = input.todos.map((t) => `${t.status === 'completed' ? '[x]' : t.status === 'in_progress' ? '[~]' : '[ ]'} ${t.content}`)
    const active = input.todos.filter((t) => t.status === 'in_progress').length
    const note = active > 1 ? '\nNote: more than one item is in_progress; focus on one at a time.' : ''
    return { content: `Todo list updated:\n${lines.join('\n') || '(empty)'}${note}` }
  },
})

export const askUserTool = defineTool({
  name: 'ask_user_question',
  description: 'Ask the user one to four short questions when a decision genuinely needs their input (ambiguous requirements, choosing between approaches with real trade-offs, missing information you cannot find yourself). Offer 2-4 concise options per question when possible; the user may also answer freely. Do not ask for permission to run tools; the approval system handles that.',
  schema: z.object({
    questions: z
      .array(
        z.object({
          question: z.string().min(1),
          options: z.array(z.string().min(1)).max(4).optional(),
        }),
      )
      .min(1)
      .max(4),
  }),
  availableToSubagents: false,
  label: (input) => input.questions.map((q) => q.question).join(' / '),
  async execute(input, context) {
    if (!context.interaction) return { content: 'No user is available to answer questions in this session. Make a reasonable assumption, state it explicitly, and continue.', isError: true }
    let answers: string[]
    try {
      answers = await context.interaction.askQuestions(input.questions, context.signal)
    } catch {
      return { content: 'The user dismissed the questions without answering.', isError: true }
    }
    return { content: input.questions.map((q, i) => `Q: ${q.question}\nA: ${answers[i]?.trim() || '(no answer)'}`).join('\n\n') }
  },
})
