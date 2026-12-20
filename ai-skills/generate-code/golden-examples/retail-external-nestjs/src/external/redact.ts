// 応答の伏せ字の土台 (#1653)。工程の responseRedaction・流しの relay.redaction を写した宣言を受け取り、
// 応答の本体 (流しなら data: の行 1 本) の中の文字を行ごとに伏せる関数を返す。
// 設計の値を持たない (プロジェクトに 1 つ。そのまま写す)。意味の正本は Harmony の shared/src/responseRedaction.ts (applyResponseRedaction・redactStreamLine)。
// 試験 (test/redact.test.ts) が、同じ入力で正本と同じ結果になることを確かめる。

export interface ResponseRedaction {
  preset?: 'secretLike' | 'secretAssign';
  patterns?: string[];
  ignoreCase?: boolean;
  scope?: 'line' | 'match';
  replacement?: string;
  fields?: string[];
  terminal?: boolean;
}

export const DEFAULT_REDACTION_REPLACEMENT = '[伏せた]';

/**
 * preset secretLike の型。harbor の maskSecretLines が伏せる行は 1 行も伏せ漏らさない (harbor ⊆ preset)。
 * 意味の正本は Harmony の shared/src/responseRedaction.ts の SECRET_LIKE_PATTERNS (試験が同じであることを確かめる)
 */
export const SECRET_LIKE_PATTERNS: ReadonlyArray<{ source: string; ignoreCase: boolean }> = [
  { source: 'token|secret|password|key=', ignoreCase: true },
  { source: 'passwd|passphrase|credential|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|bearer\\s|(?<![A-Za-z])pass\\s*[:=：]|authorization\\s*[:=：]|authorization\\s+(?:basic|bearer)\\b|(?<![A-Za-z-])(?:set-)?cookie\\s*[:：]', ignoreCase: true },
  { source: '-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----', ignoreCase: false },
  { source: '\\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})|\\bsk-[A-Za-z0-9_-]{12,}|\\b(?:pk|rk)-[A-Za-z0-9_-]{16,}|\\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}|\\bAIza[0-9A-Za-z_-]{35}|\\bxox[abeoprs]-[A-Za-z0-9-]{10,}|\\bxapp-\\d-[A-Za-z0-9-]{10,}|\\bnpm_[A-Za-z0-9]{36}\\b|\\b(?:AKIA|ASIA)[0-9A-Z]{16}\\b|\\beyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{5,}|\\bBasic\\s+(?:(?=[A-Za-z0-9+/]*[0-9+/])[A-Za-z0-9+/]{12,}={0,2}|[A-Za-z0-9+/]{12,}={1,2})', ignoreCase: false },
  { source: ':\\/\\/[^/\\s:@]*:[^/\\s@$<{]+@', ignoreCase: false },
  { source: '(?<![A-Za-z0-9])(?!(?:[0-9a-f]{40}|[0-9a-f]{64})(?![A-Za-z0-9]))[A-Za-z0-9]{40,}', ignoreCase: false },
  { source: '(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*[0-9])[A-Za-z0-9_-]{40,}', ignoreCase: false },
];

/**
 * preset secretAssign (行ごとのまま、値の代入がある行と鍵の形の行だけを伏せる。#1710 の 2 つ目の頼み)。
 * 意味の正本は Harmony の shared/src/responseRedaction.ts の SECRET_ASSIGN_SHAPE_PATTERNS・isSecretAssignLine (試験が同じ結果であることを確かめる)
 */
