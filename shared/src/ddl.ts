/**
 * DDL (CREATE TABLE) の生成 (#1144 Phase-1 / #1561)。画面 (frontend) と MCP (backend) で共有する 1 つの実装。
 *
 * 画面の DDL プレビュー / ダウンロードと、`designer__generate_ddl` / `designer__export_spec` が、これを使う。
 * v3 の table (schemas/v3/table.v3.schema.json) は、物理名が `physicalName`、
 * `name` は表示名 (コメント用)。DDL のテーブル名・カラム名・索引・制約は物理名で出す。
 * 外部キーは constraints の foreignKey (columnIds / referencedTableId / referencedColumnIds) から出し、
 * 参照先は `allTables` から物理名に引く。
 *
 * 受け取る型は、DDL に要る項目だけの形 (Ddl*)。frontend の v3 の Table 型はそのまま渡せる。
 * 純粋関数のみで構成、副作用なし。
 *
 * 試験: この実装の直接の試験は、`frontend/src/utils/ddlGenerator.test.ts` が、再 export 経由で受け持っている
 * (backend の `handlers/table.test.ts` の generate_ddl も経由で守る)。ここを変えたら、その試験を見る。
 */

/** SQL ダイアレクト */
export type SqlDialect = "mysql" | "postgresql" | "oracle" | "sqlserver" | "sqlite" | "standard";

export const SQL_DIALECTS: readonly SqlDialect[] = ["mysql", "postgresql", "oracle", "sqlserver", "sqlite", "standard"];

// v3 の table の、DDL に必要な部分だけの形 (検証は schema 側。ここは読み取りのみ)
type FkAction = "cascade" | "setNull" | "setDefault" | "restrict" | "noAction";
export interface DdlColumn {
  id: string; physicalName: string; name?: string; dataType: string;
  length?: number; scale?: number; notNull?: boolean; primaryKey?: boolean; unique?: boolean;
  autoIncrement?: boolean; defaultValue?: string; comment?: string;
}
export interface DdlIndex {
  id: string; physicalName: string; columns: Array<{ columnId: string; order?: string }>;
  unique?: boolean; method?: string; where?: string;
}
export type DdlConstraint =
  | { kind: "primaryKey"; id: string; physicalName?: string; columnIds: string[] }
  | { kind: "unique"; id: string; physicalName?: string; columnIds: string[] }
  | { kind: "check"; id: string; physicalName?: string; expression: string }
  | {
      kind: "foreignKey"; id: string; physicalName?: string; columnIds: string[];
      referencedTableId: string; referencedColumnIds: string[];
      onDelete?: FkAction; onUpdate?: FkAction; noConstraint?: boolean;
    }
  | {
      kind: "exclusion"; id: string; physicalName?: string; method?: string;
      elements: Array<{ columnId?: string; expression?: string; operator: string }>; where?: string;
    };

/** 排他制約 (#1846) を表せる DB (PostgreSQL だけ) */
export const exclusionSupported = (dialect: SqlDialect | string): boolean => dialect === "postgresql";
/**
 * 排他制約で使える演算子 (点検・画面の選択肢・取り込み)。= 同じ値・<> != 違う値・&& 範囲が重なる・-|- 範囲が隣り合う・~= 同じ形。
 * PostgreSQL の EXCLUDE は、交換できる演算子 (a op b と b op a が同じ) だけを受け付ける。<< >> &< &> @> <@ は交換できないので入れない
 */
export const EXCLUSION_OPERATORS: readonly string[] = ["=", "<>", "!=", "&&", "-|-", "~="];
/** 排他制約の索引の種類 */
export const EXCLUSION_METHODS: readonly string[] = ["gist", "spgist"];

