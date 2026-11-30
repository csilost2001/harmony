/**
 * DDL 生成の handler 用の補助 (#1561)。DDL を作る本体は `@harmony/shared` (shared/src/ddl.ts) にあり、
 * 画面 (frontend/src/utils/ddlGenerator.ts) と同じものを使う。
 *
 * `designer__generate_ddl` / `designer__export_spec` から利用される。
 */
import { generateDdl, generateAllDdl, SQL_DIALECTS, type DdlTable, type SqlDialect } from "@harmony/shared";


/**
 * 物理名が足りない (設計の途中) テーブルの、足りない場所の一覧。空なら DDL を出せる。
 * 例: ["テーブルの physicalName", "カラム「金額」の physicalName"]
 */
export function missingPhysicalNames(table: Record<string, unknown>): string[] {
  const out: string[] = [];
  const blank = (v: unknown) => typeof v !== "string" || v.trim() === "";
  if (blank(table.physicalName)) out.push("テーブルの physicalName");
  const cols = Array.isArray(table.columns) ? table.columns as Array<Record<string, unknown>> : [];
  for (const c of cols) {
    if (blank(c.physicalName)) out.push(`カラム「${typeof c.name === "string" ? c.name : String(c.id ?? "?")}」の physicalName`);
  }
  return out;
}

/**
 * handler 用: 物理名が足りないテーブルはエラーにせず、足りない場所を書いたコメントだけを出す
 * (全テーブルの DDL を頼んだとき、1 件の書きかけで全体が止まらないように)。
 */
const missingComment = (table: Record<string, unknown>): string | null => {
  const missing = missingPhysicalNames(table);
  if (missing.length === 0) return null;
  const label = typeof table.physicalName === "string" && table.physicalName ? table.physicalName : String(table.name ?? table.id ?? "?");
  return `-- テーブル ${label}: 物理名 (physicalName) が未設定のため DDL を出せません (${missing.join("、")})`;
};

/** 使える DB の種類の名前にそろえる (知らない名前は standard) */
export const toDialect = (dialect: string): SqlDialect => ((SQL_DIALECTS as readonly string[]).includes(dialect) ? dialect as SqlDialect : "standard");

/**
 * 技術スタックの DB の種類 (harmony.json の techStack.database.type) から、DDL の種類を決める。決められなければ null。
 * mariadb は mysql の書き方で出す。DDL が対応していない種類 (mongodb など) は null
 */
export function dialectFromTechStack(project: unknown): SqlDialect | null {
  const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null);
  const type = rec(rec(rec(project)?.techStack)?.database)?.type;
  if (typeof type !== "string") return null;
  const t = type.trim().toLowerCase();
  const alias: Record<string, SqlDialect> = { postgres: "postgresql", mariadb: "mysql", mssql: "sqlserver" };
  const d = Object.hasOwn(alias, t) ? alias[t] : t;
  return (SQL_DIALECTS as readonly string[]).includes(d) && d !== "standard" ? d as SqlDialect : null;
}

/**
 * handler 用: 物理名が足りないテーブルはエラーにせず、足りない場所を書いたコメントだけを出す
 * (全テーブルの DDL を頼んだとき、1 件の書きかけで全体が止まらないように)。
 */
export function generateDdlForSpec(table: Record<string, unknown>, dialect: string, allTables: Array<Record<string, unknown>> = []): string {
  return missingComment(table) ?? generateDdl(table as unknown as DdlTable, toDialect(dialect), allTables as unknown as DdlTable[]);
}

/** handler 用: 複数のテーブルの DDL。外部キーは、全部の CREATE TABLE のあとにまとめる (#1598)。書きかけのテーブルはコメントにする */
export function generateAllDdlForSpec(tables: Array<Record<string, unknown>>, dialect: string, allTables: Array<Record<string, unknown>> = tables): string {
  return generateAllDdl(tables as unknown as DdlTable[], toDialect(dialect), allTables as unknown as DdlTable[], (t) => missingComment(t as unknown as Record<string, unknown>));
}
