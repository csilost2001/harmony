/**
 * 開発コンテナの雛形 (NestJS 系) の「DB ごとのブロック」を、アプリの techStack に合わせて消す規則 (#1560)。
 *
 * 雛形のファイル (docker-compose.yml・.devcontainer/*・Dockerfile・README.snippet.md) には、`techStack.database.type` と
 * `techStack.backend.orm` ごとのブロック (`# @db <種別>` … `# @end-db`、`# @orm <名前>` … `# @end-orm`) が全部入っている。
 * 写すとき (generate-code の SKILL.md「DB ごとのブロック」) は、合うブロックを残し、合わないブロックを中身ごと消す。
 * **この規則はここだけに持つ**。雛形の更新の比較 (scaffold.ts) と、雛形の検査 (generateCodeDbBlocks.test.ts) が同じ関数を使う。
 *
 * もう 1 つの規則 (規則 7、#1587): 雛形の `__DB_VERSION__` は、`techStack.database.version` (DB の image のタグ) に置き換える。
 * 版は DB ごとの既定 (postgresql 15 / mysql 8) があり、image のタグに入る値なので、決まった形 (数字とドット + 小文字英数字のサフィックス 1 つ。`16`・`8.4`・`16-alpine`) でない値は既定に戻す。
 */
import fs from "node:fs/promises";
import path from "node:path";

/** techStack.database.type の既定 (schema の default) */
export const DEFAULT_DB = "postgresql";
/** techStack.backend.orm の既定 (schema の default。推奨) */
export const DEFAULT_ORM = "prisma";

/** techStack.database.version の既定 (DB の image のタグ。雛形に DB サービスがある DB だけ) */
export const DEFAULT_DB_VERSIONS: ReadonlyMap<string, string> = new Map([["postgresql", "15"], ["mysql", "8"]]);
/** 雛形の中で、DB の版に置き換える印 (規則 7) */
export const DB_VERSION_TOKEN = "__DB_VERSION__";
/** DB の版として通す形 (image のタグに入るので、任意の文字列は通さない): 数字とドット (`16`・`8.4`。先頭 0 の `016` も docker のタグとして有効なので通す) + ハイフンと小文字英数字のサフィックス 1 つ (`16-alpine`・`16.4-bookworm`。サフィックスは、単語 (`alpine`)、または数字で終わる単語に `.数字` が続く形 (`alpine3.20`)。`alpine.3` `alpine3.` は不可)。全体で 32 文字まで */
const DB_VERSION_FORM = /^[0-9]+(?:\.[0-9]+)*(?:-(?:[a-z][a-z0-9]*|[a-z][a-z0-9]*[0-9](?:\.[0-9]+)+))?$/;
export const DB_VERSION_MAX_LENGTH = 32;

/** 版として使える形か (trim したあと) */
export function isUsableDbVersion(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const v = raw.trim();
  return v.length <= DB_VERSION_MAX_LENGTH && DB_VERSION_FORM.test(v);
}

/** dbVersion は省略できる (省略、または形が合わないときは、DB ごとの既定) */
export interface BlockContext { db: string; orm: string; dbVersion?: string }

/** harmony.json の database.version (生の値) から、使う版を決める。文字列で、上の形 (数字とドット + 小文字英数字のサフィックス 1 つ、32 文字まで) のときだけ通し、それ以外は DB ごとの既定 (雛形に DB サービスが無い DB は、指定があっても undefined) */
export function resolveDbVersion(db: string, raw: unknown): string | undefined {
  const dflt = DEFAULT_DB_VERSIONS.get(db.toLowerCase()); // Map で引く (database.type が `__proto__` / `constructor` でも既定にならない)
  if (dflt === undefined) return undefined; // 雛形に DB サービスが無い DB (sqlite・sqlserver・oracle) は、版を使わない
  return isUsableDbVersion(raw) ? raw.trim() : dflt;
}

