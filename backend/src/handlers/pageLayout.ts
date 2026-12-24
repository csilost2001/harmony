/**
 * PageLayout 系 MCP tool handler (#1144 Phase-1)。
 *
 * 対象 (6 ツール、RFC #1021 pl-6):
 * - designer__list_page_layouts
 * - designer__add_page_layout
 * - designer__update_page_layout
 * - designer__remove_page_layout
 * - designer__get_page_layout
 * - designer__save_page_layout
 *
 * harmony.json `entities.pageLayouts[]` メタと `page-layouts/<id>.json` の双方を整合 update。
 */
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import { randomUUID } from "node:crypto";
import {
  readProject,
  writeProject,
  writePageLayout,
  readPageLayout,
  deletePageLayoutFile,
  listAllPageLayouts,
} from "../projectStorage.js";
import { assertEntityIdMcp, type ToolHandler } from "../mcpHelpers.js";
import { assertEntityIdFree, createdResult, requestedId } from "../mcpCreateId.js";
import { withProjectLock } from "../storageCore.js";
import { validateDocSchema } from "../projectStorageSchema.js";
import { locateEntityFile } from "../fileVersions.js";
import { readFileVersion } from "../writeExpectations.js";
import { assertSameId, guardReplace, inheritIdentity, isRefusal, textDone, stripReadMeta, withVersionField, writeIssues } from "../mcpReplaceGuard.js";

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** harmony.json の更新時刻は meta.updatedAt (v3 は最上位に updatedAt を持てない。#1568) */
function touchProjectMeta(project: Record<string, unknown>, at: string): void {
  const meta = project.meta;
  if (meta && typeof meta === "object" && !Array.isArray(meta)) (meta as Record<string, unknown>).updatedAt = at;
}

/** harmony.json の entities.pageLayouts[] の 1 件を、ページレイアウトの中身に合わせる (無ければ足す) */
async function syncPageLayoutEntry(root: string, plId: string, def: Record<string, unknown>): Promise<void> {
  await withProjectLock(root, async () => {
    const project = (await readProject(root) ?? {}) as Record<string, unknown>;
    const entities = ((project.entities ?? {}) as Record<string, unknown>);
    const pageLayouts = ((entities.pageLayouts ?? []) as Array<Record<string, unknown>>);
    const idx = pageLayouts.findIndex((p) => p.id === plId);
    const regions = (def.regions ?? []) as unknown[];
    const assignments = (def.assignments ?? {}) as Record<string, unknown>;
    const updatedAt = typeof def.updatedAt === "string" ? def.updatedAt : new Date().toISOString();
    // RFC #1021 pl-6 (Codex D-4): EntryBase の `no` を既存値から維持、hasDesign は region に gadget を割り当てているか
    const existingNo = idx >= 0 ? pageLayouts[idx].no : pageLayouts.length + 1;
    const meta = {
      id: plId,
      no: existingNo,
      name: def.name,
      maturity: def.maturity ?? "draft",
      updatedAt,
      regionCount: regions.length,
      assignmentCount: Object.keys(assignments).length,
      hasProcessFlow: Boolean(def.processFlowId),
      hasDesign: Object.keys(assignments).length > 0,
    };
    if (idx >= 0) pageLayouts[idx] = meta; else pageLayouts.push(meta);
    entities.pageLayouts = pageLayouts;
    project.entities = entities;
    touchProjectMeta(project, updatedAt);
    await writeProject(project, root);
  });
}

export const handlePageLayoutTool: ToolHandler = async (name, args, root) => {
  const a = args ?? {};

  switch (name) {
    case "designer__list_page_layouts": {
      const allPageLayouts = await listAllPageLayouts(root);
      if (allPageLayouts.length === 0) {
        return { content: [{ type: "text", text: "PageLayout はまだ定義されていません。" }] };
      }
      const lines = allPageLayouts.map((pl) => {
        const p = pl as Record<string, unknown>;
        return `- ${p.id}  ${p.name}${p.description ? ` — ${p.description}` : ""}`;
      });
      return { content: [{ type: "text", text: `PageLayout 一覧 (${allPageLayouts.length}件):\n${lines.join("\n")}` }] };
    }

    case "designer__add_page_layout": {
      if (typeof a.name !== "string") {
        throw new McpError(ErrorCode.InvalidParams, "name は必須です");
      }
      // 任意の id (#1804)。渡されなければ仮の ID。重なりは下の鍵の中で確かめる
      const wantedId = requestedId(a);
      // #1294 I-2: id は kebab-case EntityId (RFC #1284)、uuid は別途 randomUUID で採番
      const id = wantedId ?? `page-layout-${randomUUID().slice(0, 8)}`;
      const uuid = randomUUID();
      const now = new Date().toISOString();
      const def = {
        id,
        uuid,
        name: a.name,
        description: typeof a.description === "string" ? a.description : undefined,
        maturity: "draft",
        createdAt: now,
        updatedAt: now,
        regions: [
          { name: "header" },
          { name: "sidebar" },
          { name: "footer" },
          { name: "main" },
        ],
        assignments: {},
      };
      // harmony.json の鍵の中で、重なりを確かめてから、ファイルと登録を書く (同じ ID の同時の 2 件を防ぐ。#1804)
      await withProjectLock(root, async () => {
        if (wantedId) await assertEntityIdFree(root, "pageLayout", wantedId);
        await writePageLayout(id, def, root);
        // harmony.json の entities.pageLayouts[] 更新
        const project = (await readProject(root) ?? {}) as Record<string, unknown>;
        const entities = ((project.entities ?? {}) as Record<string, unknown>);
        const pageLayouts = ((entities.pageLayouts ?? []) as Array<Record<string, unknown>>);
        // RFC #1021 pl-6 (Codex D-4): EntryBase は createdAt を required にしないため省略
        // (PageLayoutEntry shape を schema 通りに統一)
        pageLayouts.push({
          id,
          no: pageLayouts.length + 1,
          name: a.name,
          maturity: "draft",
          updatedAt: now,
          regionCount: 4,
          assignmentCount: 0,
          hasProcessFlow: false,
          hasDesign: false,
        });
        entities.pageLayouts = pageLayouts;
        project.entities = entities;
        touchProjectMeta(project, now);
        await writeProject(project, root);
      });
      const version = await readFileVersion((await locateEntityFile(root, "page-layout", id)).absPath);
      return createdResult(`PageLayout 「${a.name}」を追加しました（ID: ${id}）`, "pageLayout", id, !wantedId, { version, readWith: "designer__get_page_layout" });
    }

    case "designer__update_page_layout": {
      if (typeof a.pageLayoutId !== "string" || !a.definition) {
        throw new McpError(ErrorCode.InvalidParams, "pageLayoutId, definition は必須です");
      }
      // #1294 I-2: ID validation (RFC #1284 移行期間 compat = EntityId | UUID v4)
      assertEntityIdMcp(a.pageLayoutId, "pageLayoutId");
      const existing = await readPageLayout(a.pageLayoutId, root);
      if (!existing) {
        throw new McpError(ErrorCode.InvalidParams, `PageLayout ${a.pageLayoutId} が見つかりません`);
      }
      const def = stripReadMeta(a.definition as Record<string, unknown>);
      if (!isRecord(def)) throw new McpError(ErrorCode.InvalidParams, "definition は JSON のオブジェクトで指定してください");
      assertSameId("pageLayoutId", a.pageLayoutId, "definition.id", def.id);
      const plId: string = a.pageLayoutId;
      const out = await guardReplace("designer__update_page_layout", root, {
        file: (await locateEntityFile(root, "page-layout", plId)).absPath, label: `ページレイアウト ${plId}`,
        session: { resourceType: "page-layout", resourceId: plId }, readArgs: { pageLayoutId: plId },
      }, a, async (prev) => {
        // 作成日時と uuid は、渡されなくても元のものを引き継ぐ (#1797)
        inheritIdentity(prev, def);
        def.updatedAt = new Date().toISOString();
        await writePageLayout(plId, def, root);
        return writeIssues(prev, def, (d) => validateDocSchema("pageLayout", d));
      });
      if (isRefusal(out)) return out;
      // harmony.json メタ更新
      await syncPageLayoutEntry(root, plId, def);
      return textDone(`PageLayout ${a.pageLayoutId} を更新しました。`, out.fields, out.result);
    }

    case "designer__remove_page_layout": {
      if (typeof a.pageLayoutId !== "string") {
        throw new McpError(ErrorCode.InvalidParams, "pageLayoutId は必須です");
      }
      // #1294 I-2: ID validation (RFC #1284 移行期間 compat = EntityId | UUID v4)
      assertEntityIdMcp(a.pageLayoutId, "pageLayoutId");
      await deletePageLayoutFile(a.pageLayoutId, root);
      await withProjectLock(root, async () => {
        const project = (await readProject(root) ?? {}) as Record<string, unknown>;
        const entities = ((project.entities ?? {}) as Record<string, unknown>);
        const pageLayouts = ((entities.pageLayouts ?? []) as Array<Record<string, unknown>>).filter((p) => p.id !== a.pageLayoutId);
        entities.pageLayouts = pageLayouts;
        project.entities = entities;
        touchProjectMeta(project, new Date().toISOString());
        await writeProject(project, root);
      });
      return { content: [{ type: "text", text: `PageLayout ${a.pageLayoutId} を削除しました。` }] };
    }

    // RFC #1021 pl-6 (Codex D-2): get / save MCP tools (ISSUE #1023 受け入れ基準 6 種完備)
    case "designer__get_page_layout": {
      if (typeof a.pageLayoutId !== "string") {
        throw new McpError(ErrorCode.InvalidParams, "pageLayoutId は必須です");
      }
      // #1294 I-2: ID validation (RFC #1284 移行期間 compat = EntityId | UUID v4)
      assertEntityIdMcp(a.pageLayoutId, "pageLayoutId");
      // 版は中身より先に読む (間にほかの書き込みが入っても、版が古い側になり、書くときに安全に断られる。#1797)
      const plVersion = await readFileVersion((await locateEntityFile(root, "page-layout", a.pageLayoutId)).absPath);
      const data = await readPageLayout(a.pageLayoutId, root);
      if (!data) {
        return { content: [{ type: "text", text: `PageLayout ${a.pageLayoutId} が見つかりません。` }] };
      }
      return { content: [{ type: "text", text: JSON.stringify(withVersionField(data, plVersion), null, 2) }] };
    }

    case "designer__save_page_layout": {
      if (typeof a.pageLayoutId !== "string" || !a.data) {
        throw new McpError(ErrorCode.InvalidParams, "pageLayoutId と data は必須です");
      }
      // #1294 I-2: ID validation (RFC #1284 移行期間 compat = EntityId | UUID v4)
      assertEntityIdMcp(a.pageLayoutId, "pageLayoutId");
      if (!isRecord(a.data)) throw new McpError(ErrorCode.InvalidParams, "data は JSON のオブジェクトで指定してください");
      assertSameId("pageLayoutId", a.pageLayoutId, "data.id", a.data.id);
      const plId: string = a.pageLayoutId;
      const data = stripReadMeta(a.data);
      const out = await guardReplace("designer__save_page_layout", root, {
        file: (await locateEntityFile(root, "page-layout", plId)).absPath, label: `ページレイアウト ${plId}`,
        session: { resourceType: "page-layout", resourceId: plId }, readArgs: { pageLayoutId: plId },
      }, a, async (prev) => {
        inheritIdentity(prev, data);
        await writePageLayout(plId, data, root);
        return writeIssues(prev, data, (d) => validateDocSchema("pageLayout", d));
      });
      if (isRefusal(out)) return out;
      // 一覧の登録も合わせる (新しく作ったときに、一覧に載らないことがあった。#1804 で気づいた)
      await syncPageLayoutEntry(root, plId, data as Record<string, unknown>);
      return textDone(`PageLayout ${plId} を${out.replaced ? "置き換えました" : "保存しました"}。`, out.fields, out.result);
    }

    default:
      return null;
  }
};
