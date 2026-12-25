/**
 * Table / ER Layout / Screen Flow Positions 系 RPC handler (#1144 Phase-2)。
 *
 * 旧 wsBridge.ts `_handleBrowserRequest` switch から以下 9 RPC method を分離:
 * - loadTable / saveTable / deleteTable / listAllTables
 * - loadErLayout / saveErLayout
 * - loadScreenFlowPositions / saveScreenFlowPositions
 *
 * 機能不変 — case body は一字一句変更なし。
 */
import {
  readTable,
  writeTable,
  createEntityExclusive,
  deleteTable as deleteTableFile,
  listAllTables,
  readErLayout,
  writeErLayout,
  readScreenFlowPositions,
  writeScreenFlowPositions,
} from "../projectStorage.js";
import { assertEntityId } from "../security/idValidator.js";
import type { RpcHandlerMap } from "./types.js";

export const tableHandlers: RpcHandlerMap = {
  loadTable: async ({ params, root, respond }) => {
    const { tableId } = (params ?? {}) as { tableId: string };
    assertEntityId(tableId, "tableId");
    const tableData = await readTable(tableId, root());
    respond(tableData);
  },

  saveTable: async ({ params, root, wsId, clientId, respond, bridge }) => {
    // createOnly: 新しく作るときだけ書く (同じ ID のテーブルがすでにあれば断る。作成の窓が使う #1763)
    const { tableId, data, createOnly } = (params ?? {}) as { tableId: string; data: unknown; createOnly?: boolean };
    assertEntityId(tableId, "tableId");
    if (createOnly === true) await createEntityExclusive("table", tableId, root(), () => writeTable(tableId, data, root()));
    else await writeTable(tableId, data, root());
    respond({ success: true });
    bridge.broadcast({ wsId: wsId(), event: "tableChanged", data: { tableId }, excludeClientId: clientId });
  },

  deleteTable: async ({ params, root, wsId, clientId, respond, bridge }) => {
    const { tableId } = (params ?? {}) as { tableId: string };
    assertEntityId(tableId, "tableId");
    await deleteTableFile(tableId, root());
    respond({ success: true });
    bridge.broadcast({ wsId: wsId(), event: "tableChanged", data: { tableId, deleted: true }, excludeClientId: clientId });
  },

  listAllTables: async ({ root, respond }) => {
    const tablesData = await listAllTables(root());
    respond(tablesData);
  },

  loadErLayout: async ({ root, respond }) => {
    const layoutData = await readErLayout(root());
    respond(layoutData);
  },

  saveErLayout: async ({ params, root, wsId, clientId, respond, bridge }) => {
    // base: 画面がその配置を読んだときの全体 (#1831)。あれば、読んだときから変えた所だけを書く (無ければ渡した全体で置き換える)
    const { data, base } = (params ?? {}) as { data: unknown; base?: unknown };
    await writeErLayout(data, root(), base !== undefined && base !== null ? { base } : {});
    respond({ success: true });
    bridge.broadcast({ wsId: wsId(), event: "erLayoutChanged", data: {}, excludeClientId: clientId });
  },

  loadScreenFlowPositions: async ({ root, respond }) => {
    const layoutData = await readScreenFlowPositions(root());
    respond(layoutData);
  },

  saveScreenFlowPositions: async ({ params, root, wsId, clientId, respond, bridge }) => {
    // base: 画面がその配置を読んだときの全体 (#1831)。あれば、読んだときから変えた所だけを書く (無ければ渡した全体で置き換える)
    const { data, base } = (params ?? {}) as { data: unknown; base?: unknown };
    await writeScreenFlowPositions(data, root(), base !== undefined && base !== null ? { base } : {});
    respond({ success: true });
    bridge.broadcast({ wsId: wsId(), event: "screenFlowPositionsChanged", data: {}, excludeClientId: clientId });
  },
};
