/**
 * Heuristic shell-command classification. It is a convenience layer that decides
 * when to skip or force an approval prompt; it is not a security boundary.
 */

const READ_ONLY_COMMANDS = new Set([
  'ls', 'dir', 'cat', 'type', 'head', 'tail', 'wc', 'pwd', 'echo', 'which', 'where', 'where.exe', 'whoami',
  'date', 'tree', 'rg', 'grep', 'file', 'stat', 'du', 'df', 'env', 'printenv', 'hostname', 'uname',
  'get-childitem', 'gci', 'get-content', 'gc', 'get-location', 'gl', 'select-string', 'sls', 'get-item', 'gi',
  'test-path', 'resolve-path', 'get-command', 'gcm', 'get-process', 'gps', 'get-date', 'measure-object',
  'select-object', 'where-object', 'sort-object', 'format-table', 'format-list', 'out-string', 'write-output',
  'write-host', 'format-hex', 'get-itemproperty', 'get-filehash', 'get-help', 'get-service', 'get-computerinfo',
])

const READ_ONLY_GIT = new Set(['status', 'diff', 'log', 'show', 'branch', 'remote', 'rev-parse', 'ls-files', 'blame', 'describe', 'tag', 'config'])

const VERSION_FLAGS = new Set(['-v', '--version', '-version', 'version', '--help', '-h'])

const DANGEROUS_PATTERNS: Array<[RegExp, string]> = [
  [/\brm\s+(-[a-z]*[rf][a-z]*\s+)+/i, 'recursive or forced delete (rm -r/-f)'],
  [/\bremove-item\b[^|;&]*-(recurse|r)\b/i, 'recursive delete (Remove-Item -Recurse)'],
  [/\b(del|erase)\s+[^|;&]*\/s\b/i, 'recursive delete (del /s)'],
  [/\b(rd|rmdir)\s+[^|;&]*\/s\b/i, 'recursive directory delete (rd /s)'],
  [/\b(format|diskpart|mkfs(\.\w+)?|fdisk)\b/i, 'disk formatting / partitioning'],
  [/\bdd\s+if=/i, 'raw disk write (dd)'],
  [/\b(shutdown|reboot|halt|poweroff|stop-computer|restart-computer)\b/i, 'shutdown / reboot'],
  [/\bgit\s+push\b[^|;&]*(--force|-f\b)/i, 'force push'],
  [/\bgit\s+reset\s+--hard\b/i, 'git reset --hard discards changes'],
  [/\bgit\s+clean\s+[^|;&]*-[a-z]*f/i, 'git clean deletes untracked files'],
  [/\b(curl|wget|iwr|invoke-webrequest|irm|invoke-restmethod)\b[^|]*\|\s*(sh|bash|iex|invoke-expression)\b/i, 'pipes downloaded code into a shell'],
  [/\b(iex|invoke-expression)\b/i, 'evaluates dynamic code (Invoke-Expression)'],
  [/\breg(\.exe)?\s+(delete|add)\b/i, 'modifies the Windows registry'],
  [/\bset-executionpolicy\b/i, 'changes the PowerShell execution policy'],
  [/\bchmod\s+-R\s+777\b/i, 'recursive chmod 777'],
  [/:\(\)\s*\{\s*:\|:&\s*\};:/, 'fork bomb'],
]

export function dangerousReason(command: string): string | null {
  for (const [pattern, reason] of DANGEROUS_PATTERNS) if (pattern.test(command)) return reason
  return null
}

export function isReadOnlyCommand(command: string): boolean {
  if (/[`$]\(|\$\{|<\(/.test(command)) return false
  // Any output redirection other than `2>&1` or discarding to null may write files.
  const withoutSafeRedirects = command.replace(/\d?>&\d/g, '').replace(/\d?>\s*(\$null|\/dev\/null|nul)\b/gi, '')
  if (/>/.test(withoutSafeRedirects)) return false
  const segments = withoutSafeRedirects.split(/&&|\|\||[;|\n]/).map((s) => s.trim()).filter(Boolean)
  return segments.length > 0 && segments.every(isReadOnlySegment)
}

function isReadOnlySegment(segment: string): boolean {
  const tokens = segment.split(/\s+/)
  const head = (tokens[0] ?? '').toLowerCase().replace(/^\.\\|^\.\//, '')
  const second = (tokens[1] ?? '').toLowerCase()
  if (READ_ONLY_COMMANDS.has(head)) return true
  if (head === 'git') return READ_ONLY_GIT.has(second) && !/\s-(d|D|m|M)\b|--delete|--set|--unset|--add/.test(segment)
  if (['node', 'npm', 'pnpm', 'yarn', 'python', 'python3', 'py', 'java', 'go', 'cargo', 'dotnet', 'uv', 'pip'].includes(head)) {
    return tokens.length === 2 && VERSION_FLAGS.has(second)
  }
  return false
}

/** Stable prefix used to remember "always allow" decisions, e.g. `npm test` or `git commit`. */
export function commandPrefix(command: string): string {
  const tokens = command.trim().split(/\s+/)
  const head = tokens[0] ?? ''
  const sub = tokens[1] && !tokens[1].startsWith('-') ? ` ${tokens[1]}` : ''
  return `${head}${sub}`.toLowerCase()
}
