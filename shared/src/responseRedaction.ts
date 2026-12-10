/**
 * 外部システムの応答の後処理: 秘密らしい行を伏せる・文字を置き換える宣言 (#1653)。
 *
 * 処理フローの `externalSystem` 工程の `responseRedaction` と、応答の流しの `relay.redaction` に書く。
 * 応答の中の文字列を行 (\n) ごとに見て、決まった型の組 (preset) か自分の型 (patterns) に合う行を伏せる。
 * preset に合う行は scope に依らずいつも丸ごと伏せる (値を残さない)。scope: "match" は自分の型にだけ効き、合った所だけを置き換える。
 * preset のとき、JSON の欄の名前が秘密を表す語 (password・access_token・apiKey など) なら、その値 (文字・数。入れ子の中も) を伏せる。
 *
 * ここの applyResponseRedaction が意味の正本。生成するアプリは同じ動きを写す (ai-skills/generate-code の Step 3-F)。
 * 仕様: docs/spec/process-flow-external-system.md「応答の伏せ字」
 */

export type ResponseRedactionPreset = "secretLike";

export interface ResponseRedaction {
  /** 決まった型の組。secretLike = 秘密らしい語・鍵の形 (SECRET_LIKE_PATTERNS) */
  preset?: ResponseRedactionPreset;
  /** 正規表現 (JavaScript の書き方。フラグは書かない) */
  patterns?: string[];
  /** 大文字と小文字を区別しない (省くと true) */
  ignoreCase?: boolean;
  /** 自分の型 (patterns) の伏せ方。line = 合った行を丸ごと伏せる (既定) / match = 合った所だけを置き換える。preset はいつも行で伏せる */
  scope?: "line" | "match";
  /** 置き換える文字 (省くと「[伏せた]」) */
  replacement?: string;
  /** 見る欄 (応答の本体からの道。a.b の形)。省くと応答の中の文字列をすべて見る */
  fields?: string[];
  /**
   * 端末の画面の文字として扱う: 色の指定 (SGR) だけを残してほかの制御の並び (リンクの URL・題など) を落とし、
   * 色の指定を除いた文字で見分け (色の切れ目で語が分かれても当たる)、伏せた行にも色の指定を残す (次の行へ続く色を変えない)
   */
  terminal?: boolean;
}

export const DEFAULT_REDACTION_REPLACEMENT = "[伏せた]";

/** 秘密を表す語 (語の組・複数形の s を許すか)。語の中の一部 (monkey= の key=・Tokenizer の Token) には合わない */
const SECRET_WORDS: ReadonlyArray<[string[], boolean]> = [
  [["password"], true], [["passwd"], false], [["passphrase"], true], [["secret"], true], [["token"], false], [["credential"], true], [["authorization"], false],
  [["api", "key"], true], [["access", "key"], true], [["private", "key"], true], [["client", "secret"], true],
];
const cap = (w: string): string => w[0].toUpperCase() + w.slice(1);
/**
 * 語の書き方 (小文字・大文字・PascalCase・camelCase。語の組は _ - で区切ってもよい) を、語の切れ目つきの型にする。
 * 始まり: 小文字・大文字の書き方は前が英字でない / 大文字で始まる書き方は前が大文字でない (accessToken の Token)。
 * 終わり (suffix が無いとき): 後ろが小文字でない (大文字だけの書き方は英字でない)
 */
function wordSource(parts: string[], plural: boolean, suffix = ""): string {
  const sep = "[_-]?";
  const lower = parts.join(sep);
  const upper = parts.map((p) => p.toUpperCase()).join(sep);
  const pascal = parts.map(cap).join(sep);
  const camel = [parts[0], ...parts.slice(1).map(cap)].join(sep);
  const end = (upperCase: boolean) => (suffix ? suffix : `${plural ? (upperCase ? "S?" : "s?") : ""}(?![${upperCase ? "A-Za-z" : "a-z"}])`);
  const forms = [`(?<![A-Za-z])${lower}${end(false)}`, `(?<![A-Za-z])${upper}${end(true)}`, `(?<![A-Z])${pascal}${end(false)}`];
  if (camel !== lower) forms.push(`(?<![A-Za-z])${camel}${end(false)}`);
  return forms.map((f) => `(?:${f})`).join("|");
}
/** 欄の名前が秘密を表すか (preset のときの M2)。語の型と同じ切れ目 */
export const SECRET_KEY_SOURCE = SECRET_WORDS.map(([w, pl]) => wordSource(w, pl)).join("|");

