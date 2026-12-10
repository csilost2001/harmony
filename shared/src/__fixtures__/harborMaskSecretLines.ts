/**
 * 試験の見本: harbor の伏せ字の規則の写し (#1653)。Harmony の preset secretLike が、harbor と同じ行を伏せるかを照らす。
 * 出どころ: https://github.com/csilost2001/harbor の harbor/main
 *   server/src/common/fn.ts (maskSecretLines・maskLine・SECRET_LINE・ESCAPES・SGR) と
 *   server/src/common/secret-check.ts (findSecrets・PATTERNS・longRandom) を、規則を変えずに写した (2026-12-11)。
 * harbor の規則が変わったら、ここも写し直す。
 */
const NOT_A_PLACEHOLDER = '(?![$<{@\\[*]|[A-Za-z_][A-Za-z0-9_.]*\\(|process\\.env\\.)';
const PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/,
  /\b(?:sk-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{35})/,
  /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\bat[ad]_[A-Za-z0-9_-]{16,}/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{5,}/,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/i,
  /:\/\/[^/\s:@]*:[^/\s@$<{]+@/,
  new RegExp(`(?:password|passwd|secret|token|api[_-]?key|access[_-]?key)["']?\\s*[=:]\\s*["']?${NOT_A_PLACEHOLDER}[!-~]{8,}`, 'i'),
  new RegExp(`--(?:password|token|secret|api-key)[= ]+["']?${NOT_A_PLACEHOLDER}(?=[^\\s"']*[0-9])[^\\s"']{8,}`, 'i'),
];
const GIT_OR_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
function longRandom(line: string): boolean {
  if ((line.match(/[A-Za-z0-9]{40,}/g) ?? []).some((s) => !GIT_OR_SHA.test(s))) return true;
  return (line.match(/[A-Za-z0-9_-]{40,}/g) ?? []).some((s) => /[a-z]/.test(s) && /[A-Z]/.test(s) && /[0-9]/.test(s));
}
function looksSecret(text: string): boolean {
  if (text === '') return false;
  return text.split(/\r\n|\r|\n/).some((line) => PATTERNS.some((p) => p.test(line)) || longRandom(line));
}
const ESCAPES = /\x1b[\]P^_X][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b\[[0-?]*[ -\/]*[@-~]|\x1b[ -\/]*[0-~]|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;
const SGR = /^\x1b\[[0-9;:]*m$/;
const SECRET_LINE = /token|secret|password|key=|ata_|atd_/i;
function maskLine(line: string): string {
  const kept = line.replace(ESCAPES, (e) => (SGR.test(e) ? e : ''));
  const sgr: string[] = kept.match(ESCAPES) ?? [];
  const text = kept.replace(ESCAPES, '');
  return SECRET_LINE.test(text) || looksSecret(text) ? `[伏せた]${sgr.join('')}` : kept;
}
export function harborMaskSecretLines(v: unknown): unknown {
  if (typeof v === 'string') return v.split('\n').map(maskLine).join('\n');
  if (Array.isArray(v)) return v.map(harborMaskSecretLines);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, harborMaskSecretLines(x)]));
  return v;
}
