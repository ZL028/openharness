import { defineTool, type ToolDefinition } from '@openharness/core'
import { z } from 'zod'
import { DesktopHelper } from './helper.ts'

interface WindowInfo {
  handle: number
  title: string
  process: string
  pid: number
  x: number
  y: number
  width: number
  height: number
  minimized: boolean
}

interface Shot {
  data: string
  width: number
  height: number
  originX: number
  originY: number
  scale: number
}

const windowParam = z.string().describe('Window handle, exact or partial title, or process name (from desktop_windows)')

const WORKFLOW = 'Typical loop: desktop_windows → desktop_inspect (or desktop_screenshot) → act with element refs → inspect again to verify.'

/** Desktop control tools for Windows. Reading is free; acting needs approval unless the session has full access. */
export function desktopTools(helper = new DesktopHelper()): ToolDefinition[] {
  const windows = defineTool({
    name: 'desktop_windows',
    description: `List visible top-level windows on the Windows desktop (handle, process, title, position). ${WORKFLOW}`,
    schema: z.object({}),
    concurrencySafe: true,
    async execute(_input, context) {
      const list = await helper.request<WindowInfo[] | WindowInfo>('windows', {}, { signal: context.signal })
      const rows = (Array.isArray(list) ? list : [list]).map(
        (w) => `${w.handle} | ${w.process} | ${w.title} | ${w.minimized ? 'minimized' : `${w.x},${w.y} ${w.width}x${w.height}`}`,
      )
      return { content: rows.length ? `handle | process | title | bounds\n${rows.join('\n')}` : 'No visible windows.' }
    },
  })

  const inspect = defineTool({
    name: 'desktop_inspect',
    description: `Read a window's UI Automation tree: every visible control with a ref (e.g. [e12]), type, name, value and state. Refs are valid until the next inspect. Prefer this over screenshots: it is precise and cheap. ${WORKFLOW}`,
    schema: z.object({
      window: windowParam,
      max_depth: z.number().int().min(1).max(30).optional(),
      max_nodes: z.number().int().min(10).max(2000).optional().describe('Default 400'),
    }),
    concurrencySafe: true,
    label: (input) => input.window,
    async execute(input, context) {
      return { content: await helper.request<string>('inspect', input, { signal: context.signal, timeoutMs: 60_000 }) }
    },
  })

  const screenshot = defineTool({
    name: 'desktop_screenshot',
    description: 'Capture a window (brought to the front first) or the whole screen as an image. Use it when the accessibility tree is not enough (custom-drawn apps, games, canvases, checking visual layout). Coordinates in the image can be passed to desktop_click together with the same window.',
    schema: z.object({
      window: windowParam.optional(),
      max_width: z.number().int().min(320).max(2560).optional().describe('Downscale to this width (default 1280)'),
    }),
    label: (input) => input.window ?? 'screen',
    async execute(input, context) {
      const shot = await helper.request<Shot>('screenshot', input, { signal: context.signal, timeoutMs: 60_000 })
      return {
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: shot.data } },
          { type: 'text', text: `Screenshot ${shot.width}x${shot.height} of ${input.window ?? 'the screen'} (screen origin ${shot.originX},${shot.originY}, scale ${shot.scale.toFixed(3)}).` },
        ],
      }
    },
  })

  const click = defineTool({
    name: 'desktop_click',
    description: 'Click a control by ref (from the latest desktop_inspect; buttons, menu items, list items and checkboxes are activated through UI Automation without moving the mouse), or click at x/y coordinates of the latest desktop_screenshot of `window`.',
    schema: z.object({
      ref: z.string().optional(),
      window: windowParam.optional(),
      x: z.number().optional(),
      y: z.number().optional(),
      button: z.enum(['left', 'right']).optional(),
      double: z.boolean().optional(),
      mouse: z.boolean().optional().describe('Force a real mouse click on the ref instead of UI Automation'),
    }),
    label: (input) => input.ref ?? `${input.window ?? ''} @${input.x},${input.y}`,
    permission: (input) => ({ kind: 'desktop', action: 'click', summary: `click ${input.ref ?? `${input.x},${input.y}`}${input.window ? ` in ${input.window}` : ''}` }),
    async execute(input, context) {
      return { content: await helper.request<string>('click', input, { signal: context.signal }) }
    },
  })

  const type = defineTool({
    name: 'desktop_type',
    description: 'Type text (any language) into the control `ref` or the focused control of `window`. With replace=true and a ref that supports values, the content is replaced instead of typed. Newlines press Enter.',
    schema: z.object({
      text: z.string(),
      ref: z.string().optional(),
      window: windowParam.optional(),
      replace: z.boolean().optional(),
    }),
    label: (input) => input.text.slice(0, 80),
    permission: (input) => ({ kind: 'desktop', action: 'type', summary: `type "${input.text.slice(0, 60)}"${input.ref ? ` into ${input.ref}` : ''}` }),
    async execute(input, context) {
      return { content: await helper.request<string>('type', input, { signal: context.signal, timeoutMs: 120_000 }) }
    },
  })

  const key = defineTool({
    name: 'desktop_key',
    description: 'Send keys to `window` (or the foreground window) using SendKeys syntax: ^ = Ctrl, % = Alt, + = Shift, {ENTER}, {TAB}, {ESC}, {F4}, {DOWN}; e.g. "^s" saves, "%{F4}" closes, "^a" selects all.',
    schema: z.object({ keys: z.string().min(1), window: windowParam.optional() }),
    label: (input) => input.keys,
    permission: (input) => ({ kind: 'desktop', action: 'key', summary: `press ${input.keys}${input.window ? ` in ${input.window}` : ''}` }),
    async execute(input, context) {
      return { content: await helper.request<string>('key', input, { signal: context.signal }) }
    },
  })

  const launch = defineTool({
    name: 'desktop_launch',
    description: 'Start a desktop program (e.g. "notepad", "calc", a full path, or a document to open with its default app). Then use desktop_windows to find its window.',
    schema: z.object({ program: z.string().min(1), args: z.array(z.string()).optional() }),
    label: (input) => [input.program, ...(input.args ?? [])].join(' '),
    permission: (input) => ({ kind: 'desktop', action: 'launch', summary: `launch ${input.program}` }),
    async execute(input, context) {
      return { content: await helper.request<string>('launch', input, { signal: context.signal }) }
    },
  })

  return [windows, inspect, screenshot, click, type, key, launch] as ToolDefinition[]
}
