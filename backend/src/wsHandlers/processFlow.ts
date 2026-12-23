/**
 * ProcessFlow / Sequence / View / ViewDefinition / GenericDefinition / PageLayout 系
 * RPC handler (#1144 Phase-2)。
 *
 * 旧 wsBridge.ts `_handleBrowserRequest` switch から以下 21 RPC method を分離:
 * - loadProcessFlow / saveProcessFlow / deleteProcessFlow / listProcessFlows
 * - listAllViews / listAllViewDefinitions
 * - loadSequence / saveSequence / deleteSequence
 * - loadView / saveView / deleteView
 * - loadViewDefinition / saveViewDefinition / deleteViewDefinition
 * - listAllGenericDefinitions / loadGenericDefinition / saveGenericDefinition / deleteGenericDefinition
 * - loadPageLayout / savePageLayout / deletePageLayout / listAllPageLayouts
 *
 * 機能不変 — case body は一字一句変更なし。
 */
import {
  readProcessFlow,
  writeProcessFlow,
  createEntityExclusive,
  deleteProcessFlow as deleteProcessFlowFile,
  listProcessFlows as listProcessFlowFiles,
  readSequence,
  writeSequence,
  deleteSequence as deleteSequenceFile,
  readView,
  writeView,
  deleteView as deleteViewFile,
  listAllViews,
  readViewDefinition,
  writeViewDefinition,
  deleteViewDefinition as deleteViewDefinitionFile,
  listAllViewDefinitions,
  listAllGenericDefinitions,
  readGenericDefinition,
  writeGenericDefinition,
  deleteGenericDefinition,
  readPageLayout,
  writePageLayout,
  deletePageLayoutFile,
  listAllPageLayouts,
} from "../projectStorage.js";
import type { RpcHandlerMap } from "./types.js";
import { assertSafeName, assertKind, assertEntityId } from "../security/idValidator.js";

