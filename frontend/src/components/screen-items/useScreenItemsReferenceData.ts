/**
 * 画面項目の編集画面が参照する情報 (規約・拡張定義・ワークスペースの参照・汎用定義・処理フロー / テーブル / ビュー) を読み込むフック。
 * ScreenItemsView から #1611 で分けた (読み込みの処理は移しただけ)。
 */
import { useEffect, useState } from "react";
import { loadConventions } from "../../store/conventionsStore";
import type { ConventionsCatalog } from "../../schemas/conventionsValidator";
import { mcpBridge } from "../../mcp/mcpBridge";
import { useWorkspaceReferences } from "../../hooks/useWorkspaceReferences";
import { loadExtensionsFromBundle, type LoadedExtensions } from "../../schemas/loadExtensions";
// #1016 follow-up (2026-05-20): listProcessFlows() の return type は frontend/src/types/flow の ProcessFlowMeta
// (= ProcessFlowEntry alias)。v3 の ProcessFlowMeta (ProcessFlow.meta) とは別概念。
import type { ProcessFlowMeta } from "../../types/flow";
import { listProcessFlows } from "../../store/processFlowStore";
import { loadAllTables } from "../../store/tableStore";
import { listViews, loadView } from "../../store/viewStore";
import { listGenericDefinitions } from "../../store/genericDefinitionStore";
import type { Table, View } from "../../types/v3";
import { reportFailure } from "../../utils/failureToast";

export function useScreenItemsReferenceData(wsPath: (suffix: string) => string) {
  const [conventions, setConventions] = useState<ConventionsCatalog | null>(null);
  const [processFlows, setProcessFlows] = useState<ProcessFlowMeta[]>([]);
  const [tables, setTables] = useState<Table[]>([]);
  const [views, setViews] = useState<View[]>([]);

  // 規約カタログをロード (初回のみ)
  useEffect(() => {
    loadConventions().then(setConventions).catch((err) => reportFailure(err, "画面項目の読み込み"));
  }, []);

  // 拡張定義をロード (type 列 extensionRef 補完用、#1260 Phase 4)
  const [extensions, setExtensions] = useState<LoadedExtensions | undefined>(undefined);
  useEffect(() => {
    mcpBridge
      .getExtensions()
      .then((bundle) => setExtensions(loadExtensionsFromBundle(bundle).extensions))
      .catch(() => setExtensions(undefined));
    return mcpBridge.onExtensionsChanged(() => {
      mcpBridge
        .getExtensions(true)
        .then((bundle) => setExtensions(loadExtensionsFromBundle(bundle).extensions))
        .catch(() => setExtensions(undefined));
    });
  }, []);

  // ワークスペース全参照情報 (handlerFlowId / handlerActionId 補完用、#1260 A)
  const workspace = useWorkspaceReferences();

  // generic-definitions catalog (kind 別、dialog / message-area / options 補完用、#1303 / #1318)
  // 注意: setState のキーは resolver ctx と一致させる必要があり、prefix 名 (`messageArea`) を採用。
  // kind 値は `message-area` だが、補完 ctx は prefix-keyed (`@messageArea.<name>` を扱う resolver と整合)。
  const [genericDefinitionsByKind, setGenericDefinitionsByKind] = useState<Record<string, { name: string }[]>>({});
  useEffect(() => {
    if (!wsPath) return;
    // dialog / message-area / options の 3 kind を並列ロード (#1318: kind は kebab-case で listGenericDefinitions に渡す)
    Promise.all([
      listGenericDefinitions("dialog").catch(() => [] as { name: string }[]),
      listGenericDefinitions("message-area").catch(() => [] as { name: string }[]),
      listGenericDefinitions("options").catch(() => [] as { name: string }[]),
    ]).then(([dialogs, messageAreas, options]) => {
      setGenericDefinitionsByKind({
        dialog: dialogs.map((d) => ({ name: d.name })),
        // resolver ctx は prefix-keyed (`@messageArea.<name>` 補完)、kind=kebab/prefix=camelCase 分離
        messageArea: messageAreas.map((m) => ({ name: m.name })),
        options: options.map((o) => ({ name: o.name })),
      });
    }).catch(() => {
      // ロード失敗時は空 object (resolver が空候補返却)
      setGenericDefinitionsByKind({});
    });
  }, [wsPath]);

  // 処理フロー・テーブル・ビュー一覧をロード (binding セレクタ用、列まで含む完全形)
  useEffect(() => {
    listProcessFlows().then(setProcessFlows).catch((err) => reportFailure(err, "画面項目の読み込み"));
    (async () => {
      // 全テーブルを 1 回の問い合わせでまとめて読む (1 件ずつ尋ねない)
      setTables(await loadAllTables());
    })().catch((err) => reportFailure(err, "画面項目の読み込み"));
    (async () => {
      const viewMetas = await listViews();
      const viewsFull = (await Promise.all(viewMetas.map((m) => loadView(m.id))))
        .filter((v): v is View => v !== null);
      setViews(viewsFull);
    })().catch((err) => reportFailure(err, "画面項目の読み込み"));
  }, []);

  return { conventions, extensions, workspace, genericDefinitionsByKind, processFlows, tables, views };
}
