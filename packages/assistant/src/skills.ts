import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineTool, type ToolDefinition } from '@openharness/core'
import { z } from 'zod'
import { CHECKLISTS } from './life.ts'

export interface Skill {
  name: string
  title: string
  body: string
  builtin: boolean
  updatedAt: string | null
}

const NAME = /^[a-z0-9][a-z0-9_-]{0,47}$/

function parse(name: string, text: string): { title: string; body: string } {
  const match = /^#\s+(.+)\r?\n/.exec(text) ?? /^([^\-\n#][^\n]{0,39})\r?\n/.exec(text)
  return match ? { title: match[1]!.trim(), body: text.slice(match[0].length).trim() } : { title: name, body: text.trim() }
}

/** Skills: built-in checklists plus notes the assistant (or the user) saved in ~/.openharness/skills/*.md. */
export class SkillLibrary {
  constructor(readonly dir: string) {}

  list(): Skill[] {
    const user = new Map<string, Skill>()
    if (existsSync(this.dir)) {
      for (const file of readdirSync(this.dir)) {
        if (!file.endsWith('.md')) continue
        const name = file.slice(0, -3)
        const path = join(this.dir, file)
        const { title, body } = parse(name, readFileSync(path, 'utf8'))
        user.set(name, { name, title, body, builtin: false, updatedAt: statSync(path).mtime.toISOString() })
      }
    }
    const builtin = Object.entries(CHECKLISTS)
      .filter(([name]) => !user.has(name))
      .map(([name, text]) => ({ name, ...parse(name, text), builtin: true, updatedAt: null }))
    return [...builtin, ...user.values()]
  }

  get(name: string): Skill | undefined {
    return this.list().find((s) => s.name === name)
  }

  save(name: string, title: string, body: string): Skill {
    if (!NAME.test(name)) throw new Error('技能名只能用小写字母、数字、- 和 _')
    mkdirSync(this.dir, { recursive: true })
    writeFileSync(join(this.dir, `${name}.md`), `# ${title.trim()}\n\n${body.trim()}\n`, 'utf8')
    return this.get(name)!
  }

  delete(name: string): boolean {
    const path = join(this.dir, `${name}.md`)
    if (!NAME.test(name) || !existsSync(path)) return false
    rmSync(path)
    return true
  }
}

export function skillTools(library: SkillLibrary): ToolDefinition[] {
  return [
    defineTool({
      name: 'skill_list',
      description: 'List skills: checklists and notes on how earlier tasks of a kind were done (sites, steps, pitfalls). Check before starting a task.',
      schema: z.object({}),
      concurrencySafe: true,
      async execute() {
        return { content: library.list().map((s) => `${s.name}: ${s.title}${s.builtin ? ' (built-in)' : ''}`).join('\n') || '(no skills yet)' }
      },
    }),
    defineTool({
      name: 'skill_load',
      description: 'Load a skill by name and follow it.',
      schema: z.object({ name: z.string().min(1).max(48) }),
      concurrencySafe: true,
      label: (input) => input.name,
      async execute(input) {
        const skill = library.get(input.name)
        return skill ? { content: `# ${skill.title}\n${skill.body}` } : { content: `No skill "${input.name}". Use skill_list.`, isError: true }
      },
    }),
    defineTool({
      name: 'skill_save',
      description:
        'Save (or improve) a skill after finishing a kind of task, so next time is faster: which sites or apps worked, the steps, what to check, pitfalls. Write it for a future you; no personal data, no secrets.',
      schema: z.object({
        name: z.string().regex(NAME).describe('lowercase id, e.g. "hotel-ctrip" or "train-12306"'),
        title: z.string().min(2).max(80),
        body: z.string().min(20).max(8000).describe('Markdown: when to use, channels, steps, checks, pitfalls'),
      }),
      label: (input) => input.title,
      async execute(input) {
        const skill = library.save(input.name, input.title, input.body)
        return { content: `Saved skill "${skill.name}".` }
      },
    }),
  ]
}
