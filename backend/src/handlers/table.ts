/**
 * テーブル定義系 MCP tool handler (#1144 Phase-1)。
 *
 * 対象 (5 ツール):
 * - designer__list_tables
 * - designer__get_table
 * - designer__add_table
 * - designer__update_table
 * - designer__remove_table
 *
 * harmony.json の `entities.tables[]` (v3) と `tables/<id>.json` の双方を整合 update。
 * harmony.json の最上位へ `tables` / `updatedAt` を書かない (v3 スキーマは追加の項目を許さない。#1568)。
 */
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import { randomUUID } from "node:crypto";
import {
  readProject,
  writeProject,
  readTable,
  writeTable,
  deleteTable as deleteTableFile,
} from "../projectStorage.js";
import { readProjectWithUnregistered } from "../registryMerge.js";
import { assertEntityIdMcp, type ToolHandler } from "../mcpHelpers.js";
import { assertEntityIdFree, createdResult, requestedId } from "../mcpCreateId.js";
import { getHarmonyValidator } from "../workspaceInit.js";
import { withProjectLock } from "../storageCore.js";
import { validateEntitySchema } from "../projectStorageSchema.js";
import { locateEntityFile } from "../fileVersions.js";
import { readFileVersion } from "../writeExpectations.js";
import { assertSameId, guardReplace, inheritIdentity, isRefusal, textDone, stripReadMeta, withVersionField, writeIssues } from "../mcpReplaceGuard.js";

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** 物理名 (common.v3 PhysicalName): 英小文字で始まる snake_case、63 文字まで */
const PHYSICAL_NAME_RE = /^[a-z][a-z0-9_]*$/;

/** harmony.json を読む。無ければ、書く前に分かりやすく止める (空の harmony.json を作らない) */
async function readProjectForWrite(root: string): Promise<Record<string, unknown>> {
  const project = await readProject(root);
  if (!isRecord(project)) {
    throw new McpError(ErrorCode.InvalidRequest, "harmony.json が見つかりません。ワークスペースを開いてからやり直してください (designer__workspace_open)");
  }
  return project;
}

interface SchemaError { instancePath?: string; keyword?: string; message?: string; params?: Record<string, unknown> }

// params も照合に含める: 同じ場所・同じ種類でも、別の値の違反 (例: 別の enum の値) を「もとからある」と見逃さないため
const errorKey = (e: SchemaError): string => `${e.instancePath ?? ""}|${e.keyword ?? ""}|${e.message ?? ""}|${JSON.stringify(e.params ?? {})}`;

/**
 * 書く前の harmony.json (before) と、書こうとしている harmony.json (after) を harmony.v3 スキーマで検証する。
 * 書こうとしたことで新しく増えた違反があれば、何も書かずにエラーにする (画面がワークスペースを開けなくなるのを防ぐ。#1568)。
 * もとから違反していた所 (旧形式の項目など) は、ここでは止めない: それは designer__repair_registry で直す。
 */
export async function assertHarmonyStillValid(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  where = "entities.tables",
  hint = "maturity は draft / provisional / committed のいずれか、category は文字列にしてください",
): Promise<void> {
  const validate = await getHarmonyValidator();
  validate(before);
  const known = new Set(((Array.isArray(validate.errors) ? validate.errors : []) as SchemaError[]).map(errorKey));
  if (validate(after)) return;
  const added = ((Array.isArray(validate.errors) ? validate.errors : []) as SchemaError[]).filter((e) => !known.has(errorKey(e)));
  if (added.length === 0) return;
  const detail = added.slice(0, 5).map((e) => {
    const allowed = Array.isArray(e.params?.allowedValues) ? ` (使える値: ${(e.params!.allowedValues as unknown[]).join(" / ")})` : "";
    return `${e.instancePath || "(最上位)"}: ${e.message ?? e.keyword}${allowed}`;
  }).join("; ");
  throw new McpError(
    ErrorCode.InvalidParams,
    `harmony.json の ${where} に書く値が harmony.v3 スキーマに合いません。何も書きませんでした: ${detail}。${hint}`,
  );
}

/** 同じ物理名の (自分以外の) テーブルがすでにあれば断る。一覧に載っていないファイルも見る */
async function assertPhysicalNameFree(root: string, physicalName: string, selfId?: string): Promise<void> {
  const existing = tableEntries((await readProjectWithUnregistered(root)).project as Record<string, unknown>)
    .find((t) => t.physicalName === physicalName && t.id !== selfId);
  if (existing) {
    throw new McpError(ErrorCode.InvalidParams, `物理名 ${physicalName} のテーブルはすでにあります（ID: ${String(existing.id)}、${String(existing.name)}）。別の物理名にするか、designer__update_table で直してください`);
  }
}