const OPEN = /^(?:#|\/\/|<!--)\s*@(db|orm)\s+([a-z0-9,]+)\s*(?:-->)?$/i;
const CLOSE = /^(?:#|\/\/|<!--)\s*@end-(db|orm)\s*(?:-->)?$/i;
/** ブロックのマーカー行が残っているかを見る正規表現 */
export const BLOCK_MARKER_LINE = /^\s*(?:#|\/\/|<!--)\s*@(?:db|orm|end-db|end-orm)\b/im;

/**
 * 規則 1〜5: 一致するブロックはマーカー行だけ消して中身を残し、一致しないブロックはマーカー行と中身を消す。
 * ブロックは入れ子になる (外側が一致しなければ内側ごと消える)。マーカーの行以外は変えない。種類 (`db` / `orm`) と名前は大文字小文字を区別しない。
 * 開始と終了が対応しない (数が合わない・種類が違う) ときは Error。
 */
export function pruneScaffoldBlocks(text: string, ctx: BlockContext): string {
  const out: string[] = [];
  const stack: { kind: string; keep: boolean }[] = [];
  for (const line of text.split("\n")) {
    const t = line.trim();
    const open = t.match(OPEN);
    if (open) {
      const kind = open[1].toLowerCase();
      stack.push({ kind, keep: open[2].toLowerCase().split(",").includes((kind === "db" ? ctx.db : ctx.orm).toLowerCase()) });
      continue;
    }
    const close = t.match(CLOSE);
    if (close) {
      const top = stack.pop();
      if (!top) throw new Error("終了マーカーが多い");
      if (top.kind !== close[1].toLowerCase()) throw new Error(`開始マーカー (@${top.kind}) と終了マーカー (@end-${close[1].toLowerCase()}) の種類が違う`);
      continue;
    }
    if (stack.every((b) => b.keep)) out.push(line);
  }
  if (stack.length !== 0) throw new Error("開始マーカーに終了マーカーが無い");
  return out.join("\n");
}

/** compose.yml で、中身が空になると「値の無いキー」になる 2 つ (DB のブロックが全部消える sqlserver / oracle で起きる) */
const EMPTYABLE_KEYS = /^(\s*)(environment|volumes):\s*$/;

/**
 * 規則 6: ブロックを消した結果、子の行が 1 つも無い `environment:` / `volumes:` の行を消す (YAML のファイルだけ)。
 * 子の行 = そのキーより深いインデントの、空でもコメントでもない行 (YAML では、同じインデントの `- ` で始まる行も、そのキーの子)
 */
export function dropEmptyComposeKeys(text: string): string {
  const lines = text.split("\n");
  const drop = new Set<number>();
  lines.forEach((line, i) => {
    const m = line.match(EMPTYABLE_KEYS);
    if (!m) return;
    const indent = m[1].length;
    for (let j = i + 1; j < lines.length; j++) {
      const t = lines[j].trim();
      if (t === "" || t.startsWith("#")) continue;
      const ind = lines[j].length - lines[j].trimStart().length;
      if (ind > indent || (ind === indent && t.startsWith("- "))) return; // 子がある
      break;
    }
    drop.add(i);
  });
  return drop.size ? lines.filter((_, i) => !drop.has(i)).join("\n") : text;
}

/** 規則 7: `__DB_VERSION__` を DB の版に置き換える (全ファイル)。ctx.dbVersion が無い・形が合わないときは DB ごとの既定。既定の無い DB (sqlite など) は置き換えない (印はブロックの中にしか無いので、残らない) */
export function applyDbVersion(text: string, ctx: BlockContext): string {
  const v = resolveDbVersion(ctx.db, ctx.dbVersion);
  return v === undefined ? text : text.split(DB_VERSION_TOKEN).join(v);
}

/** 雛形のファイル 1 つに規則 1〜7 を当てる (YAML の規則 6 は YAML だけ)。ブロックが壊れているときは Error */
export function pruneScaffoldFile(relPath: string, text: string, ctx: BlockContext): string {
  const pruned = applyDbVersion(pruneScaffoldBlocks(text, ctx), ctx);
  return /\.ya?ml$/i.test(relPath) ? dropEmptyComposeKeys(pruned) : pruned;
}

/** dbVersionDrift が読むアプリの 1 行の長さの上限 (これより長い行は image の行ではないので読まない。照合の時間を行の長さで抑える) */
const DRIFT_MAX_LINE = 512;

/**
 * 雛形(印入り)をブロックだけ剪定し(印は残す)、印 (`__DB_VERSION__`) を含む行だけを取り出して、アプリのファイルのどこかの行がその行と一致するときの、印の位置の値を調べる。
 * 一致した行の値がどれも techStack の版と違うとき、その値を返す (版が合う行が 1 つでもあれば、または一致する行が無ければ null)。
 * ファイルのほかの行 (利用者が足した service・環境変数、末尾の改行の有無) は見ない。行は前後の空白を落として比べる。
 * 印を持つ行ごとに 1 本の正規表現 (`^…$`、他の文字は escape、印は `[0-9][0-9a-z.-]*` の捕獲 (数字で始まる値だけ。`latest` や変数は読まない))。隣り合う印は 1 つの捕獲にまとめ、アプリの行は 512 文字までしか読まないので、照合は短い行 1 本ぶんの時間で済む。
 * 版を使わない DB・印が無いファイル・版が合っているときは null。YAML でないファイル (README の節) は呼び出し側 (getScaffoldUpdate) が対象にしない
 */
export function dbVersionDrift(relPath: string, templateText: string, appText: string, ctx: BlockContext): string | null {
  const want = resolveDbVersion(ctx.db, ctx.dbVersion);
  if (want === undefined) return null;
  for (const values of appDbVersionsByLine(relPath, templateText, appText, ctx)) {
    if (values.length && !values.includes(want)) return values[0];
  }
  return null;
}

/** 雛形の印 (`__DB_VERSION__`) を持つ行ごとに、アプリのファイルの同じ形の行に書かれている値 (行ごとの配列。1 行に印が複数あれば、その全部)。印が無い・ブロックが壊れているときは空 */
function appDbVersionsByLine(relPath: string, templateText: string, appText: string, ctx: BlockContext): string[][] {
  let pruned: string;
  try {
    pruned = pruneScaffoldBlocks(templateText, ctx);
    if (/\.ya?ml$/i.test(relPath)) pruned = dropEmptyComposeKeys(pruned);
  } catch { return []; }
  const tokenLines = [...new Set(pruned.split("\n").map((l) => l.trim()).filter((l) => l.includes(DB_VERSION_TOKEN)))];
  if (tokenLines.length === 0) return [];
  const esc = (t: string): string => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const patterns = tokenLines.map((l) => new RegExp(`^${l.split(new RegExp(`(?:${DB_VERSION_TOKEN})+`)).map(esc).join("([0-9][0-9a-z.-]*)")}$`));
  const appLines = appText.split("\n").map((l) => l.trim()).filter((l) => l.length <= DRIFT_MAX_LINE);
  return patterns.map((re) => appLines.flatMap((line) => { const m = re.exec(line); return m ? m.slice(1) : []; }));
}

/** 版のメジャーの部分 (PostgreSQL は先頭の数字。MySQL / MariaDB は 8.0 と 8.4 が別の系列なので、先頭の 2 つ) */
export function dbMajorOf(db: string, version: string): string {
  const parts = version.split(/[.-]/);
  return /^(mysql|mariadb)$/i.test(db) ? parts.slice(0, 2).join(".") : parts[0];
}

/** メジャー版の大小 (数字の並びとして比べる。8.4 > 8.0、16 > 15) */
function compareMajor(a: string, b: string): number {
  const pa = a.split(".").map(Number), pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * アプリのファイルに書かれている DB の版と、techStack の版 (これから雛形が入れる版) で、メジャー版が違うとき、その組を返す (#1592)。
 * メジャー版をまたぐと、既存のデータのボリュームは新しい版で起動しない (PostgreSQL) ので、取り込む前に知らせる。同じ・版を使わない DB・印が無いファイルは null。
 * downgrade は、techStack の版の方が古いとき (アプリの image を手で上げた・techStack が省略で既定のまま、など)。このときは、ボリュームではなく techStack の版を確かめる
 */
export function dbMajorChange(relPath: string, templateText: string, appText: string, ctx: BlockContext): { from: string; to: string; downgrade: boolean } | null {
  const want = resolveDbVersion(ctx.db, ctx.dbVersion);
  if (want === undefined) return null;
  // 片方がもう片方の先頭 (mysql:8 と 8.4) のときは、同じ系列として扱う (8 は 8.x の最新を指すタグ)
  const same = (a: string, b: string): boolean => a === b || a.startsWith(`${b}.`) || b.startsWith(`${a}.`);
  const wantMajor = dbMajorOf(ctx.db, want);
  for (const values of appDbVersionsByLine(relPath, templateText, appText, ctx)) {
    const other = values.find((v) => !same(dbMajorOf(ctx.db, v), wantMajor));
    if (other !== undefined && !values.includes(want)) return { from: other, to: want, downgrade: compareMajor(wantMajor, dbMajorOf(ctx.db, other)) < 0 };
  }
  return null;
}

/** ブロックが壊れていても止めない版 (更新の比較用)。壊れていれば、消さずにそのまま返す */
export function pruneScaffoldFileSafe(relPath: string, text: string, ctx: BlockContext): string {
  try { return pruneScaffoldFile(relPath, text, ctx); } catch { return text; }
}

/** harmony.json の techStack から、ブロックを選ぶ値 (database.type は省略時 postgresql、backend.orm は省略時 prisma) と DB の版 (database.version。省略・不正は DB ごとの既定)。読めなければ既定 */
export async function blockContextOf(root: string): Promise<BlockContext> {
  try {
    const hj: unknown = JSON.parse(await fs.readFile(path.join(root, "harmony.json"), "utf-8"));
    const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
    const ts = rec(rec(hj)?.techStack);
    const pick = (v: unknown, dflt: string): string => (typeof v === "string" && v.trim() ? v.trim().toLowerCase() : dflt);
    const database = rec(ts?.database);
    const db = pick(database?.type, DEFAULT_DB);
    return { db, orm: pick(rec(ts?.backend)?.orm, DEFAULT_ORM), dbVersion: resolveDbVersion(db, database?.version) };
  } catch { return { db: DEFAULT_DB, orm: DEFAULT_ORM, dbVersion: DEFAULT_DB_VERSIONS.get(DEFAULT_DB) }; }
}
