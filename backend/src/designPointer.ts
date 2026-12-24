/**
 * 設計の一部を指す「場所」と、その場所への操作 (入れる・替える・消す・動かす) (#1800)。
 * MCP の designer__get_design_part / designer__patch_design が使う。ファイルの読み書きはしない (純粋な関数だけ)。
 *
 * 場所の書き方 (JSON Pointer に、ID で指す書き方を足したもの):
 * - `/columns/2/name` … 欄の名前と、配列の番号 (0 から)。欄の名前の `/` は `~1`、`~` は `~0` と書く
 * - `/columns/[id=col-price]/name` … 配列の中で、欄 id が col-price の 1 つ。`[physicalName=price]` のように、ほかの欄でも指せる
 * - `/layout/nodes/**[id=btn-save]` … その下のどの深さでも、id が btn-save の 1 つ (部品の木のような入れ子に使う)
 * - `/columns/-` … 配列の最後 (入れるときだけ)
 * 当たるものが無い・2 つ以上当たるときは断る (番号で指すと、並べ替えのあとに別のものを直してしまうので、ID で指すのを勧める)。
 * 仕様: docs/spec/mcp-design-access.md「設計の一部だけを読む・直す」
 */

export type PatchOpName = "insert" | "replace" | "remove" | "move";
export interface PatchOp {
  op: PatchOpName;
  /** 直す場所 (move では、動かした先) */
  path: string;
  /** insert / replace の値 */
  value?: unknown;
  /** move の元の場所 */
  from?: string;
  /** insert / move の先を、配列の 1 つ (番号か [id=…]) で指したとき、その前 (before。既定) か後ろ (after) か */
  where?: "before" | "after";
}

/** 場所の誤り・当たらない・操作ができないとき (文は、そのまま AI に返す) */
export class DesignPathError extends Error {
  constructor(message: string, readonly code: "PATH" | "NOT_FOUND" | "AMBIGUOUS" | "EXISTS" | "ID_CHANGE" | "CONFLICT" = "PATH") { super(message); }
}

type Seg =
  | { t: "key"; key: string; raw: string }
  | { t: "num"; i: number; raw: string }
  | { t: "end"; raw: string }
  | { t: "sel"; key: string; value: string; deep: boolean; raw: string };

export type Token = string | number;

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const unescape = (s: string): string => s.replace(/~1/g, "/").replace(/~0/g, "~");
const escapeToken = (s: string): string => s.replace(/~/g, "~0").replace(/\//g, "~1");
const FORBIDDEN_KEYS = new Set(["__proto__", "prototype", "constructor"]);
export const PATH_MAX_CHARS = 1000;
const MAX_SEGMENTS = 64;

/** 場所の文字列を、区切りごとに読む。"" は全体 */
export function parsePath(p: unknown): Seg[] {
  if (typeof p !== "string") throw new DesignPathError("場所 (path) は文字列で指定してください (例: \"/columns/[id=col-price]\"。全体は \"\")");
  if (p.length > PATH_MAX_CHARS) throw new DesignPathError(`場所 (path) は ${PATH_MAX_CHARS} 文字までです`);
  if (p === "" || p === "/") return [];
  if (!p.startsWith("/")) throw new DesignPathError(`場所「${p}」は / で始めてください (例: \"/columns/[id=col-price]/name\")`);
  const parts = p.slice(1).split("/");
  if (parts.length > MAX_SEGMENTS) throw new DesignPathError(`場所の区切りは ${MAX_SEGMENTS} 個までです`);
  return parts.map((raw): Seg => {
    const sel = /^(\*\*)?\[([^=\]]+)=(.*)\]$/.exec(raw);
    if (sel) {
      const key = unescape(sel[2]);
      if (FORBIDDEN_KEYS.has(key)) throw new DesignPathError(`場所に「${key}」は使えません`);
      return { t: "sel", key, value: unescape(sel[3]), deep: !!sel[1], raw };
    }
    if (raw.startsWith("[") || raw.startsWith("**")) throw new DesignPathError(`場所の「${raw}」が読めません。ID で指すときは [id=<id>] (入れ子の奥まで探すときは **[id=<id>]) と書きます`);
    if (/^(0|[1-9]\d{0,8})$/.test(raw)) return { t: "num", i: Number(raw), raw };
    if (raw === "-") return { t: "end", raw };
    const key = unescape(raw);
    if (FORBIDDEN_KEYS.has(key)) throw new DesignPathError(`場所に「${key}」は使えません`);
    return { t: "key", key, raw };
  });
}

