/**
 * 画面レイアウト (業務部品の木) と プロジェクト独自部品の MCP tool handler。
 *
 * - designer__get_screen_layout      画面の layout / items / 検証結果を取得
 * - designer__set_screen_layout      画面の layout (と任意で items) を保存
 * - designer__list_layout_components 独自部品の定義一覧 (使用箇所つき)
 * - designer__save_layout_component  独自部品を 1 件追加 / 置換
 * - designer__delete_layout_component 独自部品を削除 (使用中は force が必要)
 * - designer__migrate_layout_components 独自部品の保存の形を移す (1 つのファイル ⇄ 1 件 1 ファイル。既定は予行。#1801)
 *
 * 検証は draft-state 方針に従い、問題があっても保存は妨げず結果として返す
 * (独自部品の定義だけは、壊れた定義が他の画面を壊すため error がある間は保存しない)。
 * 仕様: docs/spec/screen-layout.md / docs/spec/layout-components.md
 */
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import {
  screenStreamProblems, screenNavProblems, type NavScreenLike, validateComponentDefs, validateLayoutWithComponents, walkLayout,
  type LayoutComponentDef, type LayoutNode, type ScreenLayout, type StreamFlowLike,
} from "@harmony/shared";
import {
  readScreenEntity, writeScreenItems, listExistingEntityIds, readProcessFlow,
  readLayoutComponents, upsertLayoutComponent, deleteLayoutComponent, findLayoutComponentUsages,
  readLayoutComponentsStore, layoutComponentTarget, migrateLayoutComponentsStorage, LayoutComponentsBothFormsError,
} from "../projectStorage.js";
import { layoutComponentStorageDocIssues } from "@harmony/shared";
import { wsBridge } from "../wsBridge.js";
import { workspaceContextManager } from "../workspaceState.js";
import { assertEntityIdMcp, type ToolHandler } from "../mcpHelpers.js";
import { validateEntitySchema } from "../projectStorageSchema.js";
import { locateEntityFile } from "../fileVersions.js";
import { namedPick, readFileVersion, versionOfValue } from "../writeExpectations.js";
import { readJSON } from "../storageCore.js";
import { guardReplace, inheritIdentity, isRefusal, jsonDone, writeIssues, stripReadMeta } from "../mcpReplaceGuard.js";

const json = (v: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(v, null, 2) }] });
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** 画面 id の一覧 (遷移先の存在確認用)。読めなければ undefined (確認しない) */
async function screenIdsOf(root: string): Promise<Set<string> | undefined> {
  try {
    const ids = await listExistingEntityIds("screen", root);
    return ids.length ? new Set(ids) : undefined;
  } catch { return undefined; }
}

/**
 * 一覧の行のリンク・選択・リンクの引数・幅ごとの出し分けの点検 (#1650)。行き先の道を見るため、参照している画面だけ読む
 */
async function navIssues(screenId: string, entity: Record<string, unknown>, items: unknown[], layout: ScreenLayout | null, root: string): Promise<Array<{ severity: "warning" | "info"; code: string; message: string; nodeId?: string; itemId?: string; detail?: string }>> {
  const refs = new Set<string>();
  if (layout) walkLayout(layout.nodes as LayoutNode[], (n) => { const r = n.props?.screenRef; if (r && !r.startsWith("{{")) refs.add(r); });
  for (const it of items) {
    const rl = isRecord(it) && isRecord(it.presentation) && isRecord(it.presentation.rowLink) ? it.presentation.rowLink : null;
    if (rl && typeof rl.screenRef === "string") refs.add(rl.screenRef);
  }
  const screens: Array<{ id: string; name?: string; path?: string }> = [{ id: screenId, path: typeof entity.path === "string" ? entity.path : undefined }];
  for (const id of refs) {
    if (id === screenId) continue;
    const e = await readScreenEntity(id, root).catch(() => null);
    if (isRecord(e)) screens.push({ id, name: typeof e.name === "string" ? e.name : undefined, path: typeof e.path === "string" ? e.path : undefined });
  }
  return screenNavProblems({ id: screenId, uuid: typeof entity.uuid === "string" ? entity.uuid : undefined, path: screens[0].path, items: items as NavScreenLike["items"], layout: layout ?? undefined }, screens)
    .map((p) => ({ severity: p.severity, code: "screen-nav", detail: p.code, message: p.message, ...(p.nodeId ? { nodeId: p.nodeId } : {}), ...(p.itemId ? { itemId: p.itemId } : {}) }));
}