/** entities.tables[] (v3 の TableEntry) を差し替えて、meta.updatedAt も更新する */
function setTableEntries(project: Record<string, unknown>, tables: Array<Record<string, unknown>>, now: string): void {
  const entities = isRecord(project.entities) ? project.entities : {};
  entities.tables = tables;
  project.entities = entities;
  if (isRecord(project.meta)) project.meta.updatedAt = now;
}

function tableEntries(project: Record<string, unknown>): Array<Record<string, unknown>> {
  const entities = isRecord(project.entities) ? project.entities : {};
  return Array.isArray(entities.tables) ? (entities.tables as Array<Record<string, unknown>>) : [];
}

/** テーブル本体から TableEntry (EntryBase: id / no / name / updatedAt + physicalName / category / columnCount) を作る */
function buildTableEntry(id: string, def: Record<string, unknown>, prev: Record<string, unknown> | undefined, no: number, updatedAt: string): Record<string, unknown> {
  const name = typeof def.name === "string" && def.name ? def.name : (typeof prev?.name === "string" ? prev.name : id);
  const entry: Record<string, unknown> = { id, no, name, updatedAt };
  const physicalName = typeof def.physicalName === "string" ? def.physicalName : undefined;
  if (physicalName && PHYSICAL_NAME_RE.test(physicalName) && physicalName.length <= 63) entry.physicalName = physicalName;
  // 型や enum はスキーマが決める。合わない値もここでは写し、書く前の検証 (assertHarmonyStillValid) が断る
  if (def.category !== undefined && def.category !== null && def.category !== "") entry.category = def.category;
  if (def.maturity !== undefined && def.maturity !== null && def.maturity !== "") entry.maturity = def.maturity;
  entry.columnCount = Array.isArray(def.columns) ? def.columns.length : 0;
  return entry;
}

