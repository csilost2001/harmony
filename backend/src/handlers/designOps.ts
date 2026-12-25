/**
 * #1804 で足した、設計の細かい直しと書き出しの MCP の道具。
 *
 * - designer__get_er_layout / designer__save_er_layout: ER 図の配置 (テーブルの位置・論理リレーション)。読む道具の返りの _version を、
 *   置き換える道具の baseVersion に渡す (#1797 と同じ)。1 か所だけ直すなら designer__patch_design (kind: "erLayout")
 * - designer__update_edge: 画面フローの遷移 1 本の、遷移元・遷移先・ラベル・きっかけを直す (消して足し直さなくてよい。遷移の id はそのまま)
 * - designer__move_action: 処理フローのアクションの並べ替え。中では designer__patch_design の move を当てる (版の確かめ・予行・スキーマ違反の返りが同じ)
 * - designer__resolve_review_comments: レビューのコメント (指摘) を解決済みにする / 未解決に戻す。返事を添えられる
 * - designer__export_design_document: 設計書の Word (.docx)・Excel (.xlsx)・HTML を、作業先の .harmony-exports/ に書き出す (書き先はそこだけ)
 *
 * 仕様: docs/spec/mcp-design-access.md
 */
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import fs from "node:fs/promises";
import { buildDesignDocument, designDocx, designXlsx, renderStandaloneDesignDoc } from "@harmony/shared";
import type { ToolHandler } from "../mcpHelpers.js";
import { assertEntityIdMcp, assertLocalIdMcp, stringList } from "../mcpHelpers.js";
import { ensureDataDirFromRoot, erLayoutFile, resolveDataRoot } from "../storageCore.js";
import { readErLayout, writeErLayout } from "../projectStorage.js";
import { isCollectionSplitAt, readCollectionVersion, readCollectionVersioned, withCollectionLock } from "../collectionStorage.js";
import { ER_LAYOUT_DEF } from "@harmony/shared";
import { readFileVersion } from "../writeExpectations.js";
import { guardReplace, isRefusal, jsonDone, stripReadMeta, withVersionField, writeIssues } from "../mcpReplaceGuard.js";
import { validateBySchemaFile } from "../projectStorageSchema.js";
import { updateEdgeInFiles } from "../screenFlowFiles.js";
import { wsBridge } from "../wsBridge.js";
import { resolveThread, addComment } from "../ops/service.js";
import { commentsStore } from "../ops/stores.js";
import { loadDesignInputFromRoot } from "../designInput.js";
import { ensureExportDir, exportFileOf, exportRelPath, EXPORT_DIR_NAME, EXPORT_MIME, INLINE_EXPORT_MAX_BYTES, inlineExport } from "../mcpExportDir.js";
import { handleDesignPartTool } from "./designPart.js";

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const bad = (m: string) => new McpError(ErrorCode.InvalidParams, m);
const json = (v: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(v, null, 2) }] });

const ER_SCHEMA = "er-layout.v3.schema.json";
export const validateErLayout = async (d: unknown) => (await validateBySchemaFile(ER_SCHEMA, d)) ?? [];

const TOOLS = new Set([
  "designer__get_er_layout", "designer__save_er_layout", "designer__update_edge", "designer__move_action",
  "designer__resolve_review_comments", "designer__export_design_document",
]);

