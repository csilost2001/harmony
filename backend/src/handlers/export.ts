/**
 * エクスポート / ER 図 / DDL 生成系 MCP tool handler (#1144 Phase-1)。
 *
 * 対象 (4 ツール):
 * - designer__generate_ddl
 * - designer__export_spec
 * - designer__get_er_diagram (full ER)
 * - designer__generate_er_mermaid (mermaid のみ)
 *
 * harmony.json + tables/*.json + er-layout.json を読んで派生物を返す。
 * DDL 生成ヘルパーは handlers/ddl.ts に分離。
 */
import { erToMermaid, sanitizeTable } from "@harmony/shared";
import {
  readTable,
  readErLayout,
} from "../projectStorage.js";
import { readProjectWithUnregistered } from "../registryMerge.js";
import { mcpTableToSpecEntry } from "../specExport.js";
import { generateDdlForSpec, generateAllDdlForSpec, dialectFromTechStack, toDialect } from "./ddl.js";
import { assertEntityIdMcp, type ToolHandler } from "../mcpHelpers.js";

/** 一覧 (harmony.json の entities.tables。v3) にあるテーブルの id と名前。一覧に載っていないファイルも足す */
async function listTableMetas(root: string): Promise<Array<{ id: string; name: string }>> {
  const { project } = await readProjectWithUnregistered(root);
  const entities = project && typeof project === "object" ? (project as { entities?: { tables?: unknown } }).entities : undefined;
  const tables = Array.isArray(entities?.tables) ? entities.tables as Array<{ id: string; name: string }> : [];
  return tables.filter((t) => t && typeof t.id === "string");
}