export const handleTableTool: ToolHandler = async (name, args, root) => {
  const a = args ?? {};

  switch (name) {
    case "designer__list_tables": {
      // 一覧 (entities.tables) に載っていないファイルも、読み出しでは足して見せる
      const { project } = await readProjectWithUnregistered(root);
      const tables = isRecord(project) ? tableEntries(project) : [];
      if (tables.length === 0) {
        return { content: [{ type: "text", text: "テーブルはまだ定義されていません。" }] };
      }
      const lines = tables.map(
        (t) => `- ${t.id}  ${t.physicalName ?? "(物理名なし)"}（${t.name}）${t.category ? ` [${t.category}]` : ""} カラム:${t.columnCount ?? 0}`
      );
      return { content: [{ type: "text", text: `テーブル一覧 (${tables.length}件):\n${lines.join("\n")}` }] };
    }

    case "designer__get_table": {
      if (typeof a.tableId !== "string") {
        throw new McpError(ErrorCode.InvalidParams, "tableId は必須です");
      }
      // S-002: ID validation
      assertEntityIdMcp(a.tableId, "tableId");
      // 版は中身より先に読む (間にほかの書き込みが入っても、版が古い側になり、書くときに安全に断られる。#1797)
      const tableVersion = await readFileVersion((await locateEntityFile(root, "table", a.tableId)).absPath);
      const tableData = await readTable(a.tableId, root);
      if (!tableData) {
        throw new McpError(ErrorCode.InvalidParams, `テーブル ${a.tableId} が見つかりません`);
      }
      return { content: [{ type: "text", text: JSON.stringify(withVersionField(tableData, tableVersion), null, 2) }] };
    }

    case "designer__add_table": {
      if (a.logicalName !== undefined) {
        throw new McpError(
          ErrorCode.InvalidParams,
          "logicalName は使えません。v3 のテーブルは physicalName (物理名。英小文字の snake_case) と name (表示名。論理名はここ) を指定します。例: { physicalName: \"expenses\", name: \"経費\" }",
        );
      }
      if (typeof a.physicalName !== "string" || typeof a.name !== "string" || !a.name) {
        throw new McpError(ErrorCode.InvalidParams, "physicalName (物理名) と name (表示名) は必須です");
      }
      if (!PHYSICAL_NAME_RE.test(a.physicalName) || a.physicalName.length > 63) {
        throw new McpError(ErrorCode.InvalidParams, `physicalName は英小文字で始まる snake_case (英小文字・数字・_、63 文字まで) で指定してください: ${a.physicalName}`);
      }
      const physicalName: string = a.physicalName;
      // 任意の id (#1804)。形の誤りは、鍵を取る前に断る
      const wantedId = requestedId(a);
      return withProjectLock(root, async () => {
        const project = await readProjectForWrite(root);
        // 同じ物理名のテーブルがすでにあれば、断る (一覧に載っていないファイルも見る)
        await assertPhysicalNameFree(root, physicalName);
        // id を渡されたら、同じ ID のテーブルが無いことを鍵の中で確かめる (#1804)。渡されなければ仮の ID
        if (wantedId) await assertEntityIdFree(root, "table", wantedId);
        // #1294 I-2: id は kebab-case EntityId (RFC #1284)、uuid は別途 randomUUID で採番
        const id = wantedId ?? `table-${randomUUID().slice(0, 8)}`;
        const uuid = randomUUID();
        const now = new Date().toISOString();
        const tableDef: Record<string, unknown> = {
          id,
          uuid,
          physicalName: physicalName,
          name: a.name,
          ...(typeof a.description === "string" && a.description ? { description: a.description } : {}),
          ...(typeof a.category === "string" && a.category ? { category: a.category } : {}),
          columns: [],
          indexes: [],
          createdAt: now,
          updatedAt: now,
        };
        // harmony.json の entities.tables[] (v3) も更新。スキーマに合うと確かめてから、テーブルのファイルと harmony.json を書く
        const next = structuredClone(project);
        const tables = [...tableEntries(next)];
        const no = tables.reduce((m, e) => Math.max(m, typeof e.no === "number" ? e.no : 0), 0) + 1;
        tables.push(buildTableEntry(id, tableDef, undefined, no, now));
        setTableEntries(next, tables, now);
        await assertHarmonyStillValid(project, next);
        await writeTable(id, tableDef, root);
        await writeProject(next, root);
        const version = await readFileVersion((await locateEntityFile(root, "table", id)).absPath);
        return createdResult(`テーブル「${a.name}」(${physicalName}) を追加しました（ID: ${id}）`, "table", id, !wantedId, { version, readWith: "designer__get_table" });
      });
    }

    case "designer__update_table": {
      if (typeof a.tableId !== "string" || !isRecord(a.definition)) {
        throw new McpError(ErrorCode.InvalidParams, "tableId, definition は必須です");
      }
      // S-002: ID validation
      assertEntityIdMcp(a.tableId, "tableId");
      const tableId: string = a.tableId;
      const def = stripReadMeta(a.definition as Record<string, unknown>);
      assertSameId("tableId", tableId, "definition.id", def.id);
      const file = (await locateEntityFile(root, "table", tableId)).absPath;
      // 鍵の順: harmony.json の鍵 → (書き込みの中で) テーブルのファイルの鍵。版は書く直前にも確かめる (#1797)
      return withProjectLock(root, async () => {
        const project = await readProjectForWrite(root);
        // physicalName を別のテーブルと同じ値に変えるのは、add_table と同じく断る (自分自身と同じ値は可)
        if (typeof def.physicalName === "string" && def.physicalName) {
          await assertPhysicalNameFree(root, def.physicalName, tableId);
        }
        const out = await guardReplace("designer__update_table", root, {
          file, label: `テーブル ${tableId}`, session: { resourceType: "table", resourceId: tableId }, readArgs: { tableId },
        }, a, async (existing) => {
          // 作成日時と uuid は、渡されなくても元のものを引き継ぐ (#1797)
          inheritIdentity(existing, def);
          const now = new Date().toISOString();
          if (typeof def.createdAt !== "string") def.createdAt = now;
          def.updatedAt = now;
          // harmony.json の entities.tables[] (v3) を更新 (並び順 no は維持)。スキーマに合うと確かめてから書く
          const next = structuredClone(project);
          const tables = [...tableEntries(next)];
          const idx = tables.findIndex((t) => t.id === tableId);
          if (idx >= 0) {
            tables[idx] = buildTableEntry(tableId, def, tables[idx], typeof tables[idx].no === "number" ? tables[idx].no as number : idx + 1, now);
          } else {
            const no = tables.reduce((m, e) => Math.max(m, typeof e.no === "number" ? e.no : 0), 0) + 1;
            tables.push(buildTableEntry(tableId, def, undefined, no, now));
          }
          setTableEntries(next, tables, now);
          await assertHarmonyStillValid(project, next);
          await writeTable(tableId, def, root);
          await writeProject(next, root);
          return writeIssues(existing, def, (d) => validateEntitySchema("table", d));
        });
        if (isRefusal(out)) return out;
        return textDone(`テーブル ${tableId} を${out.replaced ? "更新" : "作成"}しました。`, out.fields, out.result);
      });
    }

    case "designer__remove_table": {
      if (typeof a.tableId !== "string") {
        throw new McpError(ErrorCode.InvalidParams, "tableId は必須です");
      }
      // S-002: ID validation
      assertEntityIdMcp(a.tableId, "tableId");
      const tableId: string = a.tableId;
      return withProjectLock(root, async () => {
        const project = await readProjectForWrite(root);
        await deleteTableFile(tableId, root);
        const tables = tableEntries(project).filter((t) => t.id !== tableId);
        setTableEntries(project, tables, new Date().toISOString());
        await writeProject(project, root);
        return { content: [{ type: "text", text: `テーブル ${tableId} を削除しました。` }] };
      });
    }

    default:
      return null;
  }
};