/** 解いた場所 (欄の名前と番号の並び) を、JSON Pointer の文字列にする */
export function pointerOf(tokens: readonly Token[]): string {
  return tokens.length === 0 ? "" : `/${tokens.map((t) => escapeToken(String(t))).join("/")}`;
}

/** 解いた場所の値 (無ければ undefined) */
export function valueAt(doc: unknown, tokens: readonly Token[]): unknown {
  let cur: unknown = doc;
  for (const t of tokens) {
    if (Array.isArray(cur) && typeof t === "number") cur = cur[t];
    else if (isRecord(cur) && typeof t === "string" && Object.hasOwn(cur, t)) cur = cur[t];
    else return undefined;
  }
  return cur;
}

const identOf = (el: unknown): string | null => {
  if (!isRecord(el)) return null;
  for (const k of ["id", "name", "physicalName", "label"]) if (typeof el[k] === "string" && el[k]) return `${k}=${el[k] as string}`;
  return null;
};
const matches = (el: unknown, key: string, value: string): boolean =>
  isRecord(el) && (typeof el[key] === "string" || typeof el[key] === "number") && String(el[key]) === value;
const listSome = (xs: string[], max = 15): string => (xs.length === 0 ? "なし" : `${xs.slice(0, max).join(", ")}${xs.length > max ? ` ほか ${xs.length - max} 件` : ""}`);

/** 下のどの深さでも、配列の中の、欄 key が value の物 (見つけた場所の並び) */
function deepFind(node: unknown, key: string, value: string, base: Token[], out: Token[][], limit = 50): void {
  if (out.length >= limit) return;
  if (Array.isArray(node)) {
    node.forEach((el, i) => {
      if (matches(el, key, value)) out.push([...base, i]);
      deepFind(el, key, value, [...base, i], out, limit);
    });
  } else if (isRecord(node)) {
    for (const [k, v] of Object.entries(node)) if (v && typeof v === "object") deepFind(v, key, value, [...base, k], out, limit);
  }
}

export interface Resolved {
  /** 欄の名前と番号の並び */
  tokens: Token[];
  /** tokens の 1 つずつを、どう指したか (欄の名前・[欄=値]・番号 #n)。読んだ版といまの中身で、指した手がかりの並び・親が同じかを比べる */
  labels: string[];
  /** 配列の中を番号だけで指した (版が違うと、番号の意味が変わりうる) */
  numIndexed: boolean;
  /** その場所に、いま値があるか (入れる先の「新しい欄」「配列の最後」は false) */
  exists: boolean;
  /** 最後の区切りの書き方 (入れる先を、番号・ID・最後のどれで指したか) */
  lastKind: Seg["t"] | "root";
}

/**
 * 場所を解く。mode = "existing" は値のある場所だけ、"insert" は入れる先 (新しい欄の名前・配列の最後・配列の番号 = 長さ) も許す
 */
