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

/** preset secretLike の型 (語は大文字と小文字を区別せず、形は区別する) */
export const SECRET_LIKE_PATTERNS: ReadonlyArray<{ source: string; ignoreCase: boolean }> = [
  { source: 'password|passwd|passphrase|secret|token|credential|authorization|bearer\\s', ignoreCase: true },
  { source: 'api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|key=', ignoreCase: true },
  { source: '-----BEGIN [A-Z ]*PRIVATE KEY-----', ignoreCase: false },
  { source: '\\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}|\\bAIza[0-9A-Za-z_-]{35}|\\bgh[pousr]_[A-Za-z0-9]{20,}|\\bgithub_pat_[A-Za-z0-9_]{20,}|\\bxox[abeoprs]-[A-Za-z0-9-]{10,}|\\b(?:AKIA|ASIA)[0-9A-Z]{16}\\b|\\beyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{5,}', ignoreCase: false },
  { source: ':\\/\\/[^/\\s:@]*:[^/\\s@$<{]+@', ignoreCase: false },
  { source: '(?<![A-Za-z0-9])(?!(?:[0-9a-f]{40}|[0-9a-f]{64})(?![A-Za-z0-9]))[A-Za-z0-9]{40,}', ignoreCase: false },
  { source: '(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*[0-9])[A-Za-z0-9_-]{40,}', ignoreCase: false },
];

// 端末の制御の並び (OSC・DCS など・CSI・そのほかの ESC・残りの制御文字。タブ・改行・\r は残す) と、色の指定 (SGR)
const ESCAPES = /\x1b[\]P^_X][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[ -/]*[0-~]|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;
const SGR = /^\x1b\[[0-9;:]*m$/;
const FIELD = /^[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)*$/;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function lineFn(r: ResponseRedaction): (line: string) => string {
  const own = (r.patterns ?? []).map((p) => new RegExp(p, r.ignoreCase === false ? '' : 'i'));
  const preset = r.preset === 'secretLike' ? SECRET_LIKE_PATTERNS.map((p) => new RegExp(p.source, p.ignoreCase ? 'i' : '')) : [];
  const res = [...preset, ...own];
  const rep = r.replacement ?? DEFAULT_REDACTION_REPLACEMENT;
  const dropControls = (line: string) => line.replace(ESCAPES, (e) => (SGR.test(e) ? e : ''));
  if (r.scope === 'match') {
    const global = res.map((x) => new RegExp(x.source, `${x.flags}g`));
    const sub = (line: string) => global.reduce((acc, re) => acc.replace(re, (m) => (m === '' ? m : rep)), line);
    return r.terminal === true ? (line) => sub(dropControls(line)) : sub;
  }
  if (r.terminal === true) {
    return (line) => {
      const kept = dropControls(line);
      const text = kept.replace(ESCAPES, '');
      return res.some((re) => re.test(text)) ? rep + (kept.match(ESCAPES) ?? []).join('') : kept;
    };
  }
  return (line) => (res.some((re) => re.test(line)) ? rep : line);
}

function deep(v: unknown, fn: (line: string) => string): unknown {
  if (typeof v === 'string') return v.split('\n').map((l) => (l.endsWith('\r') ? `${fn(l.slice(0, -1))}\r` : fn(l))).join('\n');
  if (Array.isArray(v)) return v.map((x) => deep(x, fn));
  if (isRecord(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x, fn)]));
  return v;
}

function at(v: unknown, path: string[], fn: (line: string) => string): unknown {
  if (path.length === 0) return deep(v, fn);
  if (Array.isArray(v)) return v.map((x) => at(x, path, fn));
  if (!isRecord(v) || !(path[0] in v)) return v;
  return { ...v, [path[0]]: at(v[path[0]], path.slice(1), fn) };
}

/** 宣言から、応答の本体 (JSON を読んだ値か文字) を伏せる関数を作る。型は作るときに読む (誤りは起動のときに投げる) */
export function makeRedactor(r: ResponseRedaction): (body: unknown) => unknown {
  const fn = lineFn(r);
  const fields = (r.fields ?? []).filter((f) => FIELD.test(f));
  return (body) => (typeof body === 'string' || fields.length === 0 ? deep(body, fn) : fields.reduce<unknown>((acc, f) => at(acc, f.split('.'), fn), body));
}

/** 流し (SSE) の data: の行 1 本を伏せる関数を作る。行が JSON なら読んだ値に当てて JSON に戻し、JSON でなければ文字として当てる */
export function makeStreamLineRedactor(r: ResponseRedaction): (line: string) => string {
  const redact = makeRedactor(r);
  return (line) => {
    let parsed: unknown;
    try { parsed = JSON.parse(line); } catch { return redact(line) as string; }
    return JSON.stringify(redact(parsed));
  };
}