export const processFlowHandlers: RpcHandlerMap = {
  loadProcessFlow: async ({ params, root, respond }) => {
    const { processFlowId, id } = (params ?? {}) as { processFlowId?: string; id?: string };
    const agId = assertEntityId(processFlowId ?? id, "processFlowId");
    // S-002: ID validation
    const agData = await readProcessFlow(agId, root());
    respond(agData);
  },

  saveProcessFlow: async ({ params, root, wsId, clientId, respond, bridge }) => {
    // createOnly: 新しく作るときだけ書く (同じ ID の処理フローがすでにあれば断る。作成の窓が使う #1763)
    const { processFlowId, id, data: agData, createOnly } = (params ?? {}) as { processFlowId?: string; id?: string; data: unknown; createOnly?: boolean };
    const agId = assertEntityId(processFlowId ?? id, "processFlowId");
    // S-002: ID validation
    if (createOnly === true) await createEntityExclusive("processFlow", agId, root(), () => writeProcessFlow(agId, agData, root()));
    else await writeProcessFlow(agId, agData, root());
    respond({ success: true });
    bridge.broadcast({ wsId: wsId(), event: "processFlowChanged", data: { processFlowId: agId }, excludeClientId: clientId });
  },

  deleteProcessFlow: async ({ params, root, wsId, clientId, respond, bridge }) => {
    const { processFlowId, id } = (params ?? {}) as { processFlowId?: string; id?: string };
    const agId = assertEntityId(processFlowId ?? id, "processFlowId");
    // S-002: ID validation
    await deleteProcessFlowFile(agId, root());
    respond({ success: true });
    bridge.broadcast({ wsId: wsId(), event: "processFlowChanged", data: { processFlowId: agId, deleted: true }, excludeClientId: clientId });
  },

  listProcessFlows: async ({ root, respond }) => {
    const agList = await listProcessFlowFiles(root());
    const metas = (agList as Array<{ id: string; name: string; type: string; screenId?: string; actions?: unknown[]; updatedAt: string }>).map((ag) => ({
      id: ag.id,
      name: ag.name,
      type: ag.type,
      screenId: ag.screenId,
      actionCount: ag.actions?.length ?? 0,
      updatedAt: ag.updatedAt,
    }));
    respond(metas);
  },

  /** 全処理フローを、まとめて返す (一覧画面の検査用。1 件ずつ尋ねると、件数だけ往復する) */
  loadAllProcessFlows: async ({ root, respond }) => {
    respond(await listProcessFlowFiles(root()));
  },

  listAllViews: async ({ root, respond }) => {
    const viewsData = await listAllViews(root());
    respond(viewsData);
  },

  listAllViewDefinitions: async ({ root, respond }) => {
    const viewDefinitionsData = await listAllViewDefinitions(root());
    respond(viewDefinitionsData);
  },

  // RPC "loadScreenItems" / "saveScreenItems" / "deleteScreenItems" は
  // frontend が screenItemsStore 経由で loadScreenEntity / saveScreenEntity
  // (Screen entity に embed された items を直接読み書き) に切り替えたため、
  // 全て参照 0 件 (dead) となった。saveScreenEntity 経路で screenItemsChanged
  // broadcast も継続発火されるため UI 同期に影響なし。
  // ISSUE #1147 N-6 で dispatcher から削除。

  loadSequence: async ({ params, root, respond }) => {
    const { sequenceId } = (params ?? {}) as { sequenceId: string };
    // S-002: ID validation
    assertEntityId(sequenceId, "sequenceId");
    const seqData = await readSequence(sequenceId, root());
    respond(seqData);
  },

  saveSequence: async ({ params, root, wsId, clientId, respond, bridge }) => {
    // createOnly: 新しく作るときだけ書く (同じ ID のシーケンスがすでにあれば断る。作成の窓が使う #1763)
    const { sequenceId, data, createOnly } = (params ?? {}) as { sequenceId: string; data: unknown; createOnly?: boolean };
    // S-002: ID validation
    assertEntityId(sequenceId, "sequenceId");
    if (createOnly === true) await createEntityExclusive("sequence", sequenceId, root(), () => writeSequence(sequenceId, data, root()));
    else await writeSequence(sequenceId, data, root());
    respond({ success: true });
    bridge.broadcast({ wsId: wsId(), event: "sequenceChanged", data: { sequenceId }, excludeClientId: clientId });
  },

  deleteSequence: async ({ params, root, wsId, clientId, respond, bridge }) => {
    const { sequenceId } = (params ?? {}) as { sequenceId: string };
    // S-002: ID validation
    assertEntityId(sequenceId, "sequenceId");
    await deleteSequenceFile(sequenceId, root());
    respond({ success: true });
    bridge.broadcast({ wsId: wsId(), event: "sequenceChanged", data: { sequenceId, deleted: true }, excludeClientId: clientId });
  },

  loadView: async ({ params, root, respond }) => {
    const { viewId } = (params ?? {}) as { viewId: string };
    // S-002: ID validation
    assertEntityId(viewId, "viewId");
    const data = await readView(viewId, root());
    respond(data);
  },

  saveView: async ({ params, root, wsId, clientId, respond, bridge }) => {
    // createOnly: 新しく作るときだけ書く (同じ ID のDB ビューがすでにあれば断る。作成の窓が使う #1763)
    const { viewId, data, createOnly } = (params ?? {}) as { viewId: string; data: unknown; createOnly?: boolean };
    // S-002: ID validation
    assertEntityId(viewId, "viewId");
    if (createOnly === true) await createEntityExclusive("view", viewId, root(), () => writeView(viewId, data, root()));
    else await writeView(viewId, data, root());
    respond({ success: true });
    bridge.broadcast({ wsId: wsId(), event: "viewChanged", data: { viewId }, excludeClientId: clientId });
  },

  deleteView: async ({ params, root, wsId, clientId, respond, bridge }) => {
    const { viewId } = (params ?? {}) as { viewId: string };
    // S-002: ID validation
    assertEntityId(viewId, "viewId");
    await deleteViewFile(viewId, root());
    respond({ success: true });
    bridge.broadcast({ wsId: wsId(), event: "viewChanged", data: { viewId, deleted: true }, excludeClientId: clientId });
  },

  loadViewDefinition: async ({ params, root, respond }) => {
    const { viewDefinitionId } = (params ?? {}) as { viewDefinitionId: string };
    // S-002: ID validation
    assertEntityId(viewDefinitionId, "viewDefinitionId");
    const data = await readViewDefinition(viewDefinitionId, root());
    respond(data);
  },

  saveViewDefinition: async ({ params, root, wsId, clientId, respond, bridge }) => {
    // createOnly: 新しく作るときだけ書く (同じ ID のビュー定義がすでにあれば断る。作成の窓が使う #1763)
    const { viewDefinitionId, data, createOnly } = (params ?? {}) as { viewDefinitionId: string; data: unknown; createOnly?: boolean };
    // S-002: ID validation
    assertEntityId(viewDefinitionId, "viewDefinitionId");
    if (createOnly === true) await createEntityExclusive("viewDefinition", viewDefinitionId, root(), () => writeViewDefinition(viewDefinitionId, data, root()));
    else await writeViewDefinition(viewDefinitionId, data, root());
    respond({ success: true });
    bridge.broadcast({ wsId: wsId(), event: "viewDefinitionChanged", data: { viewDefinitionId }, excludeClientId: clientId });
  },

  deleteViewDefinition: async ({ params, root, wsId, clientId, respond, bridge }) => {
    const { viewDefinitionId } = (params ?? {}) as { viewDefinitionId: string };
    // S-002: ID validation
    assertEntityId(viewDefinitionId, "viewDefinitionId");
    await deleteViewDefinitionFile(viewDefinitionId, root());
    respond({ success: true });
    bridge.broadcast({ wsId: wsId(), event: "viewDefinitionChanged", data: { viewDefinitionId, deleted: true }, excludeClientId: clientId });
  },

  listAllGenericDefinitions: async ({ params, root, respond }) => {
    const { kind } = (params ?? {}) as { kind: string };
    // S-002: kind validation
    assertKind(kind, "kind");
    const data = await listAllGenericDefinitions(root(), kind);
    respond(data);
  },

  loadGenericDefinition: async ({ params, root, respond }) => {
    const { kind, name } = (params ?? {}) as { kind: string; name: string };
    // S-002: kind / name validation
    assertKind(kind, "kind");
    assertSafeName(name, "name");
    const data = await readGenericDefinition(name, kind, root());
    respond(data);
  },

  saveGenericDefinition: async ({ params, root, wsId, clientId, respond, bridge }) => {
    const { kind, name, data } = (params ?? {}) as { kind: string; name: string; data: unknown };
    // S-002: kind / name validation
    assertKind(kind, "kind");
    assertSafeName(name, "name");
    await writeGenericDefinition(name, kind, data, root());
    respond({ success: true });
    bridge.broadcast({ wsId: wsId(), event: "genericDefinitionChanged", data: { kind, name }, excludeClientId: clientId });
  },

  deleteGenericDefinition: async ({ params, root, wsId, clientId, respond, bridge }) => {
    const { kind, name } = (params ?? {}) as { kind: string; name: string };
    // S-002: kind / name validation
    assertKind(kind, "kind");
    assertSafeName(name, "name");
    await deleteGenericDefinition(name, kind, root());
    respond({ success: true });
    bridge.broadcast({ wsId: wsId(), event: "genericDefinitionChanged", data: { kind, name, deleted: true }, excludeClientId: clientId });
  },

  loadPageLayout: async ({ params, root, respond }) => {
    const { pageLayoutId } = (params ?? {}) as { pageLayoutId: string };
    // S-002: ID validation
    assertEntityId(pageLayoutId, "pageLayoutId");
    const data = await readPageLayout(pageLayoutId, root());
    respond(data);
  },

  savePageLayout: async ({ params, root, wsId, clientId, respond, bridge }) => {
    // createOnly: 新しく作るときだけ書く (同じ ID のページレイアウトがすでにあれば断る。作成の窓が使う #1763)
    const { pageLayoutId, data, createOnly } = (params ?? {}) as { pageLayoutId: string; data: unknown; createOnly?: boolean };
    // S-002: ID validation
    assertEntityId(pageLayoutId, "pageLayoutId");
    if (createOnly === true) await createEntityExclusive("pageLayout", pageLayoutId, root(), () => writePageLayout(pageLayoutId, data, root()));
    else await writePageLayout(pageLayoutId, data, root());
    respond({ success: true });
    bridge.broadcast({ wsId: wsId(), event: "pageLayoutChanged", data: { pageLayoutId }, excludeClientId: clientId });
  },

  deletePageLayout: async ({ params, root, wsId, clientId, respond, bridge }) => {
    const { pageLayoutId } = (params ?? {}) as { pageLayoutId: string };
    // S-002: ID validation
    assertEntityId(pageLayoutId, "pageLayoutId");
    await deletePageLayoutFile(pageLayoutId, root());
    respond({ success: true });
    bridge.broadcast({ wsId: wsId(), event: "pageLayoutChanged", data: { pageLayoutId, deleted: true }, excludeClientId: clientId });
  },

  listAllPageLayouts: async ({ root, respond }) => {
    const data = await listAllPageLayouts(root());
    respond(data);
  },
};