export function resolvePath(doc: unknown, path: unknown, mode: "existing" | "insert" = "existing"): Resolved {
  const segs = parsePath(path);
  if (segs.length === 0) return { tokens: [], labels: [], numIndexed: false, exists: true, lastKind: "root" };
  let cur: unknown = doc;
  const tokens: Token[] = [];
  const labels: string[] = [];
  let numIndexed = false;
  const here = () => (tokens.length ? pointerOf(tokens) : "全体");
  for (let k = 0; k < segs.length; k++) {
    const seg = segs[k];
    const isLast = k === segs.length - 1;
    if (seg.t === "sel") {
      if (seg.deep) {
        const found: Token[][] = [];
        deepFind(cur, seg.key, seg.value, [], found);
        if (found.length === 0) throw new DesignPathError(`${here()} の下に、${seg.key} が「${seg.value}」のものがありません。何も変えていません`, "NOT_FOUND");
        if (found.length > 1) throw new DesignPathError(`${here()} の下に、${seg.key} が「${seg.value}」のものが ${found.length >= 50 ? "50 以上" : found.length} 個あります (${listSome(found.map((f) => pointerOf([...tokens, ...f])), 5)})。1 つに決まる場所で指してください。何も変えていません`, "AMBIGUOUS");
        // 入れ子の途中は、id があれば id、無ければ番号で表す (読んだあとに、別の親へ動いたかを比べる)
        let at: unknown = cur;
        found[0].forEach((tk, j) => {
          const isEnd = j === found[0].length - 1;
          const el = Array.isArray(at) ? at[tk as number] : isRecord(at) ? at[tk as string] : undefined;
          labels.push(isEnd ? `[${seg.key}=${seg.value}]` : Array.isArray(at) ? (isRecord(el) && typeof el.id === "string" ? `[id=${el.id}]` : `#${String(tk)}`) : String(tk));
          at = el;
        });
        tokens.push(...found[0]);
        cur = valueAt(doc, tokens);
        continue;
      }
      if (!Array.isArray(cur)) throw new DesignPathError(`${here()} は配列ではないので、[${seg.key}=${seg.value}] では指せません。何も変えていません`);
      const hit: number[] = [];
      cur.forEach((el, i) => { if (matches(el, seg.key, seg.value)) hit.push(i); });
      if (hit.length === 0) throw new DesignPathError(`${here()} に、${seg.key} が「${seg.value}」のものがありません (いまあるもの: ${listSome(cur.map(identOf).filter((x): x is string => !!x))})。何も変えていません`, "NOT_FOUND");
      if (hit.length > 1) throw new DesignPathError(`${here()} に、${seg.key} が「${seg.value}」のものが ${hit.length} 個あります (番号: ${hit.join(", ")})。ほかの欄で指すか、番号で指してください。何も変えていません`, "AMBIGUOUS");
      tokens.push(hit[0]);
      labels.push(`[${seg.key}=${seg.value}]`);
      cur = cur[hit[0]];
      continue;
    }
    if (Array.isArray(cur)) {
      if (seg.t === "end") {
        if (isLast && mode === "insert") return { tokens: [...tokens, cur.length], labels: [...labels, "-"], numIndexed, exists: false, lastKind: "end" };
        throw new DesignPathError(`「-」(配列の最後) は、入れる先 (insert・move の path) の最後にだけ書けます (${here()})。何も変えていません`);
      }
      if (seg.t !== "num") throw new DesignPathError(`${here()} は配列です。番号 (0 から) か [id=<id>] で指してください (「${seg.raw}」は欄の名前に見えます)。何も変えていません`);
      if (seg.i < cur.length) { tokens.push(seg.i); labels.push(`#${seg.i}`); numIndexed = true; cur = cur[seg.i]; continue; }
      if (isLast && mode === "insert" && seg.i === cur.length) return { tokens: [...tokens, seg.i], labels: [...labels, `#${seg.i}`], numIndexed: true, exists: false, lastKind: "num" };
      throw new DesignPathError(`${here()} には ${cur.length} 個しかありません (番号 ${seg.i} はありません)。何も変えていません`, "NOT_FOUND");
    }
    if (isRecord(cur)) {
      const key = seg.t === "key" ? seg.key : seg.raw; // 物の欄の名前が数字・「-」のとき
      if (Object.hasOwn(cur, key)) { tokens.push(key); labels.push(key); cur = cur[key]; continue; }
      if (isLast && mode === "insert") return { tokens: [...tokens, key], labels: [...labels, key], numIndexed, exists: false, lastKind: "key" };
      throw new DesignPathError(`${here()} に欄「${key}」がありません (ある欄: ${listSome(Object.keys(cur), 30)})。何も変えていません`, "NOT_FOUND");
    }
    throw new DesignPathError(`${here()} は値 (${cur === null ? "null" : typeof cur}) なので、その下の「${seg.raw}」はありません。何も変えていません`, "NOT_FOUND");
  }
  return { tokens, labels, numIndexed, exists: true, lastKind: segs[segs.length - 1].t };
}

function parentOf(doc: unknown, tokens: readonly Token[]): { parent: unknown; last: Token } {
  return { parent: valueAt(doc, tokens.slice(0, -1)), last: tokens[tokens.length - 1] };
}

