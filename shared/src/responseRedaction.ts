/**
 * 外部システムの応答の後処理: 秘密らしい行を伏せる・文字を置き換える宣言 (#1653)。
 *
 * 処理フローの `externalSystem` 工程の `responseRedaction` に書く。応答を受け取った直後
 * (successCriteria・outputBinding・cache の前) に、応答の中の文字列を行 (\n) ごとに見て、
 * 型 (patterns) か決まった型の組 (preset) に合う行を伏せる (scope: "match" なら合った所だけを置き換える)。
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
  /** line = 合った行を丸ごと伏せる (既定) / match = 合った所だけを置き換える */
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

/**
 * preset "secretLike" の型。語は大文字と小文字を区別せず、形は区別する (ignoreCase に依らない)。
 * harbor の伏せ字 (server/src/common/fn.ts の maskSecretLines と secret-check.ts の findSecrets) が伏せる行は、
 * harbor 固有の語 (ata_・atd_) を除いて、すべてこれで伏せる (shared/src/responseRedaction.test.ts が照らす)。
 * - 語: 秘密を表す英語の語と、`名前=値` の鍵の書き方
 * - 形: よく知られた鍵の頭 (sk- AIza gh*_ github_pat_ xox*- AKIA ASIA JWT)・PEM の秘密鍵・URL の中のパスワード
 * - 長い乱数らしい並び: 切れ目の無い英数字 40 文字以上 (git の commit の番号 40 桁・sha256 64 桁の小文字の 16 進は除く) /
 *   _ - を含む 40 文字以上で、大文字・小文字・数字がそろうもの (UUID・長い名前は通す)
 */
export const SECRET_LIKE_PATTERNS: ReadonlyArray<{ source: string; ignoreCase: boolean }> = [
  { source: "password|passwd|passphrase|secret|token|credential|authorization|bearer\\s", ignoreCase: true },
  { source: "api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|key=", ignoreCase: true },
  { source: "-----BEGIN [A-Z ]*PRIVATE KEY-----", ignoreCase: false },
  { source: "\\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}|\\bAIza[0-9A-Za-z_-]{35}|\\bgh[pousr]_[A-Za-z0-9]{20,}|\\bgithub_pat_[A-Za-z0-9_]{20,}|\\bxox[abeoprs]-[A-Za-z0-9-]{10,}|\\b(?:AKIA|ASIA)[0-9A-Z]{16}\\b|\\beyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{5,}", ignoreCase: false },
  { source: ":\\/\\/[^/\\s:@]*:[^/\\s@$<{]+@", ignoreCase: false },
  { source: "(?<![A-Za-z0-9])(?!(?:[0-9a-f]{40}|[0-9a-f]{64})(?![A-Za-z0-9]))[A-Za-z0-9]{40,}", ignoreCase: false },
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
  const own = (r.patterns ?? []).filter((p) => typeof p === "string" && p !== "").map((p) => compile(p, r.ignoreCase === false ? "" : "i"));
  const preset = r.preset === "secretLike" ? SECRET_LIKE_PATTERNS.map((p) => compile(p.source, p.ignoreCase ? "i" : "")) : [];
  const res = [...preset, ...own].filter((x): x is RegExp => x !== null);
  const rep = typeof r.replacement === "string" ? r.replacement : DEFAULT_REDACTION_REPLACEMENT;
  if (r.scope === "match") {
    const global = res.map((x) => new RegExp(x.source, `${x.flags}g`));
    // 空に合う型は置き換えない (行の文字の間すべてに入ってしまう)
    const sub = (line: string) => global.reduce((acc, re) => acc.replace(re, (m) => (m === "" ? m : rep)), line);
    // 端末の文字: 色の指定のほかの制御の並びを落としてから置き換える (色の切れ目で分かれた語は当たらないことがある)
    return r.terminal === true ? (line) => sub(line.replace(ESCAPES, (e) => (SGR.test(e) ? e : ""))) : sub;
  }
  if (r.terminal === true) {
    return (line) => {
      const kept = line.replace(ESCAPES, (e) => (SGR.test(e) ? e : ""));
      const text = kept.replace(ESCAPES, "");
      return res.some((re) => re.test(text)) ? rep + (kept.match(ESCAPES) ?? []).join("") : kept;
    };
  }
  return (line) => (res.some((re) => re.test(line)) ? rep : line);
}

/** 文字・配列・入れ子の中の文字列をすべて、行ごとに伏せる (元は変えない) */
function redactDeep(v: unknown, fn: (line: string) => string): unknown {
  if (typeof v === "string") return v.split("\n").map((l) => {
    // \r\n の \r は行の終わりとして残す
    const cr = l.endsWith("\r");
    const body = cr ? l.slice(0, -1) : l;
    return fn(body) + (cr ? "\r" : "");
  }).join("\n");
  if (Array.isArray(v)) return v.map((x) => redactDeep(x, fn));
  if (isRecord(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redactDeep(x, fn)]));
  return v;
}

/** 道 (a.b) の先を伏せる。途中が無ければ何もしない。配列の途中は、要素ごとに同じ道をたどる */
function redactAt(v: unknown, path: string[], fn: (line: string) => string): unknown {
  if (path.length === 0) return redactDeep(v, fn);
  if (Array.isArray(v)) return v.map((x) => redactAt(x, path, fn));
  if (!isRecord(v) || !(path[0] in v)) return v;
  return { ...v, [path[0]]: redactAt(v[path[0]], path.slice(1), fn) };
}

/**
 * 応答の本体 (JSON を読んだ値か、文字) に伏せ字を当てた値を返す (元は変えない)。
 * fields を書くと、その欄の下だけを見る。応答が文字のときは、fields に依らず文字全体を見る
 */
export function applyResponseRedaction(body: unknown, r: ResponseRedaction | undefined): unknown {
  if (!r) return body;
  const fn = redactLineFn(r);
  if (typeof body === "string" || !r.fields || r.fields.length === 0) return redactDeep(body, fn);
  return r.fields.reduce<unknown>((acc, f) => (typeof f === "string" && FIELD.test(f) ? redactAt(acc, f.split("."), fn) : acc), body);
}

/**
 * 流し (SSE) の出来事の data: の行 1 本に当てる (応答の流しの relay.redaction。#1653)。
 * 行が JSON なら読んだ値に当てて JSON に戻し (fields はその値からの道)、JSON でなければ文字として当てる
 */
export function redactStreamLine(line: string, r: ResponseRedaction | undefined): string {
  if (!r) return line;
  let parsed: unknown;
  try { parsed = JSON.parse(line); } catch { return applyResponseRedaction(line, r) as string; }
  return JSON.stringify(applyResponseRedaction(parsed, r));
}
