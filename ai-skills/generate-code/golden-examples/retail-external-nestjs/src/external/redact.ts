// 応答の伏せ字の土台 (#1653)。工程の responseRedaction・流しの relay.redaction を写した宣言を受け取り、
// 応答の本体 (流しなら data: の行 1 本) の中の文字を行ごとに伏せる関数を返す。
// 設計の値を持たない (プロジェクトに 1 つ。そのまま写す)。意味の正本は Harmony の shared/src/responseRedaction.ts (applyResponseRedaction・redactStreamLine)。
// 試験 (test/redact.test.ts) が、同じ入力で正本と同じ結果になることを確かめる。

export interface ResponseRedaction {
  preset?: 'secretLike';
  patterns?: string[];
  ignoreCase?: boolean;
  scope?: 'line' | 'match';
  replacement?: string;
  fields?: string[];
  terminal?: boolean;
}

export const DEFAULT_REDACTION_REPLACEMENT = '[伏せた]';

/** 秘密を表す語 (語の組・複数形の s を許すか)。語の中の一部 (monkey= の key=・Tokenizer の Token) には合わない */
const SECRET_WORDS: ReadonlyArray<[string[], boolean]> = [
  [['password'], true], [['passwd'], false], [['passphrase'], true], [['secret'], true], [['token'], false], [['credential'], true], [['authorization'], false],
  [['api', 'key'], true], [['access', 'key'], true], [['private', 'key'], true], [['client', 'secret'], true],
];
const cap = (w: string): string => w[0].toUpperCase() + w.slice(1);
/** 語の書き方 (小文字・大文字・PascalCase・camelCase。語の組は _ - で区切ってもよい) を、語の切れ目つきの型にする */
function wordSource(parts: string[], plural: boolean, suffix = ''): string {
  const sep = '[_-]?';
  const lower = parts.join(sep);
  const upper = parts.map((p) => p.toUpperCase()).join(sep);
  const pascal = parts.map(cap).join(sep);
  const camel = [parts[0], ...parts.slice(1).map(cap)].join(sep);
  const end = (upperCase: boolean) => (suffix ? suffix : `${plural ? (upperCase ? 'S?' : 's?') : ''}(?![${upperCase ? 'A-Za-z' : 'a-z'}])`);
  const forms = [`(?<![A-Za-z])${lower}${end(false)}`, `(?<![A-Za-z])${upper}${end(true)}`, `(?<![A-Z])${pascal}${end(false)}`];
  if (camel !== lower) forms.push(`(?<![A-Za-z])${camel}${end(false)}`);
  return forms.map((f) => `(?:${f})`).join('|');
}
/** 欄の名前が秘密を表すか (preset のとき) */
export const SECRET_KEY_SOURCE = SECRET_WORDS.map(([w, pl]) => wordSource(w, pl)).join('|');

/** preset secretLike の型 (どれも大文字と小文字を区別する) */
export const SECRET_LIKE_PATTERNS: ReadonlyArray<{ source: string; ignoreCase: boolean }> = [
  { source: SECRET_WORDS.filter(([w]) => w[0] !== 'authorization').map(([w, pl]) => wordSource(w, pl)).join('|'), ignoreCase: false },
  { source: `${wordSource(['key'], false, '=[^\\s&\'"]{8,}')}|${wordSource(['bearer'], false, '\\s')}|${wordSource(['pass'], false, '\\s*[:=]')}|${wordSource(['authorization'], false, '\\s*[:=]')}`, ignoreCase: false },
  { source: '-----BEGIN [A-Z ]*PRIVATE KEY-----', ignoreCase: false },
  { source: '\\bsk-[A-Za-z0-9_-]{12,}|\\b(?:pk|rk)-[A-Za-z0-9_-]{16,}|\\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}|\\bAIza[0-9A-Za-z_-]{35}|\\bgh[pousr]_[A-Za-z0-9]{20,}|\\bgithub_pat_[A-Za-z0-9_]{20,}|\\bxox[abeoprs]-[A-Za-z0-9-]{10,}|\\bxapp-\\d-[A-Za-z0-9-]{10,}|\\bnpm_[A-Za-z0-9]{36}\\b|\\b(?:AKIA|ASIA)[0-9A-Z]{16}\\b|\\beyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{5,}', ignoreCase: false },
  { source: ':\\/\\/[^/\\s:@]*:[^/\\s@$<{]+@', ignoreCase: false },
  { source: '(?<![A-Za-z0-9])(?!(?:[0-9a-f]{40}|[0-9A-F]{40}|[0-9a-f]{64}|[0-9A-F]{64})(?![A-Za-z0-9]))[A-Za-z0-9]{40,}', ignoreCase: false },
  { source: '(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*[0-9])[A-Za-z0-9_-]{40,}', ignoreCase: false },
];