const clone = <T,>(v: T): T => (v === undefined ? v : structuredClone(v));

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  if (isRecord(a)) {
    if (!isRecord(b)) return false;
    const ka = Object.keys(a);
    return ka.length === Object.keys(b).length && ka.every((k) => Object.hasOwn(b, k) && deepEqual(a[k], b[k]));
  }
  return false;
}

/** 入れる先を決める: 配列なら入れる番号、物なら新しい欄の名前 */
function insertTarget(doc: unknown, path: string, where: PatchOp["where"]): { container: unknown; at: Token; tokens: Token[] } {
  const r = resolvePath(doc, path, "insert");
  if (r.tokens.length === 0) throw new DesignPathError("全体には入れられません。入れる場所 (例: \"/columns/-\") を指してください");
  const { parent, last } = parentOf(doc, r.tokens);
  if (Array.isArray(parent)) {
    let at = last as number;
    if (r.exists && where === "after") at += 1;
    return { container: parent, at, tokens: [...r.tokens.slice(0, -1), at] };
  }
  if (r.exists) {
    const v = valueAt(doc, r.tokens);
    if (Array.isArray(v)) throw new DesignPathError(`${pointerOf(r.tokens)} は配列です。配列に入れるときは、${path}/- (最後)・${path}/<番号>・${path}/[id=<id>] (その前。後ろは where: "after") で場所を指してください。何も変えていません`, "EXISTS");
    throw new DesignPathError(`${pointerOf(r.tokens)} は既にあります。中身を替えるときは op: "replace" を使ってください。何も変えていません`, "EXISTS");
  }
  return { container: parent, at: last, tokens: r.tokens };
}

export interface OpResult {
  op: PatchOpName;
  path: string;
  /** 解いた場所 (番号の並び。直したあとの文書での場所) */
  at: string;
  from?: string;
  before?: unknown;
  after?: unknown;
}

/** 返りに載せる値 (大きいものは、形だけ) */
export function compactValue(v: unknown, maxChars = 1500): unknown {
  if (v === undefined) return undefined;
  const text = JSON.stringify(v);
  if (text === undefined || text.length <= maxChars) return v;
  return { omitted: true, size: text.length, shape: outlineOf(v, 20) };
}

/** 値の形 (配列は 1 つずつの id・名前、物は欄ごとの型)。大きい設計を、全体を読まずに見渡すため */
export function outlineOf(v: unknown, maxItems = 200): unknown {
  const kindOf = (x: unknown): string => {
    if (Array.isArray(x)) return `配列 (${x.length} 個)`;
    if (isRecord(x)) return `物 (${Object.keys(x).length} 欄)`;
    if (typeof x === "string") return x.length > 60 ? `文字 (${x.length} 文字)` : JSON.stringify(x);
    return JSON.stringify(x) ?? String(x);
  };
  if (Array.isArray(v)) {
    return {
      type: "array", length: v.length,
      items: v.slice(0, maxItems).map((el, i) => {
        if (!isRecord(el)) return { index: i, value: kindOf(el) };
        const o: Record<string, unknown> = { index: i };
        for (const k of ["id", "name", "label", "physicalName", "type", "kind", "title"]) if (typeof el[k] === "string") o[k] = el[k];
        return o;
      }),
      ...(v.length > maxItems ? { more: v.length - maxItems } : {}),
    };
  }
  if (isRecord(v)) return { type: "object", keys: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, kindOf(x)])) };
  return v;
}