/**
 * 独自部品の 1 件の、版を見るファイルと取り出し方 (#1797・#1801)。前の形なら layout-components.json の中の 1 件、
 * 新しい形なら layout-components/<id>.json の component。どちらの形でも、版は部品の中身から決まる (包みの order・$schema は版に入らない)
 */
export async function componentTarget(root: string, id: string): Promise<{ file: string; pick: ReturnType<typeof namedPick> }> {
  const t = await layoutComponentTarget(root, id);
  return { file: t.file, pick: namedPick(`layoutComponent:${id}`, t.pick) };
}

/** 両方の形があって、保存・削除を断ったときの返り (断りの文だけ読めば直せるように) */
const bothFormsRefusal = (e: LayoutComponentsBothFormsError) => ({ content: [{ type: "text" as const, text: `エラー: ${e.message}` }], isError: true as const });

/** 部品の木の、入れ子をまたぐ部品の id (重なりの検出用) */
export function layoutNodeIdGroups(doc: unknown): Record<string, string[]> {
  const nodes = isRecord(doc) ? (isRecord(doc.layout) ? doc.layout.nodes : doc.nodes) : undefined;
  if (!Array.isArray(nodes)) return {};
  const ids: string[] = [];
  walkLayout(nodes as LayoutNode[], (n) => { if (typeof n.id === "string") ids.push(n.id); });
  return { "部品の木 (入れ子をまたぐ)": ids };
}