/**
 * preset "secretLike" の型 (どれも大文字と小文字を区別する。語は書き方ごとに型にしてある)。
 * harbor の伏せ字 (server/src/common/fn.ts の maskSecretLines と secret-check.ts の findSecrets) と照らしてある (shared/src/responseRedaction.test.ts)。
 * - 語: 秘密を表す英語の語 (SECRET_WORDS。語の切れ目つき。authorization は : = が続くときだけ) と、`key=<8 文字以上>`・`bearer `・`pass:` `pass=` の書き方
 * - 形: よく知られた鍵の頭 (sk- (12 文字以上) sk_live_ rk_test_ AIza gh*_ github_pat_ xox*- xapp- npm_ AKIA ASIA JWT)・PEM の秘密鍵・URL の中のパスワード
 * - 長い乱数らしい並び: 切れ目の無い英数字 40 文字以上 (git の commit の番号 40 桁・sha256 64 桁の 16 進 (小文字だけか大文字だけ) は除く) /
 *   _ - を含む 40 文字以上で、大文字・小文字・数字がそろうもの (UUID・長い名前は通す)
 */
export const SECRET_LIKE_PATTERNS: ReadonlyArray<{ source: string; ignoreCase: boolean }> = [
  { source: SECRET_WORDS.filter(([w]) => w[0] !== "authorization").map(([w, pl]) => wordSource(w, pl)).join("|"), ignoreCase: false },
  { source: `${wordSource(["key"], false, "=[^\\s&'\"]{8,}")}|${wordSource(["bearer"], false, "\\s")}|${wordSource(["pass"], false, "\\s*[:=]")}|${wordSource(["authorization"], false, "\\s*[:=]")}`, ignoreCase: false },
  { source: "-----BEGIN [A-Z ]*PRIVATE KEY-----", ignoreCase: false },
  { source: "\\bsk-[A-Za-z0-9_-]{12,}|\\b(?:pk|rk)-[A-Za-z0-9_-]{16,}|\\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}|\\bAIza[0-9A-Za-z_-]{35}|\\bgh[pousr]_[A-Za-z0-9]{20,}|\\bgithub_pat_[A-Za-z0-9_]{20,}|\\bxox[abeoprs]-[A-Za-z0-9-]{10,}|\\bxapp-\\d-[A-Za-z0-9-]{10,}|\\bnpm_[A-Za-z0-9]{36}\\b|\\b(?:AKIA|ASIA)[0-9A-Z]{16}\\b|\\beyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{5,}", ignoreCase: false },
  { source: ":\\/\\/[^/\\s:@]*:[^/\\s@$<{]+@", ignoreCase: false },
  { source: "(?<![A-Za-z0-9])(?!(?:[0-9a-f]{40}|[0-9A-F]{40}|[0-9a-f]{64}|[0-9A-F]{64})(?![A-Za-z0-9]))[A-Za-z0-9]{40,}", ignoreCase: false },
  { source: "(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*[0-9])[A-Za-z0-9_-]{40,}", ignoreCase: false },
];