/** 1 つの操作を当てる (doc を書き換える)。返りは、変わった所 */
export function applyOp(doc: unknown, op: PatchOp): OpResult {
  switch (op.op) {
    case "replace": {
      const r = resolvePath(doc, op.path);
      if (r.tokens.length === 0) throw new DesignPathError("全体は替えられません (全体を置き換えるときは、その種類の保存の道具を使います)。替える場所を指してください");
      if (op.value === undefined) throw new DesignPathError(`replace には value が要ります (${op.path})`);
      const { parent, last } = parentOf(doc, r.tokens);
      const before = valueAt(doc, r.tokens);
      if (Array.isArray(parent)) parent[last as number] = clone(op.value);
      else (parent as Record<string, unknown>)[last as string] = clone(op.value);
      return { op: "replace", path: op.path, at: pointerOf(r.tokens), before, after: op.value };
    }
    case "remove": {
      const r = resolvePath(doc, op.path);
      if (r.tokens.length === 0) throw new DesignPathError("全体は消せません (設計を消すときは、その種類の削除の道具を使います)。消す場所を指してください");
      const { parent, last } = parentOf(doc, r.tokens);
      const before = valueAt(doc, r.tokens);
      if (Array.isArray(parent)) parent.splice(last as number, 1);
      else delete (parent as Record<string, unknown>)[last as string];
      return { op: "remove", path: op.path, at: pointerOf(r.tokens), before };
    }
    case "insert": {
      if (op.value === undefined) throw new DesignPathError(`insert には value が要ります (${op.path})`);
      const t = insertTarget(doc, op.path, op.where);
      if (Array.isArray(t.container)) t.container.splice(t.at as number, 0, clone(op.value));
      else (t.container as Record<string, unknown>)[t.at as string] = clone(op.value);
      return { op: "insert", path: op.path, at: pointerOf(t.tokens), after: op.value };
    }
    case "move": {
      if (typeof op.from !== "string") throw new DesignPathError(`move には from (動かす元の場所) が要ります (${op.path})`);
      const src = resolvePath(doc, op.from);
      if (src.tokens.length === 0) throw new DesignPathError("全体は動かせません。動かす元 (from) を指してください");
      const moved = valueAt(doc, src.tokens);
      const { parent, last } = parentOf(doc, src.tokens);
      if (Array.isArray(parent)) parent.splice(last as number, 1);
      else delete (parent as Record<string, unknown>)[last as string];
      let t: ReturnType<typeof insertTarget>;
      try {
        t = insertTarget(doc, op.path, op.where);
      } catch (e) {
        if (e instanceof DesignPathError) throw new DesignPathError(`動かす先 ${op.path}: ${e.message} (動かす元 ${op.from} を取り除いたあとの中身で、動かす先を探します。自分の中へは動かせません)`, e.code);
        throw e;
      }
      if (Array.isArray(t.container)) t.container.splice(t.at as number, 0, moved);
      else (t.container as Record<string, unknown>)[t.at as string] = moved;
      return { op: "move", path: op.path, from: pointerOf(src.tokens), at: pointerOf(t.tokens), before: identOf(moved) ?? undefined };
    }
    default:
      throw new DesignPathError(`op「${String((op as { op?: unknown }).op)}」は使えません (insert・replace・remove・move のどれか)`);
  }
}

/** 渡された操作の並びの形を確かめる (中身を見る前に) */
export function readOps(raw: unknown, max = 100): PatchOp[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new DesignPathError("ops は、操作 ({ op, path, value? / from? }) の並びで指定してください (1 つ以上)");
  if (raw.length > max) throw new DesignPathError(`1 回の ops は ${max} 個までです (分けて呼んでください)`);
  return raw.map((o, i) => {
    if (!isRecord(o)) throw new DesignPathError(`ops[${i}] は { op, path, … } の形で指定してください`);
    if (o.op !== "insert" && o.op !== "replace" && o.op !== "remove" && o.op !== "move") throw new DesignPathError(`ops[${i}].op「${String(o.op)}」は使えません (insert・replace・remove・move のどれか)`);
    if (typeof o.path !== "string") throw new DesignPathError(`ops[${i}].path (場所) は文字列で指定してください`);
    if ((o.op === "insert" || o.op === "replace") && o.value === undefined) throw new DesignPathError(`ops[${i}] (${o.op}) には value が要ります`);
    if (o.op === "move" && typeof o.from !== "string") throw new DesignPathError(`ops[${i}] (move) には from (動かす元の場所) が要ります`);
    if (o.where !== undefined && o.where !== "before" && o.where !== "after") throw new DesignPathError(`ops[${i}].where は "before" か "after" で指定してください`);
    return { op: o.op, path: o.path, ...(o.value !== undefined ? { value: o.value } : {}), ...(typeof o.from === "string" ? { from: o.from } : {}), ...(o.where ? { where: o.where } : {}) } as PatchOp;
  });
}