// 端末の制御の並び (OSC・DCS など・CSI・そのほかの ESC・残りの制御文字。タブ・改行・\r は残す) と、色の指定 (SGR)
const ESCAPES = /\x1b[\]P^_X][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[ -/]*[0-~]|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;
const SGR = /^\x1b\[[0-9;:]*m$/;
const FIELD = /^[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)*$/;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

// 正本との違い: 自分の型が正規表現として読めなければ、作るとき (起動のとき) に投げる (正本は点検が知らせ、その型を使わない)。空の型・道の形でない欄は、正本と同じく使わない
function lineFn(r: ResponseRedaction): (line: string) => string {
  const own = (r.patterns ?? []).filter((p) => p !== '').map((p) => new RegExp(p, r.ignoreCase === false ? '' : 'i'));
  const preset = r.preset === 'secretLike' ? SECRET_LIKE_PATTERNS.map((p) => new RegExp(p.source, p.ignoreCase ? 'i' : '')) : [];
  const rep = r.replacement ?? DEFAULT_REDACTION_REPLACEMENT;
  const global = r.scope === 'match' ? own.map((x) => new RegExp(x.source, `${x.flags}g`)) : [];
  return (line) => {
    const kept = r.terminal === true ? line.replace(ESCAPES, (e) => (SGR.test(e) ? e : '')) : line;
    const text = r.terminal === true ? kept.replace(ESCAPES, '') : line;
    const masked = () => rep + (r.terminal === true ? (kept.match(ESCAPES) ?? []).join('') : '');
    // preset はいつも行で伏せる (scope: match で語だけを置き換えると、値が残る)
    if (preset.some((re) => re.test(text))) return masked();
    if (r.scope === 'match') return global.reduce((acc, re) => acc.replace(re, (m) => (m === '' ? m : rep)), kept);
    return own.some((re) => re.test(text)) ? masked() : kept;
  };
}

interface Ctx { fn: (line: string) => string; secretKey: (key: string) => boolean; rep: string }

/** 秘密の欄の値: 文字と数を置き換える (入れ子の中も)。真偽・null はそのまま */
function maskAll(v: unknown, rep: string): unknown {
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'bigint') return rep;
  if (Array.isArray(v)) return v.map((x) => maskAll(x, rep));
  if (isRecord(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, maskAll(x, rep)]));
  return v;
}

function deep(v: unknown, c: Ctx): unknown {
  if (typeof v === 'string') return v.split('\n').map((l) => (l.endsWith('\r') ? `${c.fn(l.slice(0, -1))}\r` : c.fn(l))).join('\n');
  if (Array.isArray(v)) return v.map((x) => deep(x, c));
  if (isRecord(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, c.secretKey(k) ? maskAll(x, c.rep) : deep(x, c)]));
  return v;
}

function at(v: unknown, path: string[], c: Ctx, secret: boolean): unknown {
  if (path.length === 0) return secret ? maskAll(v, c.rep) : deep(v, c);
  if (Array.isArray(v)) return v.map((x) => at(x, path, c, secret));
  if (!isRecord(v) || !Object.hasOwn(v, path[0])) return v;
  return { ...v, [path[0]]: at(v[path[0]], path.slice(1), c, secret || c.secretKey(path[0])) };
}

/** 宣言から、応答の本体 (JSON を読んだ値か文字) を伏せる関数を作る。型は作るときに読む (誤りは起動のときに投げる) */
export function makeRedactor(r: ResponseRedaction): (body: unknown) => unknown {
  const keyRe = r.preset === 'secretLike' ? new RegExp(SECRET_KEY_SOURCE) : null;
  const c: Ctx = { fn: lineFn(r), secretKey: (k) => !!keyRe && keyRe.test(k), rep: r.replacement ?? DEFAULT_REDACTION_REPLACEMENT };
  const fields = (r.fields ?? []).filter((f) => FIELD.test(f));
  return (body) => (typeof body === 'string' || fields.length === 0 ? deep(body, c) : fields.reduce<unknown>((acc, f) => at(acc, f.split('.'), c, false), body));
}

/** 流し (SSE) の data: の行 1 本を伏せる関数を作る。行が JSON なら読んだ値に当てて JSON に戻し、JSON でなければ文字として当てる。伏せる所が無ければ元の行のまま */
export function makeStreamLineRedactor(r: ResponseRedaction): (line: string) => string {
  const redact = makeRedactor(r);
  return (line) => {
    let parsed: unknown;
    try { parsed = JSON.parse(line); } catch { return redact(line) as string; }
    const out = JSON.stringify(redact(parsed));
    return out === JSON.stringify(parsed) ? line : out;
  };
}
