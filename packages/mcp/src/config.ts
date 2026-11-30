import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'

const stdioServer = z.object({
  command: z.string().min(1),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  cwd: z.string().optional(),
  disabled: z.boolean().optional(),
  /** Per-call timeout in milliseconds. */
  timeout: z.number().int().positive().optional(),
  /** Connection / startup timeout in milliseconds (first 
px runs may download the server). */
  startupTimeout: z.number().int().positive().optional(),
})

const httpServer = z.object({
  url: z.url(),
  headers: z.record(z.string(), z.string()).optional(),
  disabled: z.boolean().optional(),
  timeout: z.number().int().positive().optional(),
  startupTimeout: z.number().int().positive().optional(),
})

export const mcpServerConfig = z.union([stdioServer, httpServer])
export type McpServerConfig = z.infer<typeof mcpServerConfig>

/** Same shape as Claude Code / Cursor `mcp.json`, so existing configs can be reused. */
export const mcpConfigFile = z.object({ mcpServers: z.record(z.string(), mcpServerConfig).default({}) })

export interface LoadedMcpConfig {
  servers: Record<string, McpServerConfig>
  files: string[]
  errors: string[]
}

/** Merges `<home>/mcp.json` and `<cwd>/.openharness/mcp.json`; project entries override global ones by name. */
export function loadMcpConfig(options: { home: string; cwd: string }): LoadedMcpConfig {
  const servers: Record<string, McpServerConfig> = {}
  const files: string[] = []
  const errors: string[] = []
  for (const file of [join(options.home, 'mcp.json'), join(options.cwd, '.openharness', 'mcp.json')]) {
    if (!existsSync(file)) continue
    try {
      const parsed = mcpConfigFile.safeParse(JSON.parse(readFileSync(file, 'utf8')))
      if (!parsed.success) {
        errors.push(`${file}: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`)
        continue
      }
      Object.assign(servers, parsed.data.mcpServers)
      files.push(file)
    } catch (error) {
      errors.push(`${file}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  for (const [name, server] of Object.entries(servers)) if (server.disabled) delete servers[name]
  return { servers, files, errors }
}