/**
 * 読んだ版 (base) といまの中身 (current) が違うとき、操作が触る場所と、場所を指す手がかりが、その間に変わっていないかを確かめる。
 * 変わっていなければ null (いまの中身に当てて、ほかの変更と両方を残してよい)。変わっていれば、その理由。
 * - 配列の中を番号だけで指した操作は、必ず断る (並べ替え・足し引きで、番号の指すものが変わりうるため。[id=…] で指す)
 * - 指した手がかり (指した ID の要素がある並び・その親) が、消えた・動いた (別の親へ)・2 つになったときは断る
 * - 替える・消す・動かす元は、その値が変わっていれば断る。入れる先の手がかり (ID で指した 1 つ) は、あればよい (中身は比べない)
 */
export function conflictOf(base: unknown, current: unknown, ops: readonly PatchOp[]): string | null {
  const b = structuredClone(base);
  const c = structuredClone(current);
  const check = (p: string, mode: "existing" | "insert", compareValue: boolean): string | null => {
    let rb: Resolved;
    let rc: Resolved;
    try { rb = resolvePath(b, p, mode); } catch (e) { return `読んだ版 (baseVersion) の中身では、${p} が解けません (${(e as Error).message})`; }
    try { rc = resolvePath(c, p, mode); } catch (e) { return `いまの中身では、${p} が解けません (読んだあとに、指した手がかりが消えた・2 つになった。${(e as Error).message})`; }
    if (rc.numIndexed || rb.numIndexed) return `${p} は配列の中を番号で指しています。読んだあとに設計が変わっているので、番号の指すものが変わっているかもしれません ([id=…] のように ID で指してください)`;
    const pb = rb.labels.slice(0, -1).join("/");
    const pc = rc.labels.slice(0, -1).join("/");
    if (pb !== pc) return `${p} の並び・親が、読んだあとに動いています (読んだとき: /${pb}、いま: /${pc})`;
    if (rb.exists !== rc.exists) return `${p} が、読んだあとに${rc.exists ? "足されて" : "消されて"}います`;
    if (compareValue && rc.exists && !deepEqual(valueAt(b, rb.tokens), valueAt(c, rc.tokens))) return `${p} の中身が、読んだあとに変えられています`;
    return null;
  };
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    const checks: Array<[string, "existing" | "insert", boolean]> = [];
    if (op.op === "replace" || op.op === "remove") checks.push([op.path, "existing", true]);
    if (op.op === "move") checks.push([op.from!, "existing", true]);
    if (op.op === "insert" || op.op === "move") checks.push([op.path, "insert", false]);
    for (const [p, mode, cmp] of checks) {
      const why = check(p, mode, cmp);
      if (why) return `ops[${i}] (${op.op}): ${why}`;
    }
    // 次の操作は、前の操作を当てたあとの中身で確かめる (読んだ版といまの中身の両方に当てる)
    try { applyOp(b, op); } catch (e) { return `ops[${i}] (${op.op}): 読んだ版 (baseVersion) の中身に当たりません (${(e as Error).message})`; }
    try { applyOp(c, op); } catch (e) { return `ops[${i}] (${op.op}): ${(e as Error).message}`; }
  }
  return null;
}

export interface ChangedPlace { at: string; change: "changed" | "added" | "removed" | "reordered" }

/**
 * 読んだ版といまの中身の違う場所 (ほかの人・AI が変えた所)。id を持つ物の配列は id で突き合わせ、場所を [id=…] で書く。多いときは limit 個まで
 */