/** 端末の制御の並び: OSC・DCS などの文字列・CSI・そのほかの ESC の並び・残りの制御文字 (タブ・改行・\r は残す) */
const ESCAPES = /\x1b[\]P^_X][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[ -/]*[0-~]|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;
const SGR = /^\x1b\[[0-9;:]*m$/;

const FIELD = /^[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)*$/;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** 宣言の誤り (文言の配列)。空なら正しい */
export function responseRedactionProblems(r: unknown): string[] {
  if (!isRecord(r)) return ["応答の伏せ字 (responseRedaction) の形が誤っています"];
  const out: string[] = [];
  const known = new Set(["preset", "patterns", "ignoreCase", "scope", "replacement", "fields", "terminal"]);
  for (const k of Object.keys(r)) if (!known.has(k)) out.push(`応答の伏せ字に、知らない欄「${k}」があります`);
  if (r.preset !== undefined && r.preset !== "secretLike") out.push(`決まった型の組「${String(r.preset)}」はありません (secretLike だけ)`);
  const pats = r.patterns;
  if (pats !== undefined && !Array.isArray(pats)) out.push("伏せる型 (patterns) は文字の並びにしてください");
  const list = Array.isArray(pats) ? pats : [];
  if (r.preset === undefined && list.length === 0) out.push("伏せる型 (patterns) か、決まった型の組 (preset) を 1 つ以上書いてください (何も伏せません)");
  list.forEach((p, i) => {
    if (typeof p !== "string" || !p) { out.push(`伏せる型 ${i + 1} が空です`); return; }
    try { new RegExp(p); } catch (e) { out.push(`伏せる型「${p}」が正規表現として読めません (${(e as Error).message})`); return; }
    if (new RegExp(p).test("")) out.push(`伏せる型「${p}」は空の文字にも合うので、すべての行を伏せます`);
  });
  if (new Set(list).size !== list.length) out.push("伏せる型 (patterns) が重なっています");
  if (r.ignoreCase !== undefined && typeof r.ignoreCase !== "boolean") out.push("ignoreCase は真偽にしてください");
  if (r.terminal !== undefined && typeof r.terminal !== "boolean") out.push("terminal は真偽にしてください");
  if (r.scope !== undefined && r.scope !== "line" && r.scope !== "match") out.push(`伏せる範囲「${String(r.scope)}」はありません (line か match)`);
  if (r.preset !== undefined && r.scope === "match") out.push("決まった型の組 (preset) に合う行は、伏せる範囲 (scope) に依らず丸ごと伏せます。scope: match は自分の型 (patterns) にだけ効きます (preset の語だけを置き換えると値が残るため)");
  if (r.replacement !== undefined && typeof r.replacement !== "string") out.push("置き換える文字 (replacement) は文字にしてください");
  if (r.fields !== undefined) {
    if (!Array.isArray(r.fields) || r.fields.length === 0) out.push("見る欄 (fields) は 1 つ以上にしてください (省くと応答の中の文字列をすべて見ます)");
    else for (const f of r.fields) if (typeof f !== "string" || !FIELD.test(f)) out.push(`見る欄「${String(f)}」は、応答の本体からの道 (例: screen・data.text) にしてください`);
  }
  return out;
}

/** 1 行に当てる関数を作る。宣言が誤っていれば、その型は使わない (点検が知らせる) */
export function redactLineFn(r: ResponseRedaction): (line: string) => string {
  const compile = (p: string, f: string): RegExp | null => { try { return new RegExp(p, f); } catch { return null; } };
  const own = (r.patterns ?? []).filter((p) => typeof p === "string" && p !== "").map((p) => compile(p, r.ignoreCase === false ? "" : "i")).filter((x): x is RegExp => x !== null);
  const preset = r.preset === "secretLike" ? SECRET_LIKE_PATTERNS.map((p) => compile(p.source, p.ignoreCase ? "i" : "")).filter((x): x is RegExp => x !== null) : [];
  const rep = typeof r.replacement === "string" ? r.replacement : DEFAULT_REDACTION_REPLACEMENT;
  // 自分の型を合った所だけ置き換える (空に合う型は置き換えない: 行の文字の間すべてに入ってしまう)
  const global = r.scope === "match" ? own.map((x) => new RegExp(x.source, `${x.flags}g`)) : [];
  return (line) => {
    // 端末の文字: 色の指定だけを残し、色の指定を除いた文字で見分ける。伏せた行にも色の指定を残す
    const kept = r.terminal === true ? line.replace(ESCAPES, (e) => (SGR.test(e) ? e : "")) : line;
    const text = r.terminal === true ? kept.replace(ESCAPES, "") : line;
    const masked = () => rep + (r.terminal === true ? (kept.match(ESCAPES) ?? []).join("") : "");
    // preset はいつも行で伏せる (scope: match で語だけを置き換えると、値が残る)
    if (preset.some((re) => re.test(text))) return masked();
    if (r.scope === "match") return global.reduce((acc, re) => acc.replace(re, (m) => (m === "" ? m : rep)), kept);
    return own.some((re) => re.test(text)) ? masked() : kept;
  };
}

/** 欄の名前で伏せるか (preset のとき。秘密を表す語の欄) */
function secretKeyFn(r: ResponseRedaction): (key: string) => boolean {
  if (r.preset !== "secretLike") return () => false;
  const re = new RegExp(SECRET_KEY_SOURCE);
  return (key) => re.test(key);
}

/** 秘密の欄の値: 文字と数を置き換える (入れ子の中も)。真偽・null はそのまま */
function maskAll(v: unknown, rep: string): unknown {
  if (typeof v === "string" || typeof v === "number" || typeof v === "bigint") return rep;
  if (Array.isArray(v)) return v.map((x) => maskAll(x, rep));
  if (isRecord(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, maskAll(x, rep)]));
  return v;
}

interface Ctx { fn: (line: string) => string; secretKey: (key: string) => boolean; rep: string }

/** 文字・配列・入れ子の中の文字列をすべて、行ごとに伏せる。秘密を表す名前の欄は値ごと伏せる (元は変えない) */
function redactDeep(v: unknown, c: Ctx): unknown {
  if (typeof v === "string") return v.split("\n").map((l) => {
    // \r\n の \r は行の終わりとして残す
    const cr = l.endsWith("\r");
    const body = cr ? l.slice(0, -1) : l;
    return c.fn(body) + (cr ? "\r" : "");
  }).join("\n");
  if (Array.isArray(v)) return v.map((x) => redactDeep(x, c));
  if (isRecord(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, c.secretKey(k) ? maskAll(x, c.rep) : redactDeep(x, c)]));
  return v;
}

