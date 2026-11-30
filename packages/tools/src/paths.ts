import { isAbsolute, relative, resolve } from 'node:path'

export function resolvePath(cwd: string, path: string): string {
  return resolve(cwd, path)
}

/** Workspace-relative path with forward slashes for display; absolute when outside the workspace. */
export function displayPath(cwd: string, path: string): string {
  const abs = resolve(cwd, path)
  const rel = relative(cwd, abs)
  if (!rel) return '.'
  if (rel.startsWith('..') || isAbsolute(rel)) return abs.replaceAll('\\', '/')
  return rel.replaceAll('\\', '/')
}