export function changedPlaces(base: unknown, current: unknown, limit = 30): { places: ChangedPlace[]; more: number } {
  const out: ChangedPlace[] = [];
  let total = 0;
  const push = (at: string, change: ChangedPlace["change"]) => { total++; if (out.length < limit) out.push({ at: at || "/", change }); };
  const idKeyed = (xs: unknown[]): Map<string, unknown> | null => {
    const m = new Map<string, unknown>();
    for (const x of xs) { if (!isRecord(x) || typeof x.id !== "string" || m.has(x.id)) return null; m.set(x.id, x); }
    return m;
  };
  const walk = (x: unknown, y: unknown, at: string) => {
    if (deepEqual(x, y)) return;
    if (Array.isArray(x) && Array.isArray(y)) {
      const mx = idKeyed(x);
      const my = idKeyed(y);
      if (mx && my) {
        for (const [id, v] of mx) { const sel = `${at}/[id=${escapeToken(id)}]`; if (!my.has(id)) push(sel, "removed"); else walk(v, my.get(id), sel); }
        for (const id of my.keys()) if (!mx.has(id)) push(`${at}/[id=${escapeToken(id)}]`, "added");
        const common = (xs: string[], keep: Map<string, unknown>) => xs.filter((id) => keep.has(id));
        if (common([...mx.keys()], my).join("\u0000") !== common([...my.keys()], mx).join("\u0000")) push(at, "reordered");
        return;
      }
      const n = Math.max(x.length, y.length);
      for (let i = 0; i < n; i++) {
        if (i >= y.length) push(`${at}/${i}`, "removed");
        else if (i >= x.length) push(`${at}/${i}`, "added");
        else walk(x[i], y[i], `${at}/${i}`);
      }
      return;
    }
    if (isRecord(x) && isRecord(y)) {
      for (const k of Object.keys(x)) { const p = `${at}/${escapeToken(k)}`; if (!Object.hasOwn(y, k)) push(p, "removed"); else walk(x[k], y[k], p); }
      for (const k of Object.keys(y)) if (!Object.hasOwn(x, k)) push(`${at}/${escapeToken(k)}`, "added");
      return;
    }
    push(at, "changed");
  };
  walk(base, current, "");
  return { places: out, more: total - out.length };
}

// ── 設計の中の参照切れ (#1800) ─────────────────────────────────────

/** 設計の中の参照とみなす欄 (…Id / …Ids。id そのもの・ほかの設計を指す referenced… は除く) */
const LOCAL_REF_KEY = /^(?!referenced)[A-Za-z]*(Id|Ids)$/;

function collectIds(doc: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(doc)) for (const x of doc) collectIds(x, out);
  else if (isRecord(doc)) {
    if (typeof doc.id === "string") out.add(doc.id);
    for (const v of Object.values(doc)) if (v && typeof v === "object") collectIds(v, out);
  }
  return out;
}

function collectRefs(doc: unknown, at: Token[] = [], out: Array<{ at: Token[]; key: string; value: string }> = []): typeof out {
  if (Array.isArray(doc)) doc.forEach((x, i) => collectRefs(x, [...at, i], out));
  else if (isRecord(doc)) {
    for (const [k, v] of Object.entries(doc)) {
      if (k !== "id" && LOCAL_REF_KEY.test(k)) {
        if (typeof v === "string") out.push({ at: [...at, k], key: k, value: v });
        else if (Array.isArray(v)) v.forEach((x, i) => { if (typeof x === "string") out.push({ at: [...at, k, i], key: k, value: x }); });
      }
      if (v && typeof v === "object") collectRefs(v, [...at, k], out);
    }
  }
  return out;
}

/**
 * この変更 (と、読んだあとのほかの変更を合わせた結果) で増えた、設計の中の参照切れ。
 * 読んだ版・いまの中身・直したあとのどれかで、この設計の中の id だった値を指す参照 (…Id / …Ids の欄) が、直したあとに指す先を失ったもの。
 * いまの中身で既に切れていたものは出さない (ほかの設計の id を指す参照は、この設計の id と重ならない限り見ない)
 */
export function addedLocalRefBreaks(base: unknown, current: unknown, after: unknown, limit = 20): Array<{ at: string; key: string; value: string }> {
  const afterIds = collectIds(after);
  const local = new Set([...collectIds(base), ...collectIds(current), ...afterIds]);
  const brokenNow = new Set(collectRefs(current).filter((r) => local.has(r.value) && !collectIds(current).has(r.value)).map((r) => `${r.key}|${r.value}`));
  const out: Array<{ at: string; key: string; value: string }> = [];
  for (const r of collectRefs(after)) {
    if (!local.has(r.value) || afterIds.has(r.value) || brokenNow.has(`${r.key}|${r.value}`)) continue;
    out.push({ at: pointerOf(r.at), key: r.key, value: r.value });
    if (out.length >= limit) break;
  }
  return out;
}