/** 道 (a.b) の先を伏せる。途中が無ければ何もしない (自分の欄だけを見る)。配列の途中は、要素ごとに同じ道をたどる */
function redactAt(v: unknown, path: string[], c: Ctx, secret: boolean): unknown {
  if (path.length === 0) return secret ? maskAll(v, c.rep) : redactDeep(v, c);
  if (Array.isArray(v)) return v.map((x) => redactAt(x, path, c, secret));
  if (!isRecord(v) || !Object.hasOwn(v, path[0])) return v;
  return { ...v, [path[0]]: redactAt(v[path[0]], path.slice(1), c, secret || c.secretKey(path[0])) };
}

/**
 * 応答の本体 (JSON を読んだ値か、文字) に伏せ字を当てた値を返す (元は変えない)。
 * fields を書くと、その欄の下だけを見る。応答が文字のときは、fields に依らず文字全体を見る
 */
export function applyResponseRedaction(body: unknown, r: ResponseRedaction | undefined): unknown {
  if (!r) return body;
  const c: Ctx = { fn: redactLineFn(r), secretKey: secretKeyFn(r), rep: typeof r.replacement === "string" ? r.replacement : DEFAULT_REDACTION_REPLACEMENT };
  if (typeof body === "string" || !r.fields || r.fields.length === 0) return redactDeep(body, c);
  return r.fields.reduce<unknown>((acc, f) => (typeof f === "string" && FIELD.test(f) ? redactAt(acc, f.split("."), c, false) : acc), body);
}

/**
 * 流し (SSE) の出来事の data: の行 1 本に当てる (応答の流しの relay.redaction。#1653)。
 * 行が JSON なら読んだ値に当てて JSON に戻し (fields はその値からの道)、JSON でなければ文字として当てる。
 * 伏せる所が無ければ、元の行をそのまま返す
 */
export function redactStreamLine(line: string, r: ResponseRedaction | undefined): string {
  if (!r) return line;
  let parsed: unknown;
  try { parsed = JSON.parse(line); } catch { return applyResponseRedaction(line, r) as string; }
  // 伏せる所が無ければ元の行のまま (書き直すと、大きな整数の桁・空白・エスケープが変わる)
  const out = JSON.stringify(applyResponseRedaction(parsed, r));
  return out === JSON.stringify(parsed) ? line : out;
}