export const SECRET_ASSIGN_SHAPE_PATTERNS: ReadonlyArray<{ source: string; ignoreCase: boolean }> = [
  ...SECRET_LIKE_PATTERNS.slice(2),
  { source: '\\bbearer\\s+[A-Za-z0-9._~+/=-]{8,}', ignoreCase: true },
];
const SECRET_ASSIGN_WORDS = 'token|secret|password|passwd|passphrase|passcode|credential|authorization|cookie|api[_-]?key|access[_-]?key|private[_-]?key|(?:ssh|master|hmac|shared|account|signing|encryption|webhook|client|auth|session)[_-]?key|(?<![A-Za-z0-9_])key|(?<![A-Za-z])pass';
const ASSIGN_TAIL = /^[\s"'`\\\]]*(?::[ \t]*[A-Za-z_][\w.<>\[\]|?]*[ \t]*(?=\|\|=|\?\?=|\+=|\?=|:=|=(?!=)))?(?:\|\|=|\?\?=|\+=|\?=|:=|=>|=(?!=)|:|：)[ \t]*["'`]?[ \t]*(?=[^\s"'`,;)\]}])(\S*)/;
const TOKEN_COUNT_NAME = /tokens$|token[_-]?(?:count|limit|usage|used|total|num|number|budget|size|len|length)$|(?:count|num|number|total|max|min|limit)[_-]?token$/i;
const PLAIN_NUMBER = /^\d[\d,._]*$/;
/** コマンドの引数 (二つのハイフンで始まる名前のうしろに、= か空白と、空でない値。値は引用符で始まってよい) */
const CLI_ARG = /(?<![A-Za-z0-9_-])--([A-Za-z0-9][A-Za-z0-9_-]*)(?:=|[ \t]+)["'`]?(?=[^\s"'`,;)\]}])(\S*)/;
/** コマンドの引数名が秘密らしいか (ちょうど key だけは別に見る。sort-key のような名前は除く) */
const CLI_SECRET_NAME = new RegExp(`(?:${SECRET_ASSIGN_WORDS.replace('|(?<![A-Za-z0-9_])key', '')})`, 'i');

/** preset secretAssign の行の判定 (SGR などを除いた文字の 1 行): 秘密らしい語を含む名前のすぐうしろに区切りと空でない値がある行か。トークンの数の名前で値が数だけなら false */
export function isSecretAssignLine(text: string): boolean {
  const re = new RegExp(`(?:${SECRET_ASSIGN_WORDS})[A-Za-z0-9_-]*`, 'gi');
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    if (m[0] === '') { re.lastIndex += 1; continue; }
    const end = m.index + m[0].length;
    const tail = ASSIGN_TAIL.exec(text.slice(end, end + 600));
    if (!tail) continue;
    // 名前の前の部分 (英数字・_ $ が続く限り。長い並びで遅くならないよう 64 文字まで)
    let start = m.index;
    while (start > 0 && m.index - start < 64 && /[A-Za-z0-9_$]/.test(text[start - 1])) start -= 1;
    const name = text.slice(start, end);
    const value = tail[1].replace(/[\s"'`,;)\]}]+$/, '');
    if (PLAIN_NUMBER.test(value) && TOKEN_COUNT_NAME.test(name)) continue;
    return true;
  }
  // コマンドの引数 (--password 値・--api-token 値): 二つのハイフンで始まる引数名が秘密らしい語を含み、空白か = のうしろに空でない値がある行 (次の引数 -- で始まる語は値ではない)
  const cli = new RegExp(CLI_ARG.source, 'g');
  for (let m = cli.exec(text); m !== null; m = cli.exec(text)) {
    const name = m[1];
    const value = m[2].replace(/[\s"'`,;)\]}]+$/, '');
    if (value.startsWith('--') || !(CLI_SECRET_NAME.test(name) || name.toLowerCase() === 'key')) continue;
    if (PLAIN_NUMBER.test(value) && TOKEN_COUNT_NAME.test(name)) continue;
    return true;
  }
  return false;
}

/** 行の中の位置の範囲 [始まり, 終わり) */
export type Span = [number, number];

/**
 * 値の終わり (scope: match の置き換えの範囲)。引用符で始まる値は、円記号で逃がしていない閉じる引用符まで (無ければ行の終わりまで)。
 * 引用符で囲まない値 (toEol: 名前 + 区切りの値) は、行の終わりまで (空白を含む値の残りを残さない)。ただし、同じ行の次の「秘密らしい名前 + 区切り + 値」の手前で切る (2 つ目の値は別に置き換える)。
 * コマンドの引数の値 (toEol: false) は、次の空白まで。Cookie・Authorization は行の終わりまで
 */
function valueEndAt(text: string, vs: number, name: string, toEol: boolean): number {
  const quote = vs > 0 && "\"'`".includes(text[vs - 1]) ? text[vs - 1] : '';
  let end: number;
  if (quote) {
    end = text.length;
    for (let i = vs; i < text.length; i += 1) {
      if (text[i] === '\\') { i += 1; continue; }
      if (text[i] === quote) { end = i; break; }
    }
  } else if (toEol) {
    end = text.replace(/\s+$/, '').length;
    const next = new RegExp(`(?:${SECRET_ASSIGN_WORDS})[A-Za-z0-9_-]*`, 'gi');
    next.lastIndex = vs;
    for (let m = next.exec(text); m !== null; m = next.exec(text)) {
      if (m[0] === '') { next.lastIndex += 1; continue; }
      if (!ASSIGN_TAIL.test(text.slice(m.index + m[0].length, m.index + m[0].length + 600))) continue;
      let start = m.index;
      while (start > vs && m.index - start < 64 && /[A-Za-z0-9_$]/.test(text[start - 1])) start -= 1;
      if (start > vs) { end = start; break; }
    }
    end = vs + text.slice(vs, end).replace(/[\s,;]+$/, '').length;
  } else {
    const raw = /^\S*/.exec(text.slice(vs))![0].replace(/[\s"'`,;)\]}]+$/, "");
    end = vs + raw.length;
  }
  if (/cookie|authorization/i.test(name)) end = Math.max(end, text.replace(/\s+$/, '').length);
  return Math.max(end, vs);
}

/**
 * preset の scope: match の道具 (isSecretAssignLine と同じ見分けで、行ごとでなく値の範囲を集める)。
 * values = 置き換える値の範囲 (すべて) / names = 値の名前の範囲 (語が名前として使われている所)
 */
export function secretAssignSpans(text: string): { values: Span[]; names: Span[] } {
  const values: Span[] = [];
  const names: Span[] = [];
  const re = new RegExp(`(?:${SECRET_ASSIGN_WORDS})[A-Za-z0-9_-]*`, 'gi');
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    if (m[0] === '') { re.lastIndex += 1; continue; }
    const end = m.index + m[0].length;
    const tail = ASSIGN_TAIL.exec(text.slice(end, end + 600));
    if (!tail) continue;
    let start = m.index;
    while (start > 0 && m.index - start < 64 && /[A-Za-z0-9_$]/.test(text[start - 1])) start -= 1;
    const name = text.slice(start, end);
    const value = tail[1].replace(/[\s"'`,;)\]}]+$/, "");
    if (PLAIN_NUMBER.test(value) && TOKEN_COUNT_NAME.test(name)) continue;
    let vs = end + tail[0].length - tail[1].length;
    // Cookie・Authorization は、「Cookie: sid=1」の sid を型の注記と読まず、区切りのすぐうしろから値とする
    if (/cookie|authorization/i.test(m[0])) { const d = /^[\s"'`\\\]]*[:=：][ \t]*["'`]?[ \t]*/.exec(text.slice(end)); if (d) vs = end + d[0].length; }
    const ve = valueEndAt(text, vs, m[0], true);
    names.push([m.index, end]);
    if (ve > vs) { values.push([vs, ve]); re.lastIndex = Math.max(re.lastIndex, ve); }
  }
  const cli = new RegExp(CLI_ARG.source, 'g');
  for (let m = cli.exec(text); m !== null; m = cli.exec(text)) {
    const name = m[1];
    const value = m[2].replace(/[\s"'`,;)\]}]+$/, "");
    if (value.startsWith('--') || !(CLI_SECRET_NAME.test(name) || name.toLowerCase() === 'key')) continue;
    if (PLAIN_NUMBER.test(value) && TOKEN_COUNT_NAME.test(name)) continue;
    const vs = m.index + m[0].length - m[2].length;
    const ve = valueEndAt(text, vs, name, false);
    names.push([m.index, vs]);
    if (ve > vs) { values.push([vs, ve]); cli.lastIndex = Math.max(cli.lastIndex, ve); }
  }
  return { values, names };
}

/** 範囲を重ねてまとめ、kept (terminal なら色の指定 SGR だけが残った行) の text 上の範囲を rep に置き換える。範囲の中の色の指定は残す */
function replaceSpans(kept: string, spans: Span[], rep: string, sgr: boolean): string {
  const sorted = spans.filter(([s, e]) => e > s).sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged: Span[] = [];
  for (const sp of sorted) {
    const last = merged[merged.length - 1];
    if (last && sp[0] <= last[1]) last[1] = Math.max(last[1], sp[1]);
    else merged.push([sp[0], sp[1]]);
  }
  let out = '';
  let pos = 0;
  let mi = 0;
  for (const piece of sgr ? kept.split(/(\x1b\[[0-9;:]*m)/) : [kept]) {
    if (sgr && SGR.test(piece)) { out += piece; continue; }
    for (let i = 0; i < piece.length; i += 1, pos += 1) {
      while (mi < merged.length && merged[mi][1] <= pos) mi += 1;
      if (mi < merged.length && pos >= merged[mi][0]) { if (pos === merged[mi][0]) out += rep; continue; }
      out += piece[i];
    }
  }
  return out;
}

/** 欄の名前の最後の語がこれなら、値を伏せる (preset のとき) */
export const SECRET_KEY_LAST_WORDS: readonly string[] = ['password', 'passwords', 'passwd', 'passphrase', 'passcode', 'otp', 'secret', 'secrets', 'token', 'credential', 'credentials', 'authorization', 'cookie', 'cookies', 'apikey'];
/** 最後の語が key なら、その前の語がこれのとき伏せる (許す語の一覧)。欄の名前がちょうど key のときも伏せる */
export const SECRET_KEY_KEY_PREFIXES: readonly string[] = ['api', 'secret', 'private', 'access', 'ssh', 'master', 'hmac', 'shared', 'account', 'signing', 'encryption', 'webhook', 'client', 'auth', 'session'];

/** 欄の名前が秘密を表すか (名前を語に分け、最後の語で決める。token_endpoint・tokenCount・sort_key・pin は伏せない) */
/**
 * 欄の名前が秘密を表すときの伏せ方: all = 文字と数 / strings = 文字だけ (最後の語が tokens: 件数の欄の数は残し、文字の秘密は伏せる。
 * PR #1676 の 5 回目のレビューの Nit 3) / false = 伏せない
 */
export type SecretKind = 'all' | 'strings' | false;
export function secretKeyKind(name: string): SecretKind {
  if (isSecretKeyName(name)) return 'all';
  const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[^A-Za-z0-9]+/).filter(Boolean);
  return (words[words.length - 1] ?? '').toLowerCase() === 'tokens' ? 'strings' : false;
}

export function isSecretKeyName(name: string): boolean {
  const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w.toLowerCase());
  const last = words[words.length - 1] ?? '';
  const prev = words[words.length - 2];
  if (SECRET_KEY_LAST_WORDS.includes(last) || /^password\d+$/.test(last)) return true;
  if (last === 'confirmation') return prev === 'password';
  if (last === 'key') return words.length === 1 || (prev !== undefined && SECRET_KEY_KEY_PREFIXES.includes(prev));
  return false;
}

// 端末の制御の並び (OSC・DCS など・CSI・そのほかの ESC・残りの制御文字。タブ・改行・\r は残す) と、色の指定 (SGR)
const ESCAPES = /\x1b[\]P^_X][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[ -/]*[0-~]|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;
const SGR = /^\x1b\[[0-9;:]*m$/;
const FIELD = /^[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)*$/;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

// 正本との違い: 自分の型が正規表現として読めなければ、作るとき (起動のとき) に投げる (正本は点検が知らせ、その型を使わない)。空の型・道の形でない欄は、正本と同じく使わない
/** 1 行の道具: 伏せる関数・行を丸ごと伏せる関数 (terminal なら色の指定を残す)・見分けに使う文字 */
function lineTools(r: ResponseRedaction): { fn: (line: string) => string; mask: (line: string) => string; text: (line: string) => string } {
  const own = (r.patterns ?? []).filter((p) => p !== '').map((p) => new RegExp(p, r.ignoreCase === false ? '' : 'i'));
  const presetSource = r.preset === 'secretLike' ? SECRET_LIKE_PATTERNS : r.preset === 'secretAssign' ? SECRET_ASSIGN_SHAPE_PATTERNS : [];
  const preset = presetSource.map((p) => new RegExp(p.source, p.ignoreCase ? 'i' : ''));
  const assign = r.preset === 'secretAssign';
  // scope: match のときの、鍵の形の型 (secretLike は値の付いた Bearer も足す) と、secretLike の語の型
  const shapeSource = r.preset === 'secretLike' ? [...SECRET_LIKE_PATTERNS.slice(2), SECRET_ASSIGN_SHAPE_PATTERNS[SECRET_ASSIGN_SHAPE_PATTERNS.length - 1]] : r.preset === 'secretAssign' ? SECRET_ASSIGN_SHAPE_PATTERNS : [];
  const shapeG = shapeSource.map((p) => new RegExp(p.source, p.ignoreCase ? 'ig' : 'g'));
  const wordsG = r.preset === 'secretLike' ? SECRET_LIKE_PATTERNS.slice(0, 2).map((p) => new RegExp(p.source, 'ig')) : [];
  const hasPreset = r.preset === 'secretLike' || assign;
  const rep = r.replacement ?? DEFAULT_REDACTION_REPLACEMENT;
  const global = r.scope === 'match' ? own.map((x) => new RegExp(x.source, `${x.flags}g`)) : [];
  const mask = (line: string): string => rep + (r.terminal === true ? (line.match(ESCAPES) ?? []).filter((e) => SGR.test(e)).join('') : '');
  const text = (line: string): string => (r.terminal === true ? line.replace(ESCAPES, '') : line);
  const fn = (line: string): string => {
    const kept = r.terminal === true ? line.replace(ESCAPES, (e) => (SGR.test(e) ? e : '')) : line;
    const text = r.terminal === true ? kept.replace(ESCAPES, '') : line;
    const masked = () => rep + (r.terminal === true ? (kept.match(ESCAPES) ?? []).join('') : '');
    // preset に scope: match を選んだら、値と鍵の形に当たった所だけを置き換える (語だけを置き換えると値が残るので、名前は残して値を置き換える)
    if (r.scope === 'match' && hasPreset) {
      const spans: Span[] = [];
      const covered: Span[] = [];
      const found = secretAssignSpans(text);
      spans.push(...found.values);
      covered.push(...found.names, ...found.values);
      for (const re of shapeG) {
        re.lastIndex = 0;
        for (let m = re.exec(text); m !== null; m = re.exec(text)) {
          if (m[0] === '') { re.lastIndex += 1; continue; }
          spans.push([m.index, m.index + m[0].length]);
        }
      }
      covered.push(...spans);
      // secretLike: 語が名前として使われていない所 (値を見分けられない) に残るなら、行ごと伏せる (行ごとで伏せる行は、match でも漏らさない)
      for (const re of wordsG) {
        re.lastIndex = 0;
        for (let m = re.exec(text); m !== null; m = re.exec(text)) {
          if (m[0] === '') { re.lastIndex += 1; continue; }
          const a = m.index;
          const b = a + m[0].length;
          if (!covered.some(([s, e]) => a < e && b > s)) return masked();
        }
      }
      // secretAssign: 値の代入と見分けた行なのに範囲が取れないときは、行ごと伏せる
      if (assign && spans.length === 0 && isSecretAssignLine(text)) return masked();
      for (const re of global) {
        re.lastIndex = 0;
        for (let m = re.exec(text); m !== null; m = re.exec(text)) {
          if (m[0] === '') { re.lastIndex += 1; continue; }
          spans.push([m.index, m.index + m[0].length]);
        }
      }
      return spans.length === 0 ? kept : replaceSpans(kept, spans, rep, r.terminal === true);
    }
    // preset (scope が line か省いたとき) は行ごと伏せる
    if (preset.some((re) => re.test(text)) || (assign && isSecretAssignLine(text))) return masked();
    if (r.scope === 'match') return global.reduce((acc, re) => acc.replace(re, (m) => (m === '' ? m : rep)), kept);
    return own.some((re) => re.test(text)) ? masked() : kept;
  };
  return { fn, mask, text };
}

interface Ctx { fn: (line: string) => string; mask: (line: string) => string; text: (line: string) => string; secretKey: (key: string) => SecretKind; rep: string; pem: boolean }

/** PEM の秘密鍵の印の、行の中の最後の位置 (無ければ -1)。正規表現で BEGIN から END を探すと 2 乗に遅くなるので、indexOf で 1 回だけ走査する */
function lastPemMark(t: string, mark: '-----BEGIN ' | '-----END '): number {
  let at = t.lastIndexOf(mark);
  while (at >= 0) {
    const close = t.indexOf('-----', at + mark.length);
    if (close >= 0 && t.slice(at + mark.length, close).replace(/ BLOCK$/, '').endsWith('PRIVATE KEY') && /^[A-Z ]*$/.test(t.slice(at + mark.length, close))) return at;
    at = at === 0 ? -1 : t.lastIndexOf(mark, at - 1);
  }
  return -1;
}

/** 秘密の欄の値: 文字と数を置き換える (入れ子の中も)。真偽・null はそのまま */
function maskAll(v: unknown, rep: string, numbers = true): unknown {
  if (typeof v === 'string' || (numbers && (typeof v === 'number' || typeof v === 'bigint'))) return rep;
  if (Array.isArray(v)) return v.map((x) => maskAll(x, rep, numbers));
  if (isRecord(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, maskAll(x, rep, numbers)]));
  return v;
}

function deep(v: unknown, c: Ctx): unknown {
  if (typeof v === 'string') {
    // PEM の秘密鍵 (preset のとき): BEGIN の行から END の行までを、行の数を変えずに 1 行ずつ丸ごと伏せる。END が無ければ文字の終わりまで
    let inPem = false;
    return v.split('\n').map((l) => {
      const cr = l.endsWith('\r');
      const body = cr ? l.slice(0, -1) : l;
      if (c.pem && (inPem || body.includes('-----'))) {
        const t = c.text(body);
        const b = lastPemMark(t, '-----BEGIN ');
        const e = lastPemMark(t, '-----END ');
        const touched = inPem || b >= 0;
        inPem = b > e ? true : e >= 0 ? false : inPem;
        if (touched) return c.mask(body) + (cr ? '\r' : '');
      }
      return c.fn(body) + (cr ? '\r' : '');
    }).join('\n');
  }
  if (Array.isArray(v)) return v.map((x) => deep(x, c));
  if (isRecord(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, c.secretKey(k) ? maskAll(x, c.rep, c.secretKey(k) === 'all') : deep(x, c)]));
  return v;
}

function at(v: unknown, path: string[], c: Ctx, secret: SecretKind): unknown {
  if (path.length === 0) return secret ? maskAll(v, c.rep, secret === 'all') : deep(v, c);
  if (Array.isArray(v)) return v.map((x) => at(x, path, c, secret));
  if (!isRecord(v) || !Object.hasOwn(v, path[0])) return v;
  return { ...v, [path[0]]: at(v[path[0]], path.slice(1), c, secret === 'all' ? secret : c.secretKey(path[0]) || secret) };
}

/** 宣言から、応答の本体 (JSON を読んだ値か文字) を伏せる関数を作る。型は作るときに読む (誤りは起動のときに投げる) */
export function makeRedactor(r: ResponseRedaction): (body: unknown) => unknown {
  const lt = lineTools(r);
  const c: Ctx = { fn: lt.fn, mask: lt.mask, text: lt.text, secretKey: r.preset === 'secretLike' || r.preset === 'secretAssign' ? secretKeyKind : () => false, rep: r.replacement ?? DEFAULT_REDACTION_REPLACEMENT, pem: r.preset === 'secretLike' || r.preset === 'secretAssign' };
  // 欄を書いたら、その欄の下だけを見る (道の形でない欄は使わない。すべて使えなくても本体全体は見ない: 正本と同じ)
  const declared = Array.isArray(r.fields) && r.fields.length > 0;
  const fields = (r.fields ?? []).filter((f) => FIELD.test(f));
  return (body) => (typeof body === 'string' || !declared ? deep(body, c) : fields.reduce<unknown>((acc, f) => at(acc, f.split('.'), c, false), body));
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