/** 範囲を作る式か (daterange(…)・tstzrange(…) など。範囲の型は gist がそのまま扱える) */
const RANGE_EXPR = /^\s*\(?\s*(?:daterange|tsrange|tstzrange|int4range|int8range|numrange)\s*\(/i;
/** 排他制約が、拡張 btree_gist を要るか (gist で、範囲でない列・式に = / <> / != を使うとき。範囲を作る式は除く) */
export function exclusionNeedsBtreeGist(c: { method?: string; elements?: Array<{ columnId?: string; expression?: string; operator: string }> }): boolean {
  return (c.method ?? "gist") === "gist" && (c.elements ?? []).some((e) => (e.operator === "=" || e.operator === "<>" || e.operator === "!=") && (!!e.columnId || !RANGE_EXPR.test(String(e.expression ?? ""))));
}
/** btree_gist の案内のコメント (DDL の前に出す) */
export const btreeGistHint = (name: string): string => `-- 排他制約 ${name} は、範囲でない値を gist で比べるので、拡張 btree_gist が要ります (データベースに 1 回だけ。権限のある人が流す):\n-- CREATE EXTENSION IF NOT EXISTS btree_gist;`;
export interface DdlDefault { columnId: string; kind: "literal" | "function" | "sequence" | "convention"; value: string }
export interface DdlTrigger {
  id: string; physicalName: string; timing: string; events: string[]; whenCondition?: string; body: string;
}
export interface DdlTable {
  id?: string; physicalName: string; name?: string; comment?: string;
  columns: DdlColumn[]; indexes?: DdlIndex[]; constraints?: DdlConstraint[];
  defaults?: DdlDefault[]; triggers?: DdlTrigger[];
}
type Table = DdlTable;
type Index = DdlIndex;
type Constraint = DdlConstraint;
type ForeignKeyConstraint = Extract<DdlConstraint, { kind: "foreignKey" }>;
type ExclusionConstraint = Extract<DdlConstraint, { kind: "exclusion" }>;

/** 排他制約を出さない DB のときの、出していない理由の行 */
const exclusionSkippedComment = (table: Table, c: ExclusionConstraint, dialect: SqlDialect): string =>
  `-- 排他制約 ${c.physicalName ?? c.id} (${table.physicalName}) は、この DB (${dialect}) では表せないので出していません (PostgreSQL だけが表せます。アプリの処理で守ってください)`;
type DefaultDefinition = DdlDefault;
type TriggerDefinition = DdlTrigger;

// ── S-004: SQL Injection 対策ヘルパー ──────────────────────────────────────

/**
 * SQL 識別子 (テーブル名・カラム名・インデックス名等) をダイアレクト対応でクォートする。
 * MySQL は `backtick`、SQL Server は [角括弧]、その他はダブルクォートを使用。
 * 識別子内のクォート文字は適切にエスケープされる。
 */
export function quoteIdentifier(name: string, dialect: SqlDialect): string {
  if (dialect === "mysql") {
    return "`" + name.replace(/`/g, "``") + "`";
  }
  if (dialect === "sqlserver") {
    return "[" + name.replace(/]/g, "]]") + "]";
  }
  return '"' + name.replace(/"/g, '""') + '"';
}

/**
 * SQL 文字列リテラル内のシングルクォートをエスケープする。
 * NUL 文字 (\0) とバックスラッシュも除去・エスケープする。
 * 戻り値はクォートを含まない (呼び出し側が ' で囲む)。
 */
export function escapeSqlString(s: string): string {
  return s
    .replace(/\0/g, "")            // NUL 除去
    .replace(/\\/g, "\\\\")        // バックスラッシュエスケープ
    .replace(/'/g, "''");          // シングルクォートエスケープ
}

/**
 * DEFAULT 値の文字列を安全な SQL 式にサニタイズする。
 * - NULL → NULL
 * - 数値リテラル → そのまま
 * - 既にシングルクォートで囲まれた文字列 → 内側をエスケープして再クォート
 * - 関数呼び出し (英字・アンダースコア・丸括弧・数字のみ) → そのまま
 * - それ以外 → シングルクォートで囲んでエスケープ
 */
export function sanitizeDefaultValue(val: string): string {
  const trimmed = val.trim();
  if (/^null$/i.test(trimmed)) return "NULL";
  if (/^[+-]?\d+(\.\d+)?$/.test(trimmed)) return trimmed;
  if (/^'.*'$/s.test(trimmed)) {
    const inner = trimmed.slice(1, -1);
    return "'" + escapeSqlString(inner) + "'";
  }
  // 関数呼び出しパターン (CURRENT_TIMESTAMP, NOW(), GETDATE() 等)
  if (/^[A-Za-z_][A-Za-z0-9_]*(\(\)|\([0-9 ,]*\))?$/.test(trimmed)) return trimmed;
  // 不明な値はシングルクォートでエスケープして囲む
  return "'" + escapeSqlString(trimmed) + "'";
}

// ─────────────────────────────────────────────────────────────────────────────

/** FkAction (lowerCamelCase) → DDL 出力 (UPPER スペース含み) への変換 */
const FK_ACTION_DDL: Record<FkAction, string> = {
  cascade: "CASCADE",
  setNull: "SET NULL",
  setDefault: "SET DEFAULT",
  restrict: "RESTRICT",
  noAction: "NO ACTION",
};

/** Column.id (LocalId) を physicalName に解決。見つからなければ id 文字列をそのまま返す。 */
export function resolveColumnPhysical(table: Table, columnId: string): string {
  return table.columns.find((c) => c.id === columnId)?.physicalName ?? columnId;
}

/** TableId (kebab-case EntityId) を allTables から検索し、Table を返す。 */
function findTable(allTables: Table[], tableId: string): Table | undefined {
  return allTables.find((t) => t.id === tableId);
}

/**
 * テーブル 1 件の DDL を生成。
 * @param table 対象テーブル
 * @param dialect SQL ダイアレクト
 * @param allTables FK 参照解決用の全テーブル一覧 (referencedTableId EntityId から物理名を逆引きするのに使う)
 * @param opts.foreignKeys "omit" で外部キーの ALTER TABLE を出さない (全テーブルをまとめて出すとき、`foreignKeysDdl` で最後に出す)
 */
export function generateDdl(table: Table, dialect: SqlDialect, allTables: Table[] = [], opts: { foreignKeys?: "inline" | "omit" } = {}): string {
  const physical = quoteIdentifier(table.physicalName, dialect);
  const colDefs: string[] = [];
  const pks: string[] = [];

  for (const col of table.columns) {
    const typeStr = col.autoIncrement
      ? autoIncrementType(col.dataType, dialect)
      : mapDataType(col.dataType, col.length, col.scale, dialect);

    let line = `  ${quoteIdentifier(col.physicalName, dialect)} ${typeStr}`;
    if (col.notNull) line += " NOT NULL";
    if (col.unique && !col.primaryKey) line += " UNIQUE";
    if (col.defaultValue && !col.autoIncrement) {
      line += ` DEFAULT ${sanitizeDefaultValue(col.defaultValue)}`;
    }
    if (col.comment && dialect === "mysql") {
      line += ` COMMENT '${escapeSqlString(col.comment)}'`;
    }
    colDefs.push(line);
    if (col.primaryKey) pks.push(quoteIdentifier(col.physicalName, dialect));
  }

  if (pks.length > 0) {
    colDefs.push(`  PRIMARY KEY (${pks.join(", ")})`);
  }
  // SQLite は ALTER TABLE … ADD CONSTRAINT が使えないので、制約を CREATE TABLE の中に書く (外部キーも。SQLite は、参照先の表があとで作られてもよい)
  const inline = constraintsInline(dialect);
  if (inline) {
    for (const c of table.constraints ?? []) {
      if (c.kind === "foreignKey" && c.noConstraint) continue;
      if (c.kind === "exclusion") continue; // SQLite は排他制約を表せない (下でコメントにする)
      if (c.kind === "primaryKey" && pks.length > 0) continue; // 列の primaryKey から出した主キーと二重にしない
      colDefs.push(`  ${constraintClause(table, c, dialect, allTables).replace(/\n\s*/g, " ")}`);
    }
  }

  let ddl = `CREATE TABLE ${physical} (\n${colDefs.join(",\n")}\n)`;
  if (dialect === "mysql") ddl += " ENGINE=InnoDB DEFAULT CHARSET=utf8mb4";
  ddl += ";";
  if (inline) for (const c of table.constraints ?? []) if (c.kind === "exclusion") ddl += `\n${exclusionSkippedComment(table, c, dialect)}`;

  // Indexes
  for (const idx of table.indexes ?? []) {
    ddl += `\n\n${indexToDdl(table, idx, dialect)}`;
  }

  // Constraints (UNIQUE / CHECK / FOREIGN KEY を ALTER TABLE で追加)
  for (const c of inline ? [] : table.constraints ?? []) {
    if (c.kind === "foreignKey" && c.noConstraint) continue; // 論理 FK は DDL に出さない
    if (c.kind === "foreignKey" && opts.foreignKeys === "omit") continue;
    if (c.kind === "exclusion") {
      // 排他制約 (#1846): PostgreSQL だけ。ほかの DB は理由のコメント。範囲でない列に = を使うときは、拡張 btree_gist の宣言を案内する
      if (!exclusionSupported(dialect)) { ddl += `\n\n${exclusionSkippedComment(table, c, dialect)}`; continue; }
      if (exclusionNeedsBtreeGist(c)) ddl += `\n\n${btreeGistHint(c.physicalName ?? c.id)}`;
    }
    ddl += `\n\n${constraintToDdl(table, c, dialect, allTables)}`;
  }

  // DEFAULT 値定義 (ALTER TABLE SET DEFAULT)
  for (const def of table.defaults ?? []) {
    ddl += `\n\n${defaultToDdl(table, def, dialect)}`;
  }

  // トリガー
  for (const trg of table.triggers ?? []) {
    ddl += `\n\n${triggerToDdl(table, trg, dialect)}`;
  }

  // PostgreSQL / Oracle: テーブル / カラムコメント
  if (dialect === "postgresql" || dialect === "oracle") {
    const tableComment = table.comment || table.name; // table.name は v3 では DisplayName (表示名)
    if (tableComment) {
      ddl += `\n\nCOMMENT ON TABLE ${physical} IS '${escapeSqlString(tableComment)}';`;
    }
    for (const col of table.columns) {
      const cmt = col.comment || col.name; // col.name は v3 では DisplayName (表示名)
      if (cmt) {
        ddl += `\nCOMMENT ON COLUMN ${physical}.${quoteIdentifier(col.physicalName, dialect)} IS '${escapeSqlString(cmt)}';`;
      }
    }
  }

  // SQL Server: テーブル / 列の説明 (拡張プロパティ)
  if (dialect === "sqlserver") {
    const prop = (level2: string | null, name: string, text: string) =>
      `EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'${escapeSqlString(text)}', @level0type = N'SCHEMA', @level0name = N'dbo', @level1type = N'TABLE', @level1name = N'${escapeSqlString(table.physicalName)}'${level2 ? `, @level2type = N'COLUMN', @level2name = N'${escapeSqlString(name)}'` : ""};`;
    const tableComment = table.comment || table.name;
    if (tableComment) ddl += `\n\n${prop(null, "", tableComment)}`;
    for (const col of table.columns) {
      const cmt = col.comment || col.name;
      if (cmt) ddl += `\n${prop("COLUMN", col.physicalName, cmt)}`;
    }
  }

  return ddl;
}

/** 制約を CREATE TABLE の中に書く DB か (SQLite は ALTER TABLE … ADD CONSTRAINT が無い) */
const constraintsInline = (dialect: SqlDialect): boolean => dialect === "sqlite";

/**
 * テーブル 1 件の外部キーの ALTER TABLE (論理 FK は除く)。SQLite は CREATE TABLE の中に書くので、空。
 * @param skipRef 参照先のテーブルがこれに当たる外部キーは、ALTER を出さず、理由のコメントにする (参照先の DDL を出せなかったとき)
 */
export function foreignKeysDdl(table: Table, dialect: SqlDialect, allTables: Table[] = [], skipRef?: (tableId: string) => boolean): string[] {
  if (constraintsInline(dialect)) return [];
  return (table.constraints ?? []).filter((c): c is ForeignKeyConstraint => c.kind === "foreignKey" && !c.noConstraint).map((c) => (
    skipRef?.(c.referencedTableId)
      ? `-- 外部キー ${c.physicalName ?? c.id} (${table.physicalName}): 参照先のテーブルの DDL を出せなかったので、出していません`
      : constraintToDdl(table, c, dialect, allTables)
  ));
}

/**
 * 複数のテーブルの DDL をまとめて出す。外部キーは、全部の CREATE TABLE のあとにまとめる
 * (テーブルの並びのまま出すと、参照先の表より前に外部キーが出て、流したときに `relation does not exist` で止まる。#1598)。
 * @param tables 出すテーブル
 * @param allTables 外部キーの参照先を引くための全テーブル (省略時は tables)
 * @param render テーブル 1 件の出し方を差し替える (書きかけのテーブルをコメントにする、など)。null を返したテーブルは、外部キーも出さない
 */
export function generateAllDdl(tables: Table[], dialect: SqlDialect, allTables: Table[] = tables, render?: (t: Table) => string | null): string {
  const parts: string[] = [];
  const pending: Table[] = [];
  const skipped = new Set<string>(); // DDL を出せなかった (render が差し替えた) テーブル
  for (const t of tables) {
    const custom = render?.(t);
    if (typeof custom === "string") { parts.push(custom); if (t.id) skipped.add(t.id); continue; }
    parts.push(generateDdl(t, dialect, allTables, { foreignKeys: "omit" }));
    pending.push(t);
  }
  // 書きかけ (物理名なし) のテーブルを指す外部キーは、流すと止まるので、コメントにする
  const fks = pending.flatMap((t) => foreignKeysDdl(t, dialect, allTables, (id) => skipped.has(id)));
  if (fks.length) parts.push(`-- 外部キー (全部のテーブルを作ったあとに付ける)\n${fks.join("\n\n")}`);
  return parts.join("\n\n");
}

// ── 内部ヘルパー ────────────────────────────────────────────────────────────

export function mapDataType(dt: string, length?: number, scale?: number, dialect?: SqlDialect): string {
  const d = dialect ?? "standard";
  switch (dt) {
    case "VARCHAR": return d === "sqlserver" ? `NVARCHAR(${length ?? 255})` : `VARCHAR(${length ?? 255})`;
    case "CHAR": return d === "sqlserver" ? `NCHAR(${length ?? 1})` : `CHAR(${length ?? 1})`;
    case "TEXT": return d === "oracle" ? "CLOB" : d === "sqlserver" ? "NVARCHAR(MAX)" : "TEXT";
    case "INTEGER": return d === "oracle" ? "NUMBER(10)" : "INTEGER";
    case "BIGINT": return d === "oracle" ? "NUMBER(19)" : "BIGINT";
    case "SMALLINT": return d === "oracle" ? "NUMBER(5)" : "SMALLINT";
    case "DECIMAL": return `DECIMAL(${length ?? 10}, ${scale ?? 2})`;
    case "FLOAT": return d === "oracle" ? "BINARY_FLOAT" : "FLOAT";
    case "BOOLEAN":
      if (d === "sqlserver") return "BIT";
      if (d === "oracle") return "NUMBER(1)";
      if (d === "mysql") return "TINYINT(1)";
      return "BOOLEAN";
    case "DATE": return "DATE";
    case "TIME": return d === "oracle" ? "DATE" : "TIME";
    case "TIMESTAMP":
      if (d === "mysql") return "DATETIME";
      if (d === "sqlserver") return "DATETIME2";
      return "TIMESTAMP";
    case "BLOB": return d === "sqlserver" ? "VARBINARY(MAX)" : "BLOB";
    case "JSON":
      if (d === "sqlserver") return "NVARCHAR(MAX)";
      if (d === "oracle") return "CLOB";
      if (d === "postgresql") return "JSONB";
      if (d === "mysql") return "JSON";
      return "TEXT";
    default:
      // 拡張参照 (例: "oracle:VARCHAR2") は namespace prefix を剥がして UPPER 部分を出力
      if (typeof dt === "string" && dt.includes(":")) {
        return dt.split(":")[1] ?? dt;
      }
      return dt;
  }
}

export function indexToDdl(table: Table, idx: Index, dialect: SqlDialect): string {
  const physical = quoteIdentifier(table.physicalName, dialect);
  const colList = idx.columns.map((ic) => {
    const phys = resolveColumnPhysical(table, ic.columnId);
    const ord = ic.order === "desc" ? " DESC" : "";
    return `${quoteIdentifier(phys, dialect)}${ord}`;
  }).join(", ");
  const uniq = idx.unique ? "UNIQUE " : "";
  const method = idx.method && idx.method !== "btree" && dialect === "postgresql"
    ? ` USING ${idx.method.toUpperCase()}`
    : "";
  let stmt = `CREATE ${uniq}INDEX ${quoteIdentifier(idx.physicalName, dialect)} ON ${physical}${method} (${colList})`;
  if (idx.where) stmt += `\n  WHERE ${idx.where}`;
  return stmt + ";";
}

/** 制約の本体 (`CONSTRAINT 名前 …`。末尾の ; なし)。ALTER TABLE … ADD のあとにも、CREATE TABLE の中にも書ける形 */
export function constraintClause(
  table: Table,
  c: Constraint,
  dialect: SqlDialect,
  allTables: Table[],
): string {
  const constraintName = quoteIdentifier(c.physicalName ?? c.id, dialect);
  switch (c.kind) {
    case "primaryKey": {
      // #1185 提案 C: PRIMARY KEY 制約 DDL (composite PK 対応)
      const cols = c.columnIds.map((id) => quoteIdentifier(resolveColumnPhysical(table, id), dialect));
      return `CONSTRAINT ${constraintName} PRIMARY KEY (${cols.join(", ")})`;
    }
    case "unique": {
      const cols = c.columnIds.map((id) => quoteIdentifier(resolveColumnPhysical(table, id), dialect));
      return `CONSTRAINT ${constraintName} UNIQUE (${cols.join(", ")})`;
    }
    case "check":
      return `CONSTRAINT ${constraintName} CHECK (${c.expression})`;
    case "foreignKey":
      return foreignKeyClause(table, c, allTables, constraintName, dialect);
    case "exclusion": {
      // EXCLUDE USING gist (列 WITH =, 式 WITH &&) [WHERE (条件)]。列は物理名を引用符で、式はそのまま (CHECK の式と同じ)
      const method = EXCLUSION_METHODS.includes(c.method ?? "gist") ? (c.method ?? "gist") : "gist";
      const els = (Array.isArray(c.elements) ? c.elements : []).map((e) => `${typeof e.columnId === "string" && e.columnId ? quoteIdentifier(resolveColumnPhysical(table, e.columnId), dialect) : `(${String(e.expression ?? "")})`} WITH ${String(e.operator ?? "")}`);
      const where = typeof c.where === "string" && c.where.trim() ? ` WHERE (${c.where.trim()})` : "";
      return `CONSTRAINT ${constraintName} EXCLUDE USING ${method} (${els.join(", ")})${where}`;
    }
  }
}

export function constraintToDdl(
  table: Table,
  c: Constraint,
  dialect: SqlDialect,
  allTables: Table[],
): string {
  // 排他制約を表せない DB では、出さずに理由のコメント (#1846)
  if (c.kind === "exclusion" && !exclusionSupported(dialect)) return exclusionSkippedComment(table, c, dialect);
  return `ALTER TABLE ${quoteIdentifier(table.physicalName, dialect)} ADD ${constraintClause(table, c, dialect, allTables)};`;
}

function foreignKeyClause(
  table: Table,
  fk: ForeignKeyConstraint,
  allTables: Table[],
  constraintName: string,
  dialect: SqlDialect,
): string {
  const ownCols = fk.columnIds.map((id) => quoteIdentifier(resolveColumnPhysical(table, id), dialect));
  const refTable = findTable(allTables, fk.referencedTableId);
  const refTableName = refTable
    ? quoteIdentifier(refTable.physicalName, dialect)
    : `<unknown:${String(fk.referencedTableId).slice(0, 8)}>`;
  const refCols = fk.referencedColumnIds.map((id) =>
    quoteIdentifier(refTable ? resolveColumnPhysical(refTable, id) : id, dialect),
  );
  let s = `CONSTRAINT ${constraintName}\n  FOREIGN KEY (${ownCols.join(", ")}) REFERENCES ${refTableName}(${refCols.join(", ")})`;
  if (fk.onDelete) s += `\n  ON DELETE ${FK_ACTION_DDL[fk.onDelete]}`;
  if (fk.onUpdate) s += `\n  ON UPDATE ${FK_ACTION_DDL[fk.onUpdate]}`;
  return s;
}

function defaultToDdl(table: Table, def: DefaultDefinition, dialect: SqlDialect): string {
  const physical = quoteIdentifier(table.physicalName, dialect);
  const colName = quoteIdentifier(resolveColumnPhysical(table, def.columnId), dialect);
  let expr: string;
  switch (def.kind) {
    case "literal":
    case "function":
      expr = sanitizeDefaultValue(def.value);
      break;
    case "sequence":
      expr = dialect === "postgresql"
        ? `nextval('${escapeSqlString(def.value)}')`
        : sanitizeDefaultValue(def.value);
      break;
    case "convention":
      expr = `NULL /* ${def.value.replace(/\*\//g, "* /")} */`;
      break;
  }
  if (dialect === "oracle") {
    return `ALTER TABLE ${physical} MODIFY (${colName} DEFAULT ${expr});`;
  }
  if (dialect === "sqlserver") {
    // SQL Server の既定値は、名前つきの制約として足す
    const name = quoteIdentifier(`DF_${table.physicalName}_${resolveColumnPhysical(table, def.columnId)}`, dialect);
    return `ALTER TABLE ${physical} ADD CONSTRAINT ${name} DEFAULT ${expr} FOR ${colName};`;
  }
  return `ALTER TABLE ${physical} ALTER COLUMN ${colName} SET DEFAULT ${expr};`;
}

function triggerToDdl(table: Table, trg: TriggerDefinition, dialect: SqlDialect): string {
  const physical = quoteIdentifier(table.physicalName, dialect);
  const events = trg.events.join(" OR ");
  const when = trg.whenCondition ? `\n  WHEN (${trg.whenCondition})` : "";
  // INSTEAD_OF はビュー用、テーブルでは通常使わないが schema 上は有効
  const timing = trg.timing === "INSTEAD_OF" ? "INSTEAD OF" : trg.timing;
  const triggerName = quoteIdentifier(trg.physicalName, dialect);
  if (dialect === "postgresql") {
    const fnName = quoteIdentifier(`${trg.physicalName}_fn`, dialect);
    const returnStmt = trg.events.length === 1 && trg.events[0] === "DELETE"
      ? "RETURN OLD;"
      : "RETURN NEW;";
    return [
      `CREATE OR REPLACE FUNCTION ${fnName}() RETURNS TRIGGER AS $$`,
      `BEGIN`,
      `  ${trg.body.split("\n").join("\n  ")}`,
      `  ${returnStmt}`,
      `END;`,
      `$$ LANGUAGE plpgsql;`,
      ``,
      `CREATE TRIGGER ${triggerName}`,
      `${timing} ${events} ON ${physical}${when}`,
      `FOR EACH ROW EXECUTE FUNCTION ${fnName}();`,
    ].join("\n");
  }
  if (dialect === "sqlserver") {
    // SQL Server のトリガーは、文単位 (AFTER / INSTEAD OF のみ。BEFORE は無い。WHEN 句も無い)
    const note = timing === "BEFORE" ? "-- SQL Server に BEFORE トリガーは無いため、INSTEAD OF にしています。意味が変わるので確認してください\n" : "";
    const tm = timing === "BEFORE" ? "INSTEAD OF" : timing;
    return [
      `${note}CREATE TRIGGER ${triggerName}`,
      `ON ${physical}`,
      `${tm} ${trg.events.join(", ")}`,
      `AS`,
      `BEGIN`,
      `  ${trg.body.split("\n").join("\n  ")}`,
      `END;`,
    ].join("\n");
  }
  return [
    `CREATE TRIGGER ${triggerName}`,
    `${timing} ${events} ON ${physical}${when}`,
    `FOR EACH ROW`,
    `BEGIN`,
    `  ${trg.body.split("\n").join("\n  ")}`,
    `END;`,
  ].join("\n");
}

export function autoIncrementType(dt: string, dialect: SqlDialect): string {
  switch (dialect) {
    case "mysql": return `${mapDataType(dt, undefined, undefined, dialect)} AUTO_INCREMENT`;
    case "postgresql": return dt === "BIGINT" ? "BIGSERIAL" : "SERIAL";
    case "oracle": return `${mapDataType(dt, undefined, undefined, dialect)} GENERATED ALWAYS AS IDENTITY`;
    case "sqlserver": return `${mapDataType(dt, undefined, undefined, dialect)} IDENTITY(1,1)`;
    case "sqlite": return "INTEGER";
    default: return mapDataType(dt, undefined, undefined, dialect);
  }
}
