/**
 * 仮の ID (作成の窓が、日本語の名前などから英語の ID を作れないときに入れる `screen-001` の形) の決まり。ここが 1 か所の正本 (#1763)。
 *
 * - 作成の窓 (画面・テーブル・処理フロー) が最初から入れる仮の ID
 * - ほかの種類の作成の窓 (帳票・業務フロー・シーケンス・DB ビュー・ビュー定義・ページレイアウト・ガジェット) の「仮の ID を付ける」
 * - 点検の「仮の ID が残っています」(情報) の見分け
 * の 3 つが、ここの頭 (TEMPORARY_ID_PREFIX)・形・番号の決め方を使う。
 *
 * 番号は、いまある同じ頭の仮の ID の、いちばん大きい番号の次 (消した設計の番号を使い回さない: 残った参照や保存前の版と混ざるため)。
 * 限り: サーバに無い番号 (消した設計の、いちばん大きい番号) までは追えない。いちばん大きい番号の設計を消すと、その番号はもう一度使われうる。
 *
 * 仮の ID は、ファイル名・URL・参照に使われるため、意味のある ID に変える (「ID 変更」) ことを勧める。
 * 仕様: docs/spec/ui-first-run-ux.md 3 章 / docs/spec/design-check.md
 */

/** 仮の ID の頭 (設計の種類ごと)。ここに無い種類は item */
export const TEMPORARY_ID_PREFIX = {
  screen: "screen",
  table: "table",
  processFlow: "flow",
  businessFlow: "business-flow",
  report: "report",
  sequence: "sequence",
  viewDefinition: "view-definition",
  view: "view",
  pageLayout: "layout",
  gadget: "gadget",
  item: "item",
} as const;
export type TemporaryIdKind = keyof typeof TEMPORARY_ID_PREFIX;

/** 設計の種類の呼び名 (作成の窓の entityLabel) → 種類。分からないものは item */
export function temporaryKindOfLabel(label: string): TemporaryIdKind {
  if (label.includes("ガジェット")) return "gadget";
  if (label.includes("画面")) return "screen";
  if (label.includes("テーブル")) return "table";
  if (label.includes("業務フロー")) return "businessFlow";
  if (label.includes("処理フロー")) return "processFlow";
  if (label.includes("帳票")) return "report";
  if (label.includes("シーケンス")) return "sequence";
  if (label.includes("ビュー定義") || label.includes("ViewDefinition")) return "viewDefinition";
  if (label.includes("ビュー")) return "view";
  if (label.includes("レイアウト")) return "pageLayout";
  return "item";
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** 頭は長いものから (view-definition を view より先に) */
const PREFIXES = [...new Set(Object.values(TEMPORARY_ID_PREFIX))].sort((a, b) => b.length - a.length);
/** 仮の ID の形: `<頭>-<3〜6 桁の数>` (例: screen-001)。7 桁以上 (日付の report-20261231 など) は仮とみなさない */
const TEMPORARY_ID = new RegExp(`^(${PREFIXES.map(escapeRe).join("|")})-(\\d{3,6})$`);
/** 以前の「仮の ID を付ける」が付けた形 (`<頭>-<16 進 8 桁>`)。点検は、これも仮と見分ける。日付 (report-20261231) や英単語を仮と誤らないよう、数字と a〜f の両方を含むものだけ */
const LEGACY_TEMPORARY_ID = new RegExp(`^(${PREFIXES.map(escapeRe).join("|")})-(?=[0-9a-f]*\\d)(?=[0-9a-f]*[a-f])[0-9a-f]{8}$`);
/** テーブルの仮の物理名 (DB のテーブル名になる): `table_001` */
const TEMPORARY_PHYSICAL_NAME = /^table_\d{3,6}$/;

/** 仮の ID の形か (どの種類の頭でも。以前の「仮の ID を付ける」の形も) */
export function isTemporaryId(id: string | undefined | null): boolean {
  return typeof id === "string" && (TEMPORARY_ID.test(id) || LEGACY_TEMPORARY_ID.test(id));
}

/** テーブルの仮の物理名の形か (`table_001`) */
export function isTemporaryPhysicalName(name: string | undefined | null): boolean {
  return typeof name === "string" && TEMPORARY_PHYSICAL_NAME.test(name);
}

const pad = (n: number): string => String(n).padStart(3, "0");

/** 同じ頭の仮の ID (と、テーブルの仮の物理名) の、いちばん大きい番号。無ければ 0 */
function maxTemporaryNumber(prefix: string, ids: Iterable<string>, physicalNames: Iterable<string>): number {
  let max = 0;
  const idRe = new RegExp(`^${escapeRe(prefix)}-(\\d{3,6})$`);
  for (const id of ids) { const m = idRe.exec(id); if (m) max = Math.max(max, Number(m[1])); }
  const physRe = new RegExp(`^${escapeRe(prefix.replace(/-/g, "_"))}_(\\d{3,6})$`, "i");
  for (const n of physicalNames) { const m = physRe.exec(n); if (m) max = Math.max(max, Number(m[1])); }
  return max;
}

/**
 * 次の仮の ID: いまある同じ頭の仮の ID の、いちばん大きい番号の次 (`screen-001` → `screen-002`)。抜けた番号は使い回さない。
 * `existing` には同じ種類の設計の ID を渡す。テーブルは物理名の番号も数える (`physicalNames`。`table_001` と番号をそろえる)
 */
export function nextTemporaryId(kind: TemporaryIdKind, existing: Iterable<string>, physicalNames: Iterable<string> = []): string {
  const prefix = TEMPORARY_ID_PREFIX[kind];
  const ids = [...existing];
  const used = new Set(ids);
  let n = maxTemporaryNumber(prefix, ids, physicalNames) + 1;
  // 同じ番号の ID が (種類の違いなどで) すでにあれば、さらに次へ
  while (used.has(`${prefix}-${pad(n)}`)) n++;
  return `${prefix}-${pad(n)}`;
}

/** 作るときに、同じ ID の設計がサーバにすでにあった印 (backend の作るときだけの保存の失敗の文の頭。画面はこれを見て、次の仮の ID で作り直す) */
export const ENTITY_EXISTS_MARK = "[entity-exists]";

/** 仮の ID に対応する仮の物理名 (テーブル。`table-001` → `table_001`) */
export function temporaryPhysicalNameOf(id: string): string {
  return id.replace(/-/g, "_");
}

/** 点検の文 (直し方つき)。designLint と、設計書の入力に入らない種類 (シーケンス・DB ビュー・ページレイアウト) の点検 (backend) が使う */
export const TEMPORARY_ID_FIX = "ファイル名・URL・参照に使われます。編集画面の「ID 変更」で、意味のある英語の ID (例: equipment-loan) に変えてください";
export function temporaryIdMessage(id: string): string {
  return `仮の ID「${id}」が残っています。${TEMPORARY_ID_FIX}`;
}