export const handleExportTool: ToolHandler = async (name, args, root) => {
  const a = args ?? {};

  switch (name) {
    case "designer__generate_ddl": {
      // DB の種類: 指定があればそれ。無ければ技術スタック (techStack.database.type)。どちらも無ければ standard。
      // 以前は省略すると常に standard で、PostgreSQL のプロジェクトでも連番 (autoIncrement) が付かず、JSON が TEXT になった (#1598)
      let fromTechStack = false;
      let dialect: string;
      const unknownDialect = typeof a.dialect === "string" && toDialect(a.dialect) !== a.dialect;
      if (typeof a.dialect === "string") dialect = toDialect(a.dialect);
      else {
        const ts = dialectFromTechStack((await readProjectWithUnregistered(root).catch(() => ({ project: null }))).project);
        fromTechStack = ts !== null;
        dialect = ts ?? "standard";
      }
      // #1332 Codex 10 巡目 M2: tableId が指定された場合は EntityId 検証 (top-level entity)。
      // RFC #1284 / #1299 I-7: top-level entity (Table) は kebab-case EntityId 規範。
      if (typeof a.tableId === "string") {
        assertEntityIdMcp(a.tableId, "tableId");
      }
      const tableMetas = await listTableMetas(root);
      // 外部キーの参照先 (物理名) を引くため、対象が 1 つでも全テーブルを読む
      const allTables: Array<Record<string, unknown>> = [];
      for (const tm of tableMetas) {
        const td = sanitizeTable(await readTable(tm.id, root)) as Record<string, unknown> | null;
        if (td) allTables.push({ id: tm.id, ...td });
      }
      const targets = typeof a.tableId === "string" ? allTables.filter((t) => t.id === a.tableId) : allTables;
      // 目録 (harmony.json) に無くファイルだけあるテーブルも、tableId 指定なら読む (従来どおり)
      if (typeof a.tableId === "string" && targets.length === 0) {
        const td = sanitizeTable(await readTable(a.tableId, root)) as Record<string, unknown> | null;
        if (td) targets.push(td);
      }
      if (targets.length === 0) {
        return { content: [{ type: "text", text: "DDL生成対象のテーブルが見つかりません。" }] };
      }
      // 1 件だけなら外部キーもその場に出す。複数なら、参照先の表より前に外部キーが出ないよう、最後にまとめる
      const body = targets.length === 1 ? generateDdlForSpec(targets[0], dialect, allTables) : generateAllDdlForSpec(targets, dialect, allTables);
      const head = `-- DB の種類: ${dialect}${unknownDialect ? ` (指定の「${String(a.dialect).slice(0, 40)}」は対応していないので標準 SQL。使えるのは mysql / postgresql / oracle / sqlserver / sqlite / standard)` : typeof a.dialect === "string" ? "" : fromTechStack ? " (技術スタックの database.type から)" : " (技術スタックに DB の種類が無いので標準 SQL。連番・JSON などは DB ごとの書き方にならないので、dialect を指定してください)"}`;
      return { content: [{ type: "text", text: `\`\`\`sql\n${head}\n${body}\n\`\`\`` }] };
    }

    case "designer__export_spec": {
      // harmony.json は v3 (名前は meta.name、画面は entities.screens、遷移は entities.screenTransitions)
      const { project: rawSpecProject } = await readProjectWithUnregistered(root);
      const specProject = (rawSpecProject ?? {}) as { meta?: { name?: string }; entities?: { screens?: Array<Record<string, unknown>>; screenTransitions?: Array<Record<string, unknown>> } };
      const specTableMetas = await listTableMetas(root);
      const specTables: Array<Record<string, unknown>> = [];
      for (const tm of specTableMetas) {
        const td = sanitizeTable(await readTable(tm.id, root));
        if (td) specTables.push(td as Record<string, unknown>);
      }
      const specErLayout = await readErLayout(root) as Record<string, unknown> | null;

      // Build spec
      const spec: Record<string, unknown> = {
        projectName: specProject.meta?.name,
        generatedAt: new Date().toISOString(),
        tables: specTables.map((t) => mcpTableToSpecEntry(t)),
        relations: [] as Array<Record<string, unknown>>,
        screens: (specProject.entities?.screens ?? []).map((s) => ({
          name: s.name, type: s.kind, path: s.path, description: s.description, hasDesign: s.hasDesign,
        })),
        transitions: (specProject.entities?.screenTransitions ?? []).map((e) => {
          const screens = specProject.entities?.screens ?? [];
          const src = screens.find((s) => s.id === e.sourceScreenId);
          const tgt = screens.find((s) => s.id === e.targetScreenId);
          return { from: src?.name ?? e.sourceScreenId, to: tgt?.name ?? e.targetScreenId, label: e.label, trigger: e.trigger };
        }),
      };

      // Build relations from FK + logical
      const rels: Array<Record<string, unknown>> = [];
      for (const table of specTables) {
        for (const col of (table.columns ?? []) as Array<Record<string, unknown>>) {
          const fk = col.foreignKey as { tableId: string; columnName: string; noConstraint?: boolean } | undefined;
          if (!fk) continue;
          rels.push({
            from: `${table.name}.${col.name}`, to: `${fk.tableId}.${fk.columnName}`,
            cardinality: "one-to-many", constraintType: fk.noConstraint ? "logical" : "physical",
          });
        }
      }
      for (const lr of ((specErLayout?.logicalRelations ?? []) as Array<Record<string, unknown>>)) {
        const srcT = specTables.find((t) => t.id === lr.sourceTableId);
        const tgtT = specTables.find((t) => t.id === lr.targetTableId);
        if (!srcT || !tgtT) continue;
        const hasCol = lr.sourceColumnName && lr.targetColumnName;
        rels.push({
          from: hasCol ? `${srcT.name}.${lr.sourceColumnName}` : srcT.name,
          to: hasCol ? `${tgtT.name}.${lr.targetColumnName}` : tgtT.name,
          cardinality: lr.cardinality ?? "one-to-many",
          constraintType: hasCol ? "logical" : "conceptual",
          memo: lr.label,
        });
      }
      spec.relations = rels;

      return { content: [{ type: "text", text: JSON.stringify(spec, null, 2) }] };
    }

    case "designer__get_er_diagram":
    case "designer__generate_er_mermaid": {
      const tableMetas = await listTableMetas(root);
      const allTables: Array<Record<string, unknown>> = [];
      for (const tm of tableMetas) {
        const td = sanitizeTable(await readTable(tm.id, root));
        if (td) allTables.push(td as Record<string, unknown>);
      }
      const erLayout = await readErLayout(root) as { logicalRelations?: Array<Record<string, unknown>> } | null;

      // v3 の形で読む: テーブル・カラムは物理名 (name は表示名)、外部キーは制約 (constraints の kind: foreignKey)、論理リレーションは ER 図の配置 (er-layout) の logicalRelations。
      // 以前は、古い形 (カラムの foreignKey・テーブルの logicalName) を読んでいて、v3 の設計ではリレーションが 0 件・表示名が「undefined」になっていた (#1611)
      type Col = { id?: string; physicalName?: string; name?: string };
      type Tbl = { id?: string; name?: string; physicalName?: string; columns?: Col[]; constraints?: Array<{ kind?: string; noConstraint?: boolean; columnIds?: string[]; referencedTableId?: string; referencedColumnIds?: string[] }> };
      const tbls = allTables as Tbl[];
      const byId = new Map(tbls.map((t) => [t.id, t]));
      const phys = (t: Tbl | undefined, fallback: unknown): string => String(t?.physicalName || t?.id || fallback || "?");
      const colName = (t: Tbl | undefined, id: unknown): string => (typeof id === "string" ? (t?.columns ?? []).find((c) => c.id === id || c.physicalName === id)?.physicalName ?? id : "");
      const relations: Array<{ source: string; sourceCol: string; target: string; targetCol: string; physical: boolean; label?: string }> = [];
      for (const t of tbls) {
        for (const c of t.constraints ?? []) {
          if (c.kind !== "foreignKey" || !c.referencedTableId) continue;
          const target = byId.get(c.referencedTableId);
          relations.push({
            source: phys(t, t.id), sourceCol: (c.columnIds ?? []).map((id) => colName(t, id)).join(", "),
            target: phys(target, c.referencedTableId), targetCol: (c.referencedColumnIds ?? []).map((id) => colName(target, id)).join(", "),
            physical: !c.noConstraint, // noConstraint (DB に制約を張らない外部キー) は論理として出す
          });
        }
      }
      const logical: Array<{ source: Tbl; target: Tbl; label: string }> = [];
      for (const lr of erLayout?.logicalRelations ?? []) {
        const src = byId.get(lr.sourceTableId as string), tgt = byId.get(lr.targetTableId as string);
        if (!src || !tgt) continue;
        relations.push({ source: phys(src, src.id), sourceCol: colName(src, lr.sourceColumnId), target: phys(tgt, tgt.id), targetCol: colName(tgt, lr.targetColumnId), physical: false, ...(typeof lr.label === "string" ? { label: lr.label } : {}) });
        logical.push({ source: src, target: tgt, label: typeof lr.label === "string" && lr.label ? lr.label : "論理" });
      }

      // Mermaid は、画面・設計書と同じ生成 (shared の erToMermaid。外部キーは制約から)。論理リレーションは、点線で足す
      const mermaidIdent = (t: Tbl): string => phys(t, t.id).replace(/[^A-Za-z0-9_]/g, "_").replace(/^(\d)/, "_$1") || "_"; // shared/src/diagrams.ts の ident と同じ規則
      const mLines = [erToMermaid(tbls as never)];
      for (const l of logical) mLines.push(`  ${mermaidIdent(l.target)} ||..o{ ${mermaidIdent(l.source)} : "${l.label.replace(/["\n\r]/g, " ").slice(0, 40)}"`);
      const mermaid = mLines.join("\n");

      if (name === "designer__generate_er_mermaid") {
        return { content: [{ type: "text", text: `\`\`\`mermaid\n${mermaid}\n\`\`\`` }] };
      }

      // Full ER data
      const relLines = relations.map(
        (r) => `  - ${r.source}${r.sourceCol ? `.${r.sourceCol}` : ""} → ${r.target}${r.targetCol ? `.${r.targetCol}` : ""}${r.physical ? "" : " (論理)"}${r.label ? ` — ${r.label}` : ""}`
      );
      const tableLines = tbls.map(
        (t) => `  - ${phys(t, t.id)}（${t.name ?? ""}）${(t.columns ?? []).length}カラム`
      );
      return {
        content: [{
          type: "text",
          text: [
            `# ER図`,
            `\n## テーブル (${allTables.length}件)`,
            ...tableLines,
            `\n## リレーション (${relations.length}件)`,
            ...relLines,
            `\n## Mermaid`,
            "```mermaid",
            mermaid,
            "```",
          ].join("\n"),
        }],
      };
    }

    default:
      return null;
  }
};
