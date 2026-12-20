/**
 * 性質の試験 (ランダムな入力の試験) の小さな道具 (#1557 の 35)。試験だけが使う。新しい依存 (fast-check など) は足さず、ここに自前で持つ。
 *
 * - 種 (seed) つきの乱数 (mulberry32): 同じ種なら、同じ入力を作る。回ごとの種は、基準の種から決まる
 * - 値の作り手 (Gen): 数・文字 (空・長い・改行・絵文字・引用符・制御文字など)・配列・入れ子のオブジェクト・JSON
 * - forAll: 入力を作って性質を確かめる。落ちたら、その回の種・入力・元の失敗を 1 つの Error にまとめて出す (同じ失敗をもう一度起こせる)
 *
 * 環境の値 (落ちたあとの再現・探索用): PROPERTY_SEED (基準の種を変える。既定は、試験ごとの決まった値 = 毎回同じ入力) /
 * PROPERTY_RUNS (回数を変える)。落ちた回だけを流し直すには、メッセージの「PROPERTY_SEED=… PROPERTY_RUNS=1」をそのまま付ける
 * 例 (ES の 1 回目 = 基準の種そのもの): forAll("名前", { seed: 1 }, (g) => g.json(3), (v) => { … })
 */

/** 種つきの乱数 (0 以上 1 未満) */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SPECIAL_CHARS = ["\n", "\r\n", "\r", "\t", " ", "　", "\0", "​", "‮", "\\", "\"", "'", "`", "$", "<", ">", "&", "%", "{", "}", "[", "]", "/", "*", "日本語", "ｱｲｳ", "😀", "👨‍👩‍👧", "é", "́", "\ud83d" /* 対の無い上位サロゲート */, "a".repeat(40)];
const WORD_CHARS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-.";

export class Gen {
  constructor(readonly rand: () => number) {}
  /** lo 以上 hi 以下の整数 */
  int(lo: number, hi: number): number { return lo + Math.floor(this.rand() * (hi - lo + 1)); }
  bool(p = 0.5): boolean { return this.rand() < p; }
  pick<T>(xs: readonly T[]): T { return xs[this.int(0, xs.length - 1)]; }
  /** 英数字と _ - . の並び (名前・id・語) */
  word(min = 1, max = 8): string { let s = ""; for (let n = this.int(min, max); n > 0; n--) s += WORD_CHARS[this.int(0, WORD_CHARS.length - 1)]; return s; }
  /** 特殊な文字 (改行・制御文字・絵文字・引用符・対の無いサロゲートなど) を混ぜた文字。空・長いものも出る */
  string(maxLen = 24): string {
    const r = this.rand();
    if (r < 0.1) return "";
    if (r < 0.15) return this.word(200, 600); // 長い
    let s = "";
    for (let n = this.int(1, maxLen); n > 0; n--) s += this.bool(0.4) ? this.pick(SPECIAL_CHARS) : this.word(1, 4);
    return s;
  }
  /** 行の並び (各行は改行を含まない)。行は、少ない種類の中から選ぶので、前後で重なる行が出やすい */
  lines(maxLines: number, vocabulary = 6): string[] {
    const vocab = Array.from({ length: vocabulary }, (_, i) => (this.bool(0.15) ? "" : `${this.word(0, 4)}${i}`));
    return Array.from({ length: this.int(0, maxLines) }, () => this.pick(vocab));
  }
  /** JSON の値 (null・真偽・数・文字・配列・オブジェクト)。depth は入れ子の深さの上限。id を持つオブジェクト (重なる id を含む) も出る */
  json(depth = 3): unknown {
    const r = this.rand();
    if (depth <= 0 || r < 0.35) return this.leaf();
    if (r < 0.65) return Array.from({ length: this.int(0, 5) }, () => this.json(depth - 1));
    const o: Record<string, unknown> = {};
    if (this.bool(0.4)) o.id = this.pick(["a", "b", "c", "s1", "s2"]); // id は少ない種類にして、重なりを出す
    for (let n = this.int(0, 4); n > 0; n--) o[this.pick(["k", "name", "steps", "x", "y", "list", "__proto__x", "constructor", "0", this.word()])] = this.json(depth - 1);
    return o;
  }
  leaf(): unknown {
    const r = this.rand();
    if (r < 0.15) return null;
    if (r < 0.3) return this.bool();
    if (r < 0.55) return this.pick([0, 1, -1, 1.5, 1e21, 2 ** 53, -0.5, this.int(-100, 100)]);
    return this.string();
  }
}

/** 値を、JSON の形の深い複製にする */
export const cloneJson = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** 深い等しさ (JSON の値)。キーの順は問わない */
export function deepEqualJson(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => deepEqualJson(x, b[i]));
  if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(b)) {
    const ka = Object.keys(a), kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && deepEqualJson((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
  }
  return false;
}

export interface ForAllOptions {
  /** 基準の種 (既定: 試験ごとに決まった値)。環境の値 PROPERTY_SEED があれば、そちらを使う */
  seed?: number;
  /** 回数 (既定 300)。環境の値 PROPERTY_RUNS があれば、そちらを使う */
  runs?: number;
}

const envNumber = (name: string): number | undefined => {
  // shared は node の型を持たないので、globalThis から読む (ブラウザ側で読み込まれても落ちない)
  const raw = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[name];
  const n = raw === undefined || raw === "" ? NaN : Number(raw);
  return Number.isFinite(n) ? n : undefined;
};
const show = (v: unknown): string => {
  let s: string;
  try { s = JSON.stringify(v, (_k, x) => (typeof x === "string" && /[\ud800-\udfff]/.test(x) ? x.replace(/[\ud800-\udfff]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`) : x), 2) ?? String(v); } catch { s = String(v); }
  return s.length > 3000 ? `${s.slice(0, 3000)}\n…(${s.length} 文字のうち、先頭 3000 文字)` : s;
};

/** i 回目の種 (1 回目は、基準の種そのもの) */
export const seedOf = (base: number, i: number): number => (base + Math.imul(i, 0x9e3779b1)) >>> 0;

/**
 * 入力を runs 回作り、性質 (prop。落ちるときは例外を投げる・false を返す) を確かめる。
 * 落ちたら、その回の種・入力・元の失敗を出す (同じ種で同じ入力が作れる)。
 */
export function forAll<T>(name: string, opts: ForAllOptions, make: (g: Gen) => T, prop: (input: T) => void | boolean): void {
  const base = envNumber("PROPERTY_SEED") ?? opts.seed ?? 20261220;
  const runs = envNumber("PROPERTY_RUNS") ?? opts.runs ?? 300;
  for (let i = 0; i < runs; i++) {
    const seed = seedOf(base, i);
    const input = make(new Gen(mulberry32(seed)));
    let failure: unknown;
    try { if (prop(input) === false) failure = new Error("性質が false を返しました"); } catch (e) { failure = e; }
    if (failure !== undefined) {
      const why = failure instanceof Error ? failure.message : String(failure);
      throw new Error(`性質の試験「${name}」が ${i + 1} 回目 (種 ${seed}) で落ちました。\n同じ失敗を起こすには: PROPERTY_SEED=${seed} PROPERTY_RUNS=1\n入力:\n${show(input)}\n失敗: ${why}`, { cause: failure });
    }
  }
}