export const handleDesignOpsTool: ToolHandler = async (name, args, root, sessionId) => {
  if (!TOOLS.has(name)) return null;
  const a = args ?? {};

  switch (name) {
    case "designer__get_er_layout": {
      const file = erLayoutFile(await resolveDataRoot(root));
      // 1 つ 1 ファイルの形 (#1831) は、まとめた全体の版 (どの 1 件のファイルが変わっても変わる)
      if (await isCollectionSplitAt(ER_LAYOUT_DEF, root)) {
        const got = await readCollectionVersioned(ER_LAYOUT_DEF, root);
        return json(withVersionField(isRecord(got?.value) ? got!.value as Record<string, unknown> : { positions: {}, logicalRelations: [] }, got?.version ?? null));
      }
      // 版は中身より先に読む (間にほかの書き込みが入っても、版が古い側になり、書くときに安全に断られる。#1797)
      const version = await readFileVersion(file);
      const doc = await readErLayout(root);
      return json(withVersionField(isRecord(doc) ? doc : { positions: {}, logicalRelations: [] }, version));
    }

    case "designer__save_er_layout": {
      if (!isRecord(a.layout)) throw bad("layout は ER 図の配置 { positions: { <テーブルの id>: { x, y } }, logicalRelations: [...] } で指定してください (designer__get_er_layout の返りの形)");
      const layout = stripReadMeta({ ...a.layout }) as Record<string, unknown>;
      if (!isRecord(layout.positions)) layout.positions = {};
      const file = erLayoutFile(await ensureDataDirFromRoot(root));
      // 形は鍵の中で読む (鍵を待つあいだに、保存の形を移す命令が形を変えることがある)。1 つ 1 ファイルの形 (#1831) は、まとめた全体の版で確かめ、
      // いまの全体を base にして渡された全体との違いだけを書く (変わった 1 件のファイルだけ)
      const out = await withCollectionLock(ER_LAYOUT_DEF, root, async () => { const split = await isCollectionSplitAt(ER_LAYOUT_DEF, root); return guardReplace("designer__save_er_layout", root, {
        file, label: "ER 図の配置", session: { resourceType: "er-layout", resourceId: "singleton" }, readArgs: {},
        ...(split ? { versionOf: () => readCollectionVersion(ER_LAYOUT_DEF, root), readCurrent: () => readErLayout(root) } : {}),
      }, a, async (prev) => {
        layout.updatedAt = new Date().toISOString();
        await writeErLayout(layout, root, split && prev ? { base: prev } : {});
        return writeIssues(prev, layout, validateErLayout);
      }); });
      if (isRefusal(out)) return out;
      wsBridge.broadcast({ wsId: root, event: "erLayoutChanged", data: {} });
      const positions = Object.keys(layout.positions as Record<string, unknown>).length;
      const relations = Array.isArray(layout.logicalRelations) ? layout.logicalRelations.length : 0;
      return jsonDone({ saved: true, positions, logicalRelations: relations }, out.fields, out.result);
    }

    case "designer__update_edge": {
      if (typeof a.edgeId !== "string" || !a.edgeId) throw bad("edgeId は必須です (designer__get_flow の遷移の id)");
      const patch: { source?: string; target?: string; label?: string | null; trigger?: string } = {};
      if (a.source !== undefined) { assertEntityIdMcp(a.source, "source"); patch.source = a.source; }
      if (a.target !== undefined) { assertEntityIdMcp(a.target, "target"); patch.target = a.target; }
      if (a.label !== undefined) {
        if (a.label !== null && typeof a.label !== "string") throw bad("label は文字列で指定してください (null か空文字で消す)");
        patch.label = a.label as string | null;
      }
      if (a.trigger !== undefined) {
        if (typeof a.trigger !== "string" || !["click", "submit", "select", "cancel", "auto", "back", "other"].includes(a.trigger)) throw bad("trigger は click / submit / select / cancel / auto / back / other のどれかです");
        patch.trigger = a.trigger;
      }
      if (Object.keys(patch).length === 0) throw bad("直す欄 (source・target・label・trigger) を 1 つ以上指定してください");
      const r = await updateEdgeInFiles(root, a.edgeId, patch);
      wsBridge.broadcast({ wsId: root, event: "projectChanged", data: { edgeId: a.edgeId } });
      return {
        content: [
          { type: "text" as const, text: `遷移 ${a.edgeId} を直しました (${r.changed.length ? r.changed.join("・") : "変わった欄はありません"})。` },
          { type: "text" as const, text: JSON.stringify({ edgeId: a.edgeId, before: r.before, after: r.after, changed: r.changed, ...r.issues }) },
        ],
      };
    }

    case "designer__move_action": {
      assertEntityIdMcp(a.processFlowId, "processFlowId");
      assertLocalIdMcp(a.actionId, "actionId");
      const given = ["before", "after", "toIndex"].filter((k) => a[k] !== undefined);
      if (given.length !== 1) throw bad("動かす先は before (このアクションの前へ)・after (このアクションの後ろへ)・toIndex (0 から数えた位置) のどれか 1 つで指定してください");
      let op: Record<string, unknown>;
      const from = `/actions/[id=${a.actionId}]`;
      if (a.toIndex !== undefined) {
        if (typeof a.toIndex !== "number" || !Number.isInteger(a.toIndex) || a.toIndex < 0) throw bad("toIndex は 0 以上の整数です");
        op = { op: "move", from, path: `/actions/${a.toIndex}` };
      } else {
        const ref = (a.before ?? a.after) as unknown;
        assertLocalIdMcp(ref, a.before !== undefined ? "before" : "after");
        if (ref === a.actionId) throw bad("動かす先に、動かすアクション自身は指定できません");
        op = { op: "move", from, path: `/actions/[id=${ref}]`, where: a.before !== undefined ? "before" : "after" };
      }
      // 一部だけ直す道具に渡す (版の確かめ・予行・スキーマ違反の返りが、ほかの書く道具と同じ)
      return handleDesignPartTool("designer__patch_design", {
        kind: "processFlow", id: a.processFlowId, ops: [op],
        ...(a.baseVersion !== undefined ? { baseVersion: a.baseVersion } : {}), ...(a.apply !== undefined ? { apply: a.apply } : {}), ...(a.overwrite !== undefined ? { overwrite: a.overwrite } : {}),
      }, root, sessionId);
    }

    case "designer__resolve_review_comments": {
      const ids = stringList(a.threadIds) ?? [];
      if (ids.length === 0) throw bad("threadIds (designer__list_review_comments の threads[].id) を 1 つ以上指定してください");
      if (ids.length > 50) throw bad("一度に扱えるコメントは 50 件までです");
      if (a.resolved !== undefined && typeof a.resolved !== "boolean") throw bad("resolved は true (解決済みにする。既定) / false (未解決に戻す) です");
      if (a.reply !== undefined && (typeof a.reply !== "string" || !a.reply.trim())) throw bad("reply は、コメントに添える返事 (空でない文字列) です");
      const resolved = a.resolved !== false;
      const threads = (await commentsStore.read(root)).value.threads;
      const unknown = ids.filter((id) => !threads.some((t) => t.id === id));
      if (unknown.length) throw bad(`見つからないコメント: ${unknown.join(", ")} (designer__list_review_comments の threads[].id で指定します)。何もしていません`);
      const done: string[] = [], unchanged: string[] = [];
      for (const id of ids) {
        const th = threads.find((t) => t.id === id)!;
        if (typeof a.reply === "string") await addComment(root, "AI", { threadId: id, text: a.reply, ai: true, notify: false });
        if ((th.status === "resolved") === resolved && typeof a.reply !== "string") { unchanged.push(id); continue; }
        await resolveThread(root, "AI", id, resolved, { ai: true });
        done.push(id);
      }
      return json({ status: resolved ? "resolved" : "open", changed: done, unchanged, ...(typeof a.reply === "string" ? { replied: ids.length } : {}), note: resolved ? "解決済みにしました (人は「レビューと承認」で見られます。戻すときは resolved: false)" : "未解決に戻しました" });
    }

    case "designer__export_design_document": {
      const format = a.format ?? "docx";
      if (format !== "docx" && format !== "xlsx" && format !== "html") throw bad("format は docx (Word)・xlsx (Excel)・html のどれかです");
      const { input } = await loadDesignInputFromRoot(root);
      const stem = `${(input.project.id ?? "").replace(/[^A-Za-z0-9_-]+/g, "") || "harmony"}-design-document`;
      const raw = typeof a.fileName === "string" && a.fileName ? a.fileName : stem;
      if (/[\\/]/.test(raw)) throw bad(`fileName には、ファイル名だけ (例: ${stem}.${format}) を渡してください。書き先は作業先の ${EXPORT_DIR_NAME}/ だけです (ほかの場所には書きません)`);
      const file = exportFileOf(root, raw, `.${format}`);
      const withVersion = { ...input, ...(typeof a.version === "string" && a.version ? { version: a.version } : {}) };
      const bytes = format === "docx" ? designDocx(withVersion) : format === "xlsx" ? designXlsx(withVersion) : new TextEncoder().encode(renderStandaloneDesignDoc(withVersion));
      await ensureExportDir(root);
      await fs.writeFile(file, bytes);
      const doc = buildDesignDocument(withVersion);
      const rel = exportRelPath(root, file);
      // 小さいファイルは、返りでも中身を渡す (ファイルを読める所に居ない AI のため。上限を超えたら場所だけ)
      const inline = a.includeContent === true ? inlineExport(root, file, bytes, EXPORT_MIME[format]) : null;
      const contentNote = a.includeContent === true
        ? (inline ? " 中身は、返りの 3 つ目 (resource の blob。base64) にもあります。" : ` 大きい (${INLINE_EXPORT_MAX_BYTES / 1024} KB を超える) ので、中身は返りに入れていません。`)
        : "";
      return {
        content: [
          { type: "text" as const, text: `設計書を書き出しました: ${rel} (${format}・${Math.max(1, Math.round(bytes.byteLength / 1024))} KB)。書き先は作業先の ${EXPORT_DIR_NAME}/ だけです (git には載りません)。図と画面の紙面の見本は、Word・Excel には入りません (HTML には入ります)。${contentNote}` },
          { type: "text" as const, text: JSON.stringify({ written: true, format, path: rel, absolutePath: file, bytes: bytes.byteLength, contentIncluded: !!inline, chapters: doc.toc.length, issues: { error: doc.issues.filter((i) => i.severity === "error").length, warning: doc.issues.filter((i) => i.severity === "warning").length } }) },
          ...(inline ? [inline] : []),
        ],
      };
    }
  }
  return null;
};
