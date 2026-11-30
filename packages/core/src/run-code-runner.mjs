// Child process for run_code. Started with Node's permission model enabled
// (--permission, read access to this file only), so the program cannot touch
// the file system, spawn processes or start workers directly; tool calls are
// forwarded to the parent, which runs them through the normal tool pipeline.
import { createInterface } from 'node:readline'

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
const pending = new Map()
let nextId = 0
let started = false

const format = (args) => args.map((a) => (typeof a === 'string' ? a : safeJson(a))).join(' ')

function safeJson(value) {
  try {
    return JSON.stringify(value, null, 2) ?? String(value)
  } catch {
    return String(value)
  }
}

createInterface({ input: process.stdin }).on('line', async (line) => {
  const message = JSON.parse(line)
  if (message.type === 'result') {
    const settle = pending.get(message.id)
    pending.delete(message.id)
    settle?.(message)
    return
  }
  if (message.type !== 'run' || started) return
  started = true

  const tools = {}
  for (const name of message.tools) {
    tools[name] = (input = {}) =>
      new Promise((resolve, reject) => {
        const id = ++nextId
        pending.set(id, (result) => (result.isError ? reject(new Error(result.text)) : resolve(result.text)))
        send({ type: 'call', id, name, input })
      })
  }
  const available = Object.keys(tools).join(', ')
  const toolProxy = new Proxy(tools, {
    get(target, prop) {
      if (typeof prop !== 'string' || prop === 'then' || prop in target) return target[prop]
      return () => Promise.reject(new Error(`Tool "${prop}" is not available in run_code. Available: ${available}`))
    },
  })
  const programConsole = {
    log: (...args) => send({ type: 'log', text: format(args) }),
    info: (...args) => send({ type: 'log', text: format(args) }),
    warn: (...args) => send({ type: 'log', text: format(args) }),
    error: (...args) => send({ type: 'log', text: format(args) }),
  }
  try {
    const AsyncFunction = (async () => {}).constructor
    const program = new AsyncFunction('tools', 'console', message.code)
    const value = await program(toolProxy, programConsole)
    send({ type: 'done', value: value === undefined ? null : JSON.parse(safeJson(value) ?? 'null') })
  } catch (error) {
    send({ type: 'error', message: error instanceof Error ? (error.stack ?? error.message) : String(error) })
  }
})
