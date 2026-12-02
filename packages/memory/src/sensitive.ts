/**
 * Never store secrets as memories. This is a best-effort filter on top of the extraction
 * prompt (which also forbids them): API keys and tokens, ID and bank card numbers, passwords.
 */
const PATTERNS: RegExp[] = [
  /\b(sk|pk|rk|ak)-[A-Za-z0-9_-]{16,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /(?<!\d)\d{17}[\dXx](?!\d)/,
  /(?<!\d)(?:\d[ -]?){16,19}(?!\d)/,
  /(密码|口令|passwd|password|pin码|验证码|cvv)\s*[:：是为=]?\s*\S{3,}/i,
]

export function looksSensitive(text: string): boolean {
  return PATTERNS.some((p) => p.test(text))
}