export const handleLayoutTool: ToolHandler = async (name, args, root, sessionId) => {
  const a = args ?? {};
  const wsId = () => workspaceContextManager.getActivePath(sessionId);

  switch (name) {
    case "designer__get_screen_layout": {
      assertEntityIdMcp(a.screenId, "screenId");
      // 版 (#1797): 書くとき (set_screen_layout) は、これを baseVersion に渡す。版は中身より先に読む (間にほかの書き込みが入っても、版が古い側になり、書くときに安全に断られる。#1797)
      const version = await readFileVersion((await locateEntityFile(root, "screen", a.screenId)).absPath);
      const entity = await readScreenEntity(a.screenId, root);
      if (!isRecord(entity)) throw new McpError(ErrorCode.InvalidParams, `画面「${a.screenId}」が見つかりません`);
      const items = Array.isArray(entity.items) ? entity.items : [];
      const layout = (entity.layout ?? null) as ScreenLayout | null;
      const defs = (await readLayoutComponents(root)).components as unknown as LayoutComponentDef[];
      const issues: Array<{ severity: "error" | "warning" | "info"; code?: string; message: string; nodeId?: string }> = layout ? validateLayoutWithComponents(layout, items as Array<{ id: string }>, defs, await screenIdsOf(root)) : [];
      issues.push(...await navIssues(a.screenId, entity, items, layout, root));
      return json({ screenId: a.screenId, version, layout, items, issues, ...(entity.refreshIntervalSeconds !== undefined ? { refreshIntervalSeconds: entity.refreshIntervalSeconds } : {}), ...(entity.stream !== undefined ? { stream: entity.stream } : {}) });
    }

    case "designer__set_screen_layout": {
      assertEntityIdMcp(a.screenId, "screenId");
      const layout = a.layout as unknown;
      if (!isRecord(layout) || layout.version !== 1 || !Array.isArray(layout.nodes)) {
        throw new McpError(ErrorCode.InvalidParams, "layout は { version: 1, nodes: [...] } の形で指定してください");
      }
      const entity = await readScreenEntity(a.screenId, root);
      if (!isRecord(entity)) throw new McpError(ErrorCode.InvalidParams, `画面「${a.screenId}」が見つかりません`);
      const items = Array.isArray(a.items) ? a.items : (Array.isArray(entity.items) ? entity.items : []);
      // 読み直しの間隔 (#1635): 省略は既存を保持、null は取り除く、それ以外は 1 以上の整数だけ
      const refresh = a.refreshIntervalSeconds as unknown;
      if (refresh !== undefined && refresh !== null && !(typeof refresh === "number" && Number.isInteger(refresh) && refresh >= 1)) {
        throw new McpError(ErrorCode.InvalidParams, "refreshIntervalSeconds は 1 以上の整数 (秒) か null (取り除く) で指定してください");
      }
      // 画面の流し (#1635 の 2 段目): 省略は既存を保持、null は取り除く、それ以外は物 (形の誤りは点検の issues で返す)
      const stream = a.stream as unknown;
      if (stream !== undefined && stream !== null && !isRecord(stream)) {
        throw new McpError(ErrorCode.InvalidParams, "stream は { processFlowId, actionId, on: [...] } の形か null (取り除く) で指定してください");
      }
      const screenId: string = a.screenId;
      const out = await guardReplace("designer__set_screen_layout", root, {
        file: (await locateEntityFile(root, "screen", screenId)).absPath, label: `画面 ${screenId}`,
        session: { resourceType: "screen-item", resourceId: screenId }, readArgs: { screenId },
      }, a, async (prev) => {
        await writeScreenItems(screenId, { screenId, items, layout, ...(refresh !== undefined ? { refreshIntervalSeconds: refresh } : {}), ...(stream !== undefined ? { stream } : {}) }, root);
        const after = await readJSON<unknown>((await locateEntityFile(root, "screen", screenId)).absPath);
        // この書き込みで増えたスキーマ違反・id の重なり (画面項目の id・部品の id。#1797 C1)
        return writeIssues(prev, after, (d) => validateEntitySchema("screen", d), layoutNodeIdGroups);
      });
      if (isRefusal(out)) return out;
      wsBridge.broadcast({ wsId: wsId(), event: "screenItemsChanged", data: { screenId: a.screenId } });
      wsBridge.broadcast({ wsId: wsId(), event: "screenChanged", data: { screenId: a.screenId } });
      const defs = (await readLayoutComponents(root)).components as unknown as LayoutComponentDef[];
      const issues: Array<{ severity: "error" | "warning" | "info"; code?: string; message: string; nodeId?: string }> = validateLayoutWithComponents(layout as unknown as ScreenLayout, items as Array<{ id: string }>, defs, await screenIdsOf(root));
      // 画面の流し (#1635 の 2 段目) の点検。保存したあとの原本で見る (省略して残った流しも見る)
      const saved = await readScreenEntity(a.screenId, root);
      if (isRecord(saved) && saved.stream !== undefined) {
        const flowId = isRecord(saved.stream) && typeof saved.stream.processFlowId === "string" ? saved.stream.processFlowId : "";
        const flow = flowId ? await readProcessFlow(flowId, root).catch(() => null) : null;
        const targets = new Set<string>((items as Array<{ id?: unknown }>).map((i) => String(i.id)));
        walkLayout((layout as unknown as ScreenLayout).nodes as LayoutNode[], (n) => { targets.add(n.id); });
        for (const p of screenStreamProblems(saved.stream, isRecord(flow) ? [flow as unknown as StreamFlowLike] : [], targets, { hasRefreshInterval: typeof saved.refreshIntervalSeconds === "number", screenPath: typeof saved.path === "string" ? saved.path : "" })) {
          issues.push({ severity: p.severity, code: "stream", message: p.message });
        }
      }
      if (isRecord(saved)) issues.push(...await navIssues(a.screenId, saved, items, layout as unknown as ScreenLayout, root));
      const counts = { error: 0, warning: 0, info: 0 };
      for (const i of issues) counts[i.severity]++;
      return jsonDone({ saved: true, screenId: a.screenId, counts, issues: issues.filter((i) => i.severity !== "info") }, out.fields, out.result);
    }

    case "designer__list_layout_components": {
      // 部品ごとの版 (#1797): save_layout_component で置き換えるときは、その部品の版を baseVersion に渡す。版は中身より先に読む (1 回の読み出しから両方を作る)
      // 保存の形は 2 つ (#1801)。どちらでも、まとめた一覧と、部品の中身から決まる版を返す
      const store = await readLayoutComponentsStore(root);
      const versions: Record<string, string | null> = {};
      const defs = store.components;
      for (const d of defs) versions[d.id] = versionOfValue(d);
      const withUsage = await Promise.all(defs.map(async (d) => ({ ...d, usages: await findLayoutComponentUsages(d.id, root) })));
      return json({
        components: withUsage, versions, issues: validateComponentDefs(defs),
        storage: { mode: store.mode, files: store.sourceOf, ...(store.issues.length ? { issues: layoutComponentStorageDocIssues(store.issues) } : {}) },
        note: "versions は部品ごとの版。designer__save_layout_component で置き換えるときは、その部品の版を baseVersion に渡す (usages は渡さない)。storage.mode は保存の形 (single = layout-components.json / split = layout-components/<id>.json / both = 移しかけ。both の間は保存・削除できない。designer__migrate_layout_components で片付ける)",
      });
    }

    case "designer__save_layout_component": {
      const c = a.component as unknown;
      if (!isRecord(c) || typeof c.id !== "string" || typeof c.label !== "string" || !Array.isArray(c.params) || !Array.isArray(c.nodes)) {
        throw new McpError(ErrorCode.InvalidParams, "component は { id, label, params, nodes } の形で指定してください");
      }
      assertEntityIdMcp(c.id, "component.id");
      const def = c as unknown as LayoutComponentDef;
      const others = (await readLayoutComponents(root)).components.filter((x) => x.id !== def.id) as unknown as LayoutComponentDef[];
      const issues = validateComponentDefs([...others, def]).filter((i) => i.componentId === def.id);
      const errors = issues.filter((i) => i.severity === "error");
      if (errors.length) {
        return { content: [{ type: "text", text: `エラーがあるため保存しませんでした:\n${errors.map((e) => `- ${e.message}`).join("\n")}` }], isError: true };
      }
      const { file, pick } = await componentTarget(root, def.id);
      const out = await guardReplace("designer__save_layout_component", root, {
        file, pick, label: `独自部品 ${def.id}`, versionField: `versions["${def.id}"]`,
      }, a, async (prev) => {
        const comp = stripReadMeta(c as Record<string, unknown> & { id: string });
        inheritIdentity(prev, comp);
        await upsertLayoutComponent(comp, root);
        return writeIssues(prev, comp, null, layoutNodeIdGroups);
      }).catch((e: unknown) => { if (e instanceof LayoutComponentsBothFormsError) return bothFormsRefusal(e); throw e; });
      if (isRefusal(out)) return out;
      wsBridge.broadcast({ wsId: wsId(), event: "layoutComponentsChanged", data: { componentId: def.id } });
      return jsonDone({ saved: true, componentId: def.id, warnings: issues }, out.fields, out.result);
    }

    case "designer__delete_layout_component": {
      assertEntityIdMcp(a.componentId, "componentId");
      let res: Awaited<ReturnType<typeof deleteLayoutComponent>>;
      try { res = await deleteLayoutComponent(a.componentId, root, a.force === true); }
      catch (e) { if (e instanceof LayoutComponentsBothFormsError) return bothFormsRefusal(e); throw e; }
      if (res.deleted) wsBridge.broadcast({ wsId: wsId(), event: "layoutComponentsChanged", data: { componentId: a.componentId, deleted: true } });
      return json(res.deleted ? { deleted: true, usages: res.usages } : { deleted: false, reason: "使用中のため削除しませんでした。force: true で削除できます", usages: res.usages });
    }

    case "designer__migrate_layout_components": {
      const to = a.to;
      if (to !== "split" && to !== "single") {
        throw new McpError(ErrorCode.InvalidParams, `to は "split" (1 件 1 ファイル: layout-components/<id>.json) か "single" (1 つのファイル: layout-components.json) で指定してください (got ${JSON.stringify(to)})`);
      }
      const apply = a.apply === true;
      const report = await migrateLayoutComponentsStorage(root, to, { apply });
      if (report.blockers.length) {
        return { content: [{ type: "text", text: `エラー: 独自部品の保存の形を移せません (何も書いていません)。${report.blockers.map((b) => `- ${b}`).join("\n")}\n${JSON.stringify(report)}` }], isError: true };
      }
      if (apply && !report.noop) wsBridge.broadcast({ wsId: wsId(), event: "layoutComponentsChanged", data: {} });
      const label = to === "split" ? "1 件 1 ファイル (layout-components/<id>.json)" : "1 つのファイル (layout-components.json)";
      // 両方の形で中身の違う部品 (新しい形の中身を使い、前の形の中身は版に残す)
      const diff = report.differences.length
        ? ` 両方の形で中身の違う部品が ${report.differences.length} 件あります (${report.differences.map((d) => `${d.id}: ${d.fields.join(", ")}`).join(" / ")})。新しい形の中身を使い、前の形 (layout-components.json) の中身は${apply ? `保存前の版に残しました (${report.backups.map((b) => b.place).join(", ")}。designer__restore_version で戻せます)` : "、実行のときに保存前の版に残します"}。`
        : "";
      return json({
        ...report,
        message: report.noop ? `もう ${label} の形です。することはありません`
          : apply ? `${label} の形に移しました (書いた ${report.write.length} ファイル・消した ${report.remove.length} ファイル。消したファイルの直前の内容は保存前の版に残っています)`
            : `予行です (書いていません)。${label} の形に移すと、${report.write.length} ファイルを書き、${report.remove.length} ファイルを消します。移すには apply: true を付けて、もう一度呼んでください`,
        ...(diff ? { differencesNote: diff.trim() } : {}),
      });
    }

    default:
      return null;
  }
};
