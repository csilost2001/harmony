/**
 * 業務部品デザイナ (画面デザイン)。
 *
 * 画面 JSON の layout (業務部品の木) と items (画面項目) を、同じ編集セッション
 * (resourceType: "screen-item") で編集・保存する。部品の配置はドラッグ & ドロップ、
 * 属性と項目定義は右パネルで編集する。
 *
 * 仕様: docs/spec/screen-layout.md
 */
import { PREVIEW_STATE_LABELS, SAMPLE_MODE_LABELS, type PreviewState, type SampleMode } from "../../utils/sampleValues";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  autoPlaceItems, designToLayout, detachComponentNode, findNode, findParent, removeNode, updateNode, walkLayout,
  type LayoutComponentDef,
} from "@harmony/shared";
import { useWorkspacePath } from "../../hooks/useWorkspacePath";
import { TemporaryIdNotice } from "../common/TemporaryIdNotice";
import { RenameEntityDialog } from "../common/RenameEntityDialog";
import { RenameEntityUndoToast } from "../common/RenameEntityUndoToast";
import { useRenameEntityUndoToast } from "../common/useRenameEntityUndoToast";
import { handleRenameSuccess } from "../../utils/handleRenameSuccess";
import { mcpBridge } from "../../mcp/mcpBridge";
import type { ScreenItemsDocument } from "../../store/screenItemsStore";
import type { ScreenEditorHost } from "../screen-editor/useScreenEditorHost";
import { loadProject } from "../../store/flowStore";
import { loadScreenEntity } from "../../store/screenStore";
import { hasLegacyDesignContent } from "../../utils/legacyDesign";
import { saveLayoutComponent, useLayoutComponents } from "../../store/layoutComponentStore";
import { extractGrapesHtml } from "../../utils/legacyDesign";
import type { Table } from "../../types/v3/table";
import type { ScreenItem } from "../../types/v3/screen-item";
import { EditorHeader } from "../common/EditorHeader";
import { htmlToSimple } from "../../screen-layout/domToSimple";
import { LayoutCanvas } from "./LayoutCanvas";
import { LayoutPalette } from "./LayoutPalette";
import { GROUPS as PALETTE_GROUPS } from "./layoutPaletteGroups";
import { QuickPickMenu, type QuickPickItem } from "../common/QuickPickMenu";
import { LAYOUT_NODE_LABELS, hasDarkColors, isHandwritten, type PreviewColorScheme } from "@harmony/shared";
import { useDesignTokens } from "./useDesignTokens";
import { LayoutInspector } from "./LayoutInspector";
import { LayoutMultiPanel } from "./LayoutMultiPanel";
import { ListContextMenu, type ContextMenuItem } from "../common/ListContextMenu";
import { applyInline, inlineIds, inlineTarget } from "./layoutInline";
import { columnPairOf, resizeColumnPair } from "./layoutResize";
import { WRAP_TYPES, canWrap, rangeSelect, sharedParentId } from "./layoutSelection";
import { RegisterComponentDialog } from "./RegisterComponentDialog";
import { ComponentManager } from "./ComponentManager";
import { ReferencesButton } from "../common/ReferencesButton";
import { useLayoutOps } from "./useLayoutOps";
import { docReplaceNode, docUpdateItem, emptyLayout, setComponentArg, type LayoutDoc } from "./layoutModel";
import "../../styles/editMode.css";
import "../../styles/screenLayout.css";
import { reportFailure } from "../../utils/failureToast";
import { firstChildId, neighborId, parentId } from "./layoutKeyboard";
import { showToast } from "../../utils/toast";
import { HelpHint } from "../help/HelpHint";
import { LoadingBlock } from "../common/LoadingBlock";
import { useJumpSelect } from "../../hooks/useJumpSelect";
import { useScreenItemsReferenceData } from "../screen-items/useScreenItemsReferenceData";
import { checkScreenItemConventionReferences } from "../../schemas/conventionsValidator";
import { useScreenDesignIssues } from "./inspector/useScreenDesignIssues";
import { useScreenLayoutIssues } from "./useScreenLayoutIssues";
import { RemoteMarkerPanel } from "../common/RemoteMarkerPanel";
import type { Marker } from "../../types/v3";
import { isScreenMarkerOrphan, markerAnchorForNode, screenMarkerAnchorChoices, unresolvedMarkerCountByNode } from "../../utils/screenMarkerAnchors";
import { usePageCommands } from "../../hooks/usePageCommands";
import { matchesBinding } from "../../utils/shortcutBindings";
import { isInsideModal } from "../../utils/modalScope";
import type { ItemsAction } from "../screen-items/ScreenItemsView";
import { fieldKeyTarget, type DetailTab, type DetailTarget } from "./inspector/inspectorModel";
import type { ScreenRefs } from "./inspector/behaviorModel";
import { notifyRemoved } from "./useLayoutOps";
import type { ScreenEditorView } from "../../store/tabStore";
import { useIsPhone } from "../../hooks/useIsPhone";

const VIEWPORTS: Array<{ key: string; label: string; icon: string; width: number }> = [
  { key: "pc", label: "PC", icon: "bi-display", width: 1200 },
  { key: "tablet", label: "タブレット", icon: "bi-tablet", width: 820 },
  { key: "phone", label: "スマートフォン", icon: "bi-phone", width: 390 },
];

export interface ScreenLayoutDesignerProps {
  /** 1 つの編集 (画面の設計のタブが持つ。#1768) */
  host: ScreenEditorHost;
  screenId: string;
  screenName?: string;
  isActive?: boolean;
  /** 頁の見出しに置く「デザイン | 表で見る」の切り替え */
  viewSwitch?: React.ReactNode;
  /** 頁の見出しの編集の操作 (どちらの表示でも同じもの) */
  editMode?: React.ReactNode;
  /** 表で見るで選んだ項目 (切り替えても選びを保つ。仕様 2.1) */
  selectedItemId?: string | null;
  onSelectItem?: (id: string | null) => void;
  /** 表示を切り替える (画面に置いていない項目への飛び先は、表で見るで開く) */
  onSwitchView?: (v: ScreenEditorView) => void;
  /** 右の詳細で開いているタブ (表示を切り替えても保つため、画面の設計が持つ。省略すると、ここで持つ) */
  detailTab?: DetailTab;
  onDetailTabChange?: (t: DetailTab) => void;
  /** 表で見るの「デザインに置く」の頼み (seq が変わるたび、その項目を置いて選ぶ。仕様 2.4) */
  placeRequest?: { itemId: string; seq: number } | null;
  /** 右の詳細の頭の項目 ID を押したとき (表で見るの ID の欄へ移る。仕様 2.6) */
  onEditItemId?: (itemId: string) => void;
  /** 表で見るの窓を使う操作 (Ctrl+K から。表で見るに移って開く) */
  onItemsAction?: (a: ItemsAction) => void;
}

/** 紙面の見え方の確かめのメニュー (設計には保存しない設定)。使っている設定の数を札に出す。外を押す・Esc で閉じる */
function ViewOptionsMenu({ active, children }: { active: number; children: React.ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (e: Event) => {
      const d = ref.current;
      if (!d?.open) return;
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !d.contains(e.target as Node)) d.open = false;
    };
    document.addEventListener("pointerdown", close, true);
    document.addEventListener("keydown", close, true);
    return () => { document.removeEventListener("pointerdown", close, true); document.removeEventListener("keydown", close, true); };
  }, []);
  return (
    <details className="sld-view-menu" ref={ref} data-testid="layout-view-menu">
      <summary className={`sld-toggle${active ? " active" : ""}`} title="紙面の見え方を確かめる (設計情報・寸法・サンプル値・画面の状態。設計には保存されません)" data-testid="layout-view-menu-toggle">
        <i className="bi bi-eye" aria-hidden="true" /> 表示{active ? <span className="sld-view-menu-count">{active}</span> : null} <i className="bi bi-chevron-down" aria-hidden="true" />
      </summary>
      <div className="sld-view-menu-panel" role="group" aria-label="紙面の見え方">{children}</div>
    </details>
  );
}

/** 旧形式 (廃止した GrapesJS / Puck) のデザインの有無。自動変換の案内に使う */
function useLegacyDesign(screenId: string, enabled: boolean): { hasLegacyDesign: boolean; legacyKind: "grapesjs" | "puck" } {
  const [state, setState] = useState<{ hasLegacyDesign: boolean; legacyKind: "grapesjs" | "puck" }>({ hasLegacyDesign: false, legacyKind: "grapesjs" });
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    (async () => {
      const entity = await loadScreenEntity(screenId).catch(() => null);
      if (!entity || entity.layout || !entity.design) return;
      if (entity.design.editorKind === "puck") {
        if (alive) setState({ hasLegacyDesign: true, legacyKind: "puck" });
        return;
      }
      // design 参照があっても中身 (HTML) が空なら旧形式とはみなさない (新規作成した画面は参照だけを持つ)
      const d = await mcpBridge.request("loadScreen", { screenId }).catch(() => null);
      if (alive) setState({ hasLegacyDesign: hasLegacyDesignContent(d), legacyKind: "grapesjs" });
    })().catch(() => undefined);
    return () => { alive = false; };
  }, [screenId, enabled]);
  return state;
}

export function ScreenLayoutDesigner({ host, screenId, screenName, isActive = true, viewSwitch, editMode, selectedItemId, onSelectItem, onSwitchView, detailTab: outerTab, onDetailTabChange, placeRequest, onEditItemId, onItemsAction }: ScreenLayoutDesignerProps) {
  const navigate = useNavigate();
  const { wsPath, wsId } = useWorkspacePath();
  // 仮の ID の案内から開く ID 変更 (#1763)
  const [showRename, setShowRename] = useState(false);
  const [renameUndoToast, setRenameUndoToast] = useRenameEntityUndoToast("screen", screenId ?? "", wsId);
  // 編集セッション・文書・下書き・保存は、画面の設計のタブの 1 つの編集 (host) が持つ (#1768)
  const {
    mode, actions, doc, isDirty, commit, reload, editable,
    updateWithDraft, updateSilentWithDraft,
  } = host;

  // ── 周辺データ ─────────────────────────────────────────────────────────
  const [screens, setScreens] = useState<Array<{ id: string; name: string; path?: string }>>([]);
  const { components } = useLayoutComponents();
  useEffect(() => {
    let alive = true;
    loadProject().then((p) => { if (alive) setScreens(p.screens.map((s) => ({ id: s.id as string, name: s.name as string, path: (s as { path?: string }).path }))); }).catch(() => undefined);
    return () => { alive = false; };
  }, [screenId]);
  // 右の詳細が使う参照 (テーブル・ビュー・処理フローとアクション・規約・汎用定義)。テーブルは左の「テーブル」も使う (1 回の問い合わせでまとめて)
  const refData = useScreenItemsReferenceData(wsPath);
  const tables = refData.tables as Table[];
  const refs = useMemo<ScreenRefs>(() => ({ workspace: refData.workspace, conventions: refData.conventions, genericDefinitionsByKind: refData.genericDefinitionsByKind, screens }), [refData.workspace, refData.conventions, refData.genericDefinitionsByKind, screens]);
  const title = screenName ?? screens.find((s) => s.id === screenId)?.name ?? screenId;

  // ── 表示設定 ───────────────────────────────────────────────────────────
  // 選択: 末尾が「主の選択」(右パネルに詳細を出す部品)。2 つ以上あれば複数選択 (一括の操作)
  // 旧デザインからの変換・新規作成・独自部品の登録の結果の知らせ (下の処理が使うので、先に宣言する)
  const [converting, setConverting] = useState(false);
  const [convertMessage, setConvertMessage] = useState<string | null>(null);
  const [selection, setSelection] = useState<string[]>([]);
  const setSelectedId = useCallback((id: string | null) => setSelection(id ? [id] : []), []);
  const [editingId, setEditingId] = useState<string | null>(null);
  // 右の詳細: 開いているタブ (部品を選び替えても保つ)・「動き」で開いているイベント・欄へ移る頼み (#1768 仕様 2.2)
  const [ownTab, setOwnTab] = useState<DetailTab>("look");
  const detailTab = outerTab ?? ownTab;
  const setDetailTab = onDetailTabChange ?? setOwnTab;
  const [openEvent, setOpenEvent] = useState<number | null>(null);
  const [focus, setFocus] = useState<{ field: string; seq: number } | null>(null);
  const goTarget = useCallback((t: DetailTarget) => {
    setDetailTab(t.tab);
    if (t.eventIndex !== undefined) setOpenEvent(t.eventIndex);
    if (t.field) setFocus((f) => ({ field: t.field!, seq: (f?.seq ?? 0) + 1 }));
  }, [setDetailTab]);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const [viewport, setViewport] = useState(VIEWPORTS[0]);
  const [density, setDensity] = useState<"standard" | "compact">("standard");
  const [showNotes, setShowNotes] = useState(false);
  // 紙面に流し込むサンプル値と、確かめる画面の状態 (続編 第 8 弾 #141 #142)。保存せず、開くたびに「なし」「通常」
  const [showMeasures, setShowMeasures] = useState(false);
  const [sampleMode, setSampleMode] = useState<SampleMode>("off");
  const [previewState, setPreviewState] = useState<PreviewState>("normal");
  // 見た目の決めごと (汎用定義 design-tokens。#1859) と、紙面の配色 (明るい / 暗い。保存せず、開くたびに明るい)
  const designTokens = useDesignTokens();
  const [colorScheme, setColorScheme] = useState<PreviewColorScheme>("light");
  const canDark = hasDarkColors(designTokens.def);

  // ── 更新 (下書きの送りは 1 つの編集の host が持つ) ─────────────────────────
  const apply = useCallback((fn: (d: LayoutDoc) => LayoutDoc, commitNow = true) => {
    if (!editable) return;
    const mutate = (draft: ScreenItemsDocument) => {
      const next = fn({ items: draft.items, layout: draft.layout, ...(draft.stream ? { stream: draft.stream } : {}) });
      draft.items = next.items;
      if (next.layout) draft.layout = next.layout; else delete draft.layout;
      if (next.stream !== undefined && next.stream !== draft.stream) draft.stream = next.stream as typeof draft.stream;
    };
    if (commitNow) updateWithDraft(mutate); else updateSilentWithDraft(mutate);
  }, [editable, updateWithDraft, updateSilentWithDraft]);

  const layout = doc?.layout;
  const nodes = useMemo(() => layout?.nodes ?? [], [layout]);
  const docItems = doc?.items;
  const items = useMemo(() => docItems ?? [], [docItems]);
  // 要確認の「直す」: 部品を選ぶ (表示だけ。常に置いておくタブのうち、見えているものだけ。#1767)
  // 項目への飛び先 (`#item=<項目 ID>/<欄のキー>`) は、その項目を参照する部品のうち見た目の順で最初の部品を選び、欄のあるタブを開く (仕様 2.7.1・2.7.3)。
  // 欄に印を付けるのは画面全体の仕組み (DeepLinkControl が右の詳細の欄を探す)。画面に置いていない項目は、表で見るで開く (行の欄にあれば印)
  useJumpSelect(["node", "item"], isActive && screenId ? `/screen/design/${screenId}` : undefined, (l) => {
    if (!doc) return false;
    let nodeId: string | null = null;
    if (l.kind === "node") { if (!findNode(nodes, l.id)) return false; nodeId = l.id; }
    else {
      walkLayout(nodes, (n) => { if (!nodeId && n.itemRef === l.id) nodeId = n.id; });
      if (!nodeId) {
        if (!items.some((i) => i.id === l.id)) return false;
        onSwitchView?.("items");
        return;
      }
    }
    setSelectedId(nodeId);
    const t = fieldKeyTarget(l.field);
    if (t) { setDetailTab(t.tab); if (t.eventIndex !== undefined) setOpenEvent(t.eventIndex); }
  });
  // 削除・取り消しで消えた部品の選択は自動的に外れる
  const liveSelection = useMemo(() => selection.filter((id) => !!findNode(nodes, id)), [selection, nodes]);
  const selectedId = liveSelection.length ? liveSelection[liveSelection.length - 1] : null;
  const selectedSet = useMemo(() => new Set(liveSelection), [liveSelection]);
  const selected = selectedId ? findNode(nodes, selectedId) : null;
  // 表で見るで選んでいた項目を、開いたときに選ぶ (その項目を参照する部品のうち、見た目の順で最初の部品。仕様 2.1)。
  // そのあとは、選んだ部品の項目を 1 つの編集に知らせる (表で見るへ移ったときに、その行を選ぶため)
  const restoreItemRef = useRef<string | null | undefined>(selectedItemId);
  useEffect(() => {
    const want = restoreItemRef.current;
    if (want === undefined) return;
    if (!want) { restoreItemRef.current = undefined; return; }
    if (!nodes.length) return;
    let first: string | null = null;
    walkLayout(nodes, (n) => { if (!first && n.itemRef === want) first = n.id; });
    restoreItemRef.current = undefined;
    if (first) setSelection([first]);
  }, [nodes]);
  const selectedItemRef = selected?.itemRef ?? null;
  useEffect(() => {
    if (restoreItemRef.current !== undefined) return;
    onSelectItem?.(selectedItemRef);
  }, [selectedItemRef, onSelectItem]);
  const issues = useScreenLayoutIssues(doc, items, components, screens, screenId);
  // 設計の点検 (designer__check_design と同じ) のうち、この画面の分。編集中の中身で点検する (右の詳細の「チェック」)
  const designCheck = useScreenDesignIssues(screenId, doc, isActive && !!doc?.layout);
  const convIssues = useMemo(() => (doc && refData.conventions ? checkScreenItemConventionReferences(doc, refData.conventions) : []), [doc, refData.conventions]);
  const issuesByNode = useMemo(() => {
    const m = new Map<string, "error" | "warning">();
    for (const i of issues) if (i.nodeId && i.severity !== "info" && m.get(i.nodeId) !== "error") m.set(i.nodeId, i.severity as "error" | "warning");
    return m;
  }, [issues]);

  const {
    multi, wrapSelected, insertionPoint, addNode, addComponent, placeItem, addColumnItem, handleDrop,
    deleteSelected, duplicateSelected, moveSelected, outdentSelected, indentSelected, renameNode, addChild,
  } = useLayoutOps({ apply, nodes, items, tables, components, selectedId, setSelectedId, selectedIds: liveSelection, setSelection,
    // 消した部品だけが使っていた項目も消える。黙って消さず、数と「元に戻す」を知らせる (#1768 X-11)
    onRemoved: (r) => notifyRemoved(r, host.undo) });
  void insertionPoint;

  /** 紙面のクリック: Ctrl / Cmd = 選択に入れる・外す、Shift = 範囲 */
  const handleSelect = useCallback((id: string | null, mod?: "toggle" | "range") => {
    if (!id) { setSelection([]); return; }
    if (mod === "toggle") setSelection((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
    else if (mod === "range" && selectedId) setSelection([...rangeSelect(nodes, selectedId, id).filter((x) => x !== id), id]);
    else setSelection([id]);
  }, [nodes, selectedId]);

  // ── 文言をその場で直す (ダブルクリック / F2) ──────────────────────────────
  const startInline = useCallback((id: string) => {
    if (!editable) return;
    const n = findNode(nodes, id);
    if (!n || !inlineTarget(n, n.itemRef ? items.find((i) => i.id === n.itemRef) : undefined)) return;
    setSelectedId(id);
    setEditingId(id);
  }, [editable, nodes, items, setSelectedId]);
  const commitInline = useCallback((id: string, value: string, move: -1 | 0 | 1 = 0) => {
    const n = findNode(nodes, id);
    const before = n ? inlineTarget(n, n.itemRef ? items.find((i) => i.id === n.itemRef) : undefined)?.value : undefined;
    if (before !== undefined && before !== value) apply((d) => applyInline(d, id, value));
    if (move === 0) { setEditingId(null); return; }
    const order = inlineIds(nodes, items);
    const next = order[order.indexOf(id) + move];
    if (next) { setSelectedId(next); setEditingId(next); } else setEditingId(null);
  }, [nodes, items, apply, setSelectedId]);

  // ── 段の幅を、境界のドラッグ・キーで変える ──────────────────────────────
  const resizeColumns = useCallback((leftId: string, rightId: string, leftSpan: number, rightSpan: number, final: boolean) => {
    apply((d) => ({
      ...d,
      layout: { version: 1, nodes: updateNode(updateNode(d.layout?.nodes ?? [], leftId, (n) => ({ ...n, props: { ...(n.props ?? {}), span: leftSpan } })), rightId, (n) => ({ ...n, props: { ...(n.props ?? {}), span: rightSpan } })) },
    }), false);
    if (final) commit();
  }, [apply, commit]);

  // ── 独自部品 ───────────────────────────────────────────────────────────
  const [registering, setRegistering] = useState(false);
  const [managing, setManaging] = useState<{ editId?: string } | null>(null);
  // 部品を追加するメニュー (/ または Insert。種類を打ち込んで選ぶ)
  const [showPartMenu, setShowPartMenu] = useState(false);

  const registerSelected = useCallback(async (def: LayoutComponentDef, args: Record<string, string>) => {
    if (!selectedId) return;
    await saveLayoutComponent(def);
    // 登録した部品の位置に、参照部品を置く (元の部品の ID を引き継ぐので選択も保たれる)
    apply((d) => {
      const ref = { id: selectedId, type: "component" as const, componentRef: def.id, ...(Object.keys(args).length ? { args } : {}) };
      return docReplaceNode(d, selectedId, [ref]);
    });
    setRegistering(false);
    setConvertMessage(`独自部品「${def.label}」を登録し、この部品を置き換えました。他の画面でも左の「独自部品」から使えます。`);
  }, [selectedId, apply]);

  // 表で見るの「デザインに置く」: 今の左の「未配置」のクリックと同じ置き方で置き、その部品を選ぶ (仕様 2.4)。1 つの頼みに 1 回だけ
  const placedSeq = useRef<number | null>(null);
  useEffect(() => {
    if (!placeRequest || placedSeq.current === placeRequest.seq || !doc?.layout || !editable) return;
    placedSeq.current = placeRequest.seq;
    let already = false;
    walkLayout(nodes, (n) => { if (n.itemRef === placeRequest.itemId) already = true; });
    if (!already) placeItem(placeRequest.itemId);
  }, [placeRequest, doc?.layout, editable, nodes, placeItem]);

  const autoPlaceUnplaced = useCallback(() => {
    if (!doc?.layout) return;
    const count = autoPlaceItems(doc.layout, doc.items as never, components).placements.length;
    if (count === 0) return;
    apply((d) => (d.layout ? { ...d, layout: autoPlaceItems(d.layout, d.items as never, components).layout } : d));
    setConvertMessage(`未配置の項目 ${count} 件を配置しました。紙面や左の「構成」で位置を確認し、必要なら動かしてください。`);
  }, [doc, components, apply]);

  const detachSelected = useCallback(() => {
    if (!selected || selected.type !== "component") return;
    // 手書きの部品は展開しない (仮の見た目が本物の部品として残り、手書きとのつながりが切れるため。#1659)
    if (isHandwritten(components.find((c) => c.id === selected.componentRef))) return;
    apply((d) => {
      const rest = removeNode(d.layout?.nodes ?? [], selected.id).nodes;
      return docReplaceNode(d, selected.id, detachComponentNode(selected, components, rest));
    });
    setSelectedId(null);
  }, [selected, components, apply, setSelectedId]);

  // ── キーボード ─────────────────────────────────────────────────────────
  useEffect(() => {
    if (!isActive) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      if (e.key === "Escape") { setSelection([]); return; }
      // F2: 選んでいる部品の文言を、その場で直す
      if (e.key === "F2" && selectedId && editable) { e.preventDefault(); startInline(selectedId); return; }
      // Shift+F10 / メニューキー: 右クリックのメニュー (選んでいる部品の位置に)
      if (selectedId && ((e.shiftKey && e.key === "F10") || e.key === "ContextMenu")) {
        e.preventDefault();
        const r = document.querySelector(`[data-node-id="${CSS.escape(selectedId)}"]`)?.getBoundingClientRect();
        setMenuAt({ x: (r?.left ?? 200) + 12, y: (r?.top ?? 200) + 12 });
        return;
      }
      // Ctrl+A: 選んでいる部品と同じ入れ物の中の部品を、すべて選ぶ
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "a" && selectedId && !(t && t.closest('[role="listbox"], [role="menu"], dialog, [aria-modal="true"]'))) {
        e.preventDefault();
        const pos = findParent(nodes, selectedId);
        const sibs = pos ? (pos.parent ? pos.parent.children ?? [] : nodes) : [];
        setSelection([...sibs.map((n) => n.id).filter((x) => x !== selectedId), selectedId]);
        return;
      }
      // Shift+↑↓: 選択を、見た目の順の前後へ広げる
      if (selectedId && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown") && !(t && t.closest('[role="tab"], [role="listbox"], [role="combobox"], [role="menu"], dialog, [aria-modal="true"]'))) {
        const to = neighborId(nodes, selectedId, e.key === "ArrowUp" ? -1 : 1);
        if (to) { e.preventDefault(); setSelection((s) => [...s.filter((x) => x !== to), to]); }
        return;
      }
      // Alt+Shift+←→: 選んでいる段の幅を、隣の段とのあいだで 1 つぶん動かす
      if (editable && selectedId && e.altKey && e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        e.preventDefault();
        const pair = columnPairOf(nodes, selectedId);
        const r = resizeColumnPair(nodes, selectedId, e.key === "ArrowRight" ? 1 : -1);
        if (!pair || !r) showToast("段の幅は、段 (右に次の段があるもの) を選んで動かせます", "info");
        else if (r.leftSpan !== pair.baseLeft) resizeColumns(r.leftId, r.rightId, r.leftSpan, r.rightSpan, true);
        return;
      }
      // / または Insert: 部品を追加するメニュー (選んでいる部品の後ろに追加する。パレットのクリックと同じ)
      if (editable && (e.key === "/" || e.key === "Insert") && !e.ctrlKey && !e.metaKey && !e.altKey && !(t && t.closest('[aria-modal="true"]'))) {
        e.preventDefault();
        setShowPartMenu(true);
        return;
      }
      // 部品の木の中の移動: ↑↓ = 前後の部品、← = 親、→ = 最初の子 (閲覧のみでも使える)
      if (selectedId && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && !(t && t.closest('[role="tab"], [role="listbox"], [role="combobox"], [role="menu"], dialog, [aria-modal="true"]'))) {
        const to = e.key === "ArrowUp" ? neighborId(nodes, selectedId, -1)
          : e.key === "ArrowDown" ? neighborId(nodes, selectedId, 1)
          : e.key === "ArrowLeft" ? parentId(nodes, selectedId)
          : e.key === "ArrowRight" ? firstChildId(nodes, selectedId)
          : null;
        if (to) {
          e.preventDefault();
          setSelectedId(to);
          requestAnimationFrame(() => document.querySelector(`[data-node-id="${CSS.escape(to)}"]`)?.scrollIntoView({ block: "nearest" }));
          return;
        }
      }
      if (!editable || !selectedId) return;
      if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); deleteSelected(); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d") { e.preventDefault(); duplicateSelected(); }
      else if (e.altKey && e.key === "ArrowUp") { e.preventDefault(); moveSelected(-1); }
      else if (e.altKey && e.key === "ArrowDown") { e.preventDefault(); moveSelected(1); }
      else if (e.altKey && e.key === "ArrowLeft") { e.preventDefault(); if (!outdentSelected()) showToast("これ以上、外へは出せません (最上位、または外に置けない部品です)", "info"); }
      else if (e.altKey && e.key === "ArrowRight") { e.preventDefault(); if (!indentSelected()) showToast("直前の部品の中へは入れられません (直前に、この部品を置ける入れ物がありません)", "info"); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isActive, editable, selectedId, nodes, deleteSelected, duplicateSelected, moveSelected, outdentSelected, indentSelected, startInline, resizeColumns, setSelectedId]);

  // ── 右クリック / Shift+F10 のメニュー ─────────────────────────────────
  const menuItems = useMemo<ContextMenuItem[]>(() => {
    const ids = multi.length > 1 ? multi : selectedId ? [selectedId] : [];
    const many = ids.length > 1;
    const single = !many && selected ? selected : null;
    const ro = editable ? undefined : "閲覧のみのため、変更できません";
    const items: ContextMenuItem[] = [];
    if (single && inlineTarget(single, single.itemRef ? docItems?.find((i) => i.id === single.itemRef) : undefined)) {
      items.push({ key: "inline", label: "文言を直す", icon: "bi-pencil", shortcut: "F2", disabled: !editable, disabledReason: ro, onClick: () => { setMenuAt(null); (() => startInline(single.id))(); } });
    }
    items.push(
      { key: "dup", label: many ? `${ids.length} 件を複製` : "複製", icon: "bi-copy", shortcut: "Ctrl+D", disabled: !editable, disabledReason: ro, onClick: () => { setMenuAt(null); duplicateSelected(); } },
      { key: "up", label: "前へ", icon: "bi-arrow-up", shortcut: "Alt+↑", disabled: !editable || (many && !sharedParentId(nodes, ids).ok), disabledReason: ro ?? "違う入れ物の部品が混ざっています", onClick: () => { setMenuAt(null); (() => moveSelected(-1))(); } },
      { key: "down", label: "後ろへ", icon: "bi-arrow-down", shortcut: "Alt+↓", disabled: !editable || (many && !sharedParentId(nodes, ids).ok), disabledReason: ro ?? "違う入れ物の部品が混ざっています", onClick: () => { setMenuAt(null); (() => moveSelected(1))(); } },
    );
    if (!many) {
      items.push(
        { key: "out", label: "親の外へ出す", icon: "bi-box-arrow-in-left", shortcut: "Alt+←", disabled: !editable, disabledReason: ro, onClick: () => { setMenuAt(null); (() => { if (!outdentSelected()) showToast("これ以上、外へは出せません (最上位、または外に置けない部品です)", "info"); })(); } },
        { key: "in", label: "直前の部品の中へ入れる", icon: "bi-box-arrow-in-right", shortcut: "Alt+→", disabled: !editable, disabledReason: ro, onClick: () => { setMenuAt(null); (() => { if (!indentSelected()) showToast("直前の部品の中へは入れられません (直前に、この部品を置ける入れ物がありません)", "info"); })(); } },
      );
    }
    items.push({ key: "sep1", separator: true });
    for (const w of WRAP_TYPES) {
      const ok = canWrap(nodes, ids, w.type);
      items.push({ key: `wrap-${w.type}`, label: `${w.label}で包む`, icon: "bi-box", disabled: !editable || !ok, disabledReason: ro ?? "この組み合わせは、その入れ物で包めません", onClick: () => { setMenuAt(null); (() => { wrapSelected(w.type); })(); } });
    }
    if (single && single.type !== "component") {
      items.push({ key: "register", label: "独自部品として登録…", icon: "bi-puzzle", disabled: !editable, disabledReason: ro, onClick: () => { setMenuAt(null); (() => setRegistering(true))(); } });
    }
    if (single?.type === "component") {
      items.push({ key: "detach", label: "展開して通常の部品に戻す", icon: "bi-box-arrow-up-right", disabled: !editable, disabledReason: ro, onClick: () => { setMenuAt(null); detachSelected(); } });
    }
    items.push({ key: "sep2", separator: true },
      { key: "detach-only", label: many ? `${ids.length} 件の部品だけ外す (項目は残す)` : "部品だけ外す (項目は残す)", icon: "bi-box-arrow-up", disabled: !editable, disabledReason: ro, onClick: () => { setMenuAt(null); deleteSelected(true); } },
      { key: "del", label: many ? `${ids.length} 件を削除` : "削除", icon: "bi-trash", shortcut: "Delete", danger: true, disabled: !editable, disabledReason: ro, onClick: () => { setMenuAt(null); deleteSelected(); } });
    return items;
  }, [multi, selectedId, selected, editable, docItems, nodes, startInline, duplicateSelected, moveSelected, outdentSelected, indentSelected, wrapSelected, detachSelected, deleteSelected]);

  // 部品を追加するメニューの候補 (標準の部品 + プロジェクト独自の部品)
  const partMenuItems = useMemo<QuickPickItem[]>(() => [
    ...PALETTE_GROUPS.flatMap((g) => g.types.map((t) => ({ value: `type:${t.type}`, label: LAYOUT_NODE_LABELS[t.type] ?? t.type, hint: `${g.title} ・ ${t.hint}`, icon: `bi ${t.icon}` }))),
    ...components.map((c) => ({ value: `component:${c.id}`, label: c.label, hint: c.category ? `独自部品 ・ ${c.category}` : "独自部品", icon: "bi bi-puzzle" })),
  ], [components]);
  const pickPart = (value: string) => {
    setShowPartMenu(false);
    if (value.startsWith("component:")) addComponent(value.slice("component:".length));
    else addNode(value.slice("type:".length) as Parameters<typeof addNode>[0]);
  };

  // ── 旧デザインからの変換 / 新規作成 ───────────────────────────────────
  const ensureEditing = useCallback(async (): Promise<boolean> => {
    if (mode.kind === "editing") return true;
    await actions.startEditing();
    return true;
  }, [mode.kind, actions]);

  // 依頼の中身は ref に、合図 (何回目の依頼か) だけを状態に持つ (適用したあとで状態を戻す必要が無い)
  const pendingInitRef = useRef<null | { kind: "empty" } | { kind: "convert"; html: string }>(null);
  const [pendingInitTick, setPendingInitTick] = useState(0);
  const setPendingInit = useCallback((v: { kind: "empty" } | { kind: "convert"; html: string }) => { pendingInitRef.current = v; setPendingInitTick((n) => n + 1); }, []);
  // 編集モードに入ってから初期レイアウトを適用する (startEditing は非同期に mode を切り替えるため)
  useEffect(() => {
    const pendingInit = pendingInitRef.current;
    if (!pendingInit || !editable || !doc) return;
    pendingInitRef.current = null;
    if (pendingInit.kind === "empty") {
      apply((d) => ({ ...d, layout: emptyLayout(title) }));
      setConvertMessage("空のレイアウトを作りました。左の「部品」からドラッグして画面を組み立ててください。");
    } else {
      const screensByPath: Record<string, string> = Object.fromEntries(screens.filter((s) => s.path).map((s) => [s.path as string, s.id]));
      const res = designToLayout(htmlToSimple(pendingInit.html), doc.items, { screenIdByPath: screensByPath, screenId });
      apply((d) => ({ items: [...d.items, ...(res.newItems as unknown as ScreenItem[])], layout: res.layout }));
      setConvertMessage(`旧デザインから変換しました: 部品 ${res.stats.nodes} / 項目 ${res.stats.fields} / 一覧 ${res.stats.tables} / ボタン ${res.stats.buttons}${res.stats.html ? ` / 自由 HTML ${res.stats.html} (要置き換え)` : ""}。内容を確認して保存してください。`);
    }
  }, [pendingInitTick, editable, doc, apply, title, screenId, screens]);

  const startEmpty = useCallback(async () => {
    await ensureEditing();
    setPendingInit({ kind: "empty" });
  }, [ensureEditing, setPendingInit]);

  const startConvert = useCallback(async () => {
    setConverting(true);
    try {
      const design = await mcpBridge.request("loadScreen", { screenId });
      const html = extractGrapesHtml(design);
      if (!html) { setConvertMessage("旧デザインが見つかりませんでした。空の画面から作成してください。"); return; }
      await ensureEditing();
      setPendingInit({ kind: "convert", html });
    } catch (e) {
      setConvertMessage(`旧デザインを読み込めませんでした: ${(e as Error).message}`);
    } finally {
      setConverting(false);
    }
  }, [screenId, ensureEditing, setConverting, setConvertMessage, setPendingInit]);

  const hasLayout = !!doc?.layout;
  const phone = useIsPhone();
  const { hasLegacyDesign, legacyKind } = useLegacyDesign(screenId, !!doc && !doc.layout);
  const screenNameById = useMemo(() => new Map(screens.map((s) => [s.id, s.name])), [screens]);
  const counts = useMemo(() => { let n = 0; walkLayout(nodes, () => { n++; }); return n; }, [nodes]);

  // マーカー (AI への指示・質問) の追加欄への位置の指定 (選んでいる部品の項目。項目に結んでいない部品は部品そのもの。#1853)。Ctrl+Alt+M と Ctrl+K「AI に頼む」(7 章 A-18・A-19)
  const [markerAnchor, setMarkerAnchor] = useState("");
  const [markerFocus, setMarkerFocus] = useState(0);
  const openMarkers = useCallback(() => {
    setMarkerAnchor(markerAnchorForNode(selected));
    setMarkerFocus((n) => n + 1);
  }, [selected]);
  // マーカーの場所の候補 (画面項目と、項目に結んでいない部品) と、紙面の部品に出す未解決の数 (#1853)
  const markerChoices = useMemo(() => screenMarkerAnchorChoices(doc), [doc]);
  const [screenMarkers, setScreenMarkers] = useState<readonly Marker[]>([]);
  const markerCountByNode = useMemo(() => unresolvedMarkerCountByNode(screenMarkers, nodes), [screenMarkers, nodes]);
  useEffect(() => {
    if (!isActive) return;
    const onKey = (e: KeyboardEvent) => {
      if (matchesBinding(e, "addMarker") && !isInsideModal(e.target as HTMLElement | null)) { e.preventDefault(); openMarkers(); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [isActive, openMarkers]);
  // Ctrl+K の頁の操作 (表で見ると同じ名前。7 章 A-19〜A-23)。画面項目を追加は「項目」の部品を足し、窓を使う操作は表で見るで開く
  usePageCommands(`screen-design:${screenId}:markers`, !isActive ? [] : [
    { id: "marker-add", label: "AI に頼む (選んだ項目・カラムへのマーカーを追加)", keywords: ["まーかー", "marker", "ai", "しじ", "ついか", "注釈", "指示"], icon: "bi-megaphone", hint: "Ctrl+Alt+M", run: openMarkers },
  ]);
  usePageCommands(`screen-design:${screenId}`, !editable || !isActive || !hasLayout ? [] : [
    { id: "item-add", label: "画面項目を追加", keywords: ["こうもく", "item", "add", "ついか", "追加"], icon: "bi-plus-lg", run: () => addNode("field") },
    { id: "item-from-table", label: "テーブルから画面項目を作る", keywords: ["てーぶる", "table", "からむ", "一括"], icon: "bi-table", run: () => onItemsAction?.("fromTable") },
    { id: "item-paste", label: "表 (Excel) から貼り付けて画面項目を追加", keywords: ["ぺーすと", "paste", "excel", "えくせる", "貼り付け"], icon: "bi-clipboard-data", run: () => onItemsAction?.("paste") },
    { id: "item-messages", label: "エラーメッセージの下書きを入れる", keywords: ["めっせーじ", "message", "えらー", "検証", "下書き"], icon: "bi-chat-text", run: () => onItemsAction?.("messages") },
  ]);

  return (
    <div className={`sld-root${editable ? "" : " readonly-mode"}`} data-testid="screen-layout-designer">
      <EditorHeader
        crumbOf="design"
        editMode={editMode}
        title={<span className="fw-semibold">{title}<HelpHint topic="layout.overview" /></span>}
        // 「デザイン | 表で見る」は、紙面の道具がある (配置のある画面の) ときは道具の頭に置く (題の横に置くと、狭い幅で紙面の道具が重なって押せない)
        leftTools={hasLayout && !phone ? undefined : viewSwitch}
        undoRedo={{ onUndo: host.undo, onRedo: host.redo, canUndo: host.canUndo, canRedo: host.canRedo, history: host.history, present: doc, onJump: host.jumpTo }}
        // スマホの幅では、紙面の道具 (表示幅・密度・表示) を出さない (図を見て印を付けるだけ。#1858)
        centerTools={hasLayout && !phone ? (
          <div className="sld-toolbar">
            {viewSwitch}
            <div className="sld-segmented" role="group" aria-label="表示幅">
              {VIEWPORTS.map((v) => (
                <button key={v.key} type="button" className={viewport.key === v.key ? "active" : ""} title={`${v.label} (${v.width}px)`} onClick={() => setViewport(v)} data-testid={`layout-viewport-${v.key}`}>
                  <i className={`bi ${v.icon}`} />
                </button>
              ))}
            </div>
            <div className="sld-segmented" role="group" aria-label="密度">
              <button type="button" className={density === "standard" ? "active" : ""} onClick={() => setDensity("standard")}>標準</button>
              <button type="button" className={density === "compact" ? "active" : ""} onClick={() => setDensity("compact")}>詰める</button>
            </div>
            {/* 紙面の見え方の確かめ (設計情報・寸法・サンプル値・画面の状態) は 1 つの「表示」にまとめる (見出しを 1366px で 2 行までにする。#1768) */}
            <ViewOptionsMenu active={(showNotes ? 1 : 0) + (showMeasures ? 1 : 0) + (sampleMode !== "off" ? 1 : 0) + (previewState !== "normal" ? 1 : 0) + (colorScheme === "dark" && canDark ? 1 : 0)}>
              <button type="button" className={`sld-toggle${showNotes ? " active" : ""}`} onClick={() => setShowNotes((v) => !v)} title="項目 ID・型・桁数を表示" data-testid="layout-toggle-notes">
                <i className="bi bi-tags" /> 設計情報
              </button>
              <button type="button" className={`sld-toggle${showMeasures ? " active" : ""}`} onClick={() => setShowMeasures((v) => !v)} title="選んだ部品の寸法と、まわりとのすき間 (px) を表示" aria-pressed={showMeasures} data-testid="layout-toggle-measures">
                <i className="bi bi-rulers" /> 寸法
              </button>
              <label className="sld-select" title="項目にサンプル値を流し込んで、長い値・桁数いっぱい・空のときの崩れを確かめます (設計には保存されません)">
                <i className="bi bi-input-cursor-text" aria-hidden="true" />
                <select value={sampleMode} onChange={(e) => setSampleMode(e.target.value as SampleMode)} aria-label="サンプル値" data-testid="layout-sample-mode">
                  {(Object.keys(SAMPLE_MODE_LABELS) as SampleMode[]).map((m) => <option key={m} value={m}>サンプル: {SAMPLE_MODE_LABELS[m]}</option>)}
                </select>
              </label>
              <label className="sld-select" title="画面の状態 (データなし・読み込み中・エラー) の見た目を確かめます (設計には保存されません)">
                <i className="bi bi-hourglass-split" aria-hidden="true" />
                <select value={previewState} onChange={(e) => setPreviewState(e.target.value as PreviewState)} aria-label="画面の状態" data-testid="layout-preview-state">
                  {(Object.keys(PREVIEW_STATE_LABELS) as PreviewState[]).map((m) => <option key={m} value={m}>状態: {PREVIEW_STATE_LABELS[m]}</option>)}
                </select>
              </label>
              {/* 紙面の配色 (#1859): 見た目の決めごとに暗い色を書いたときだけ選べる */}
              <label className="sld-select" title={canDark ? `見た目の決めごと「${String(designTokens.def?.name ?? "")}」の暗い配色で見本を描きます (設計には保存されません)` : "見た目の決めごと (汎用定義) に暗い色を書くと、暗い配色の見本を選べます"}>
                <i className="bi bi-circle-half" aria-hidden="true" />
                <select value={canDark ? colorScheme : "light"} onChange={(e) => setColorScheme(e.target.value as PreviewColorScheme)} aria-label="配色" data-testid="layout-color-scheme" disabled={!canDark}>
                  <option value="light">配色: 明るい</option>
                  <option value="dark">配色: 暗い</option>
                </select>
              </label>
            </ViewOptionsMenu>
          </div>
        ) : undefined}
        extraRight={
          <>
            <ReferencesButton entityType="screen" id={screenId} name={title} className="btn btn-sm btn-outline-secondary" />
          </>
        }
        // 画面の ID の変更 (表で見ると同じ所・同じ窓。7 章 A-07) と、最後に保存した状態に戻す (A-10)
        more={[{
          key: "rename-id", testId: "screen-design-rename-open-btn", label: "この画面の ID を変更 (参照を一括更新)…", icon: "bi-pencil-square",
          disabled: !editable || isDirty,
          disabledReason: !editable ? "編集モードに切り替えてから ID を変更できます" : "未保存の変更があります。保存または破棄してから ID を変更してください",
          onClick: () => setShowRename(true),
        }]}
        saveReset={editable ? { isDirty, isSaving: host.isSaving, onSave: host.save, onReset: () => host.setShowDiscard(true) } : undefined}
      />

      {/* AI への指示・質問 (マーカー)。表で見ると同じ欄 (7 章 A-16)。設計の保存とは別に、その場で保存する */}
      {doc && (
        <RemoteMarkerPanel
          type="screen"
          id={screenId}
          name={title}
          anchorChoices={markerChoices}
          readOnly={false}
          anchorDoc={doc}
          onMarkersChange={setScreenMarkers}
          presetAnchor={markerAnchor}
          focusToken={markerFocus}
          isOrphan={(m) => isScreenMarkerOrphan(m, doc)}
          orphanTitle="紐付く画面項目・部品が削除されました"
        />
      )}

      {/* 作成の窓が入れた仮の ID のままなら、直し方を出す (#1763) */}
      <TemporaryIdNotice id={screenId} onRename={() => setShowRename(true)}
        renameDisabledReason={!editable ? "編集モードに切り替えてから ID を変更できます" : isDirty ? "未保存の変更があります。保存または破棄してから ID を変更してください" : null} />

      {convertMessage && (
        <div className="sld-notice" role="status">
          <i className="bi bi-info-circle" />
          <span>{convertMessage}</span>
          <button type="button" className="sld-icon-btn" onClick={() => setConvertMessage(null)} aria-label="閉じる"><i className="bi bi-x" /></button>
        </div>
      )}

      {!doc ? (
        <div className="sld-loading"><LoadingBlock what="画面デザイン" onRetry={() => { void reload(); }} /></div>
      ) : !hasLayout ? (
        <div className="sld-start" data-testid="layout-start">
          <div className="sld-start-card">
            <h2>この画面はまだ業務部品形式になっていません</h2>
            <p>画面を「入力フォーム」「一覧表」「ボタン群」などの業務部品で組み立てる形式に切り替えます。画面項目 ({items.length} 件) はそのまま引き継がれ、保存するまで原本は変わりません。</p>
            {hasLegacyDesign && legacyKind === "puck" && (
              <p className="sld-hint" data-testid="layout-start-puck-note">
                この画面は旧エディタ (Puck) で作成されたもので、自動変換には対応していません。「空の画面から作る」で作り直してください。元のデザインのファイルは削除されません。
              </p>
            )}
            <div className="sld-start-actions">
              {hasLegacyDesign && legacyKind === "grapesjs" && (
                <button type="button" className="sld-start-btn primary" onClick={() => { startConvert().catch((err) => reportFailure(err, "画面デザイナの画面の作成")); }} disabled={converting || mode.kind === "locked-by-other"} data-testid="layout-start-convert">
                  <i className="bi bi-magic" />
                  <b>旧デザインから自動変換</b>
                  <span>見出し・入力欄・一覧・ボタンを業務部品に置き換えます。変換できない部分は自由 HTML として残します。</span>
                </button>
              )}
              <button type="button" className={`sld-start-btn${hasLegacyDesign && legacyKind === "grapesjs" ? "" : " primary"}`} onClick={() => { startEmpty().catch((err) => reportFailure(err, "画面デザイナの画面の作成")); }} disabled={mode.kind === "locked-by-other"} data-testid="layout-start-empty">
                <i className="bi bi-file-earmark-plus" />
                <b>空の画面から作る</b>
                <span>見出しだけの画面から、部品をドラッグして組み立てます。</span>
              </button>
            </div>
          </div>
        </div>
      ) : (
        phone ? (
        // スマホの幅 (768px 未満): 編集の道具を出さず、図を幅いっぱいに出す。部品を押すと、その部品に印 (マーカー) を付ける欄が開く (#1858)
        <div className="sld-phone" data-testid="layout-phone">
          <p className="sld-phone-hint">部品を押すと、その部品に印 (直してほしい所・質問) を付けられます。部品を置く・直すのは PC の画面で行います</p>
          <div className="sld-phone-figure">
            <LayoutCanvas
              nodes={nodes}
              items={items}
              width={Math.max(320, Math.min(viewport.width, 1200))}
              density={density}
              showNotes={false}
              sampleMode={sampleMode}
              showMeasures={false}
              previewState={previewState}
              designTokens={designTokens.loaded ? designTokens.def ?? null : null}
              colorScheme={canDark ? colorScheme : "light"}
              selectedId={selected ? selectedId : null}
              selectedIds={selectedSet}
              editable={false}
              screenNameById={screenNameById}
              issuesByNode={issuesByNode}
              markerCountByNode={markerCountByNode}
              components={components}
              onSelect={(id) => {
                setSelectedId(id);
                let hit: Parameters<typeof markerAnchorForNode>[0] = null;
                walkLayout(nodes, (n) => { if (!hit && n.id === id) hit = n; });
                setMarkerAnchor(markerAnchorForNode(hit));
                setMarkerFocus((n) => n + 1);
              }}
              onDrop={() => undefined}
              editingId={null}
              onStartInline={() => undefined}
              onInlineCommit={() => undefined}
              onInlineCancel={() => undefined}
              onContextMenu={() => undefined}
              onResizeColumns={() => undefined}
            />
          </div>
        </div>
        ) : (
        <div className="sld-body">
          <LayoutPalette
            editable={editable}
            nodes={nodes}
            items={items}
            tables={tables}
            selectedId={selectedId}
            onAdd={(t) => addNode(t)}
            onPlaceItem={(id) => placeItem(id)}
            onAddColumn={(t, c) => addColumnItem(t, c)}
            onSelect={setSelectedId}
            components={components}
            onAddComponent={(id) => addComponent(id)}
            onManageComponents={() => setManaging({})}
            onAutoPlace={autoPlaceUnplaced}
          />
          <section className="sld-center" aria-label={`${title} の画面 (${counts} 部品)`}>
            <LayoutCanvas
              nodes={nodes}
              items={items}
              width={viewport.width}
              density={density}
              showNotes={showNotes}
              sampleMode={sampleMode}
              showMeasures={showMeasures}
              previewState={previewState}
              designTokens={designTokens.loaded ? designTokens.def ?? null : null}
              colorScheme={canDark ? colorScheme : "light"}
              selectedId={selected ? selectedId : null}
              selectedIds={selectedSet}
              editable={editable}
              screenNameById={screenNameById}
              issuesByNode={issuesByNode}
              markerCountByNode={markerCountByNode}
              components={components}
              onSelect={handleSelect}
              onDrop={handleDrop}
              editingId={editingId}
              onStartInline={startInline}
              onInlineCommit={commitInline}
              onInlineCancel={() => setEditingId(null)}
              onContextMenu={(id, x, y) => { if (!selectedSet.has(id)) setSelectedId(id); setMenuAt({ x, y }); }}
              onResizeColumns={resizeColumns}
            />
          </section>
          {liveSelection.length > 1 ? (
            <aside className="sld-right" aria-label="詳細 (複数選択)">
              <LayoutMultiPanel
                editable={editable}
                ids={multi.length ? multi : liveSelection}
                nodes={nodes}
                items={items}
                onSelect={setSelection}
                onDuplicate={duplicateSelected}
                onDelete={() => deleteSelected()}
                onMove={moveSelected}
                onWrap={(t) => { if (!wrapSelected(t)) showToast("この組み合わせは、その入れ物で包めません", "info"); }}
                onPatchItems={(ids, patch) => apply((d) => ({ ...d, items: d.items.map((i) => (ids.includes(i.id as string) ? patch(i) : i)) }))}
                onPatchNodes={(ids, patch) => apply((d) => ({ ...d, layout: { version: 1, nodes: ids.reduce((acc, id) => updateNode(acc, id, patch), d.layout?.nodes ?? []) } }))}
              />
            </aside>
          ) : (
          <LayoutInspector
            editable={editable}
            node={selected}
            nodes={nodes}
            items={items}
            issues={issues}
            screens={screens}
            onNodeChange={(id, fn, c) => apply((d) => ({ ...d, layout: { version: 1, nodes: updateNode(d.layout?.nodes ?? [], id, fn) } }), c)}
            onItemChange={(id, fn, c) => apply((d) => docUpdateItem(d, id, fn), c)}
            onRenameNode={renameNode}
            onMove={moveSelected}
            onOutdent={outdentSelected}
            onIndent={indentSelected}
            onDuplicate={duplicateSelected}
            onDelete={() => deleteSelected()}
            onAddChild={addChild}
            onSelect={setSelectedId}
            onCommit={commit}
            components={components}
            onSetArg={(id, paramId, value, c) => apply((d) => ({ ...d, layout: { version: 1, nodes: setComponentArg(d.layout?.nodes ?? [], id, paramId, value) } }), c)}
            onEditComponent={(id) => setManaging({ editId: id })}
            onDetachComponent={detachSelected}
            onRegisterComponent={() => setRegistering(true)}
            refreshIntervalSeconds={doc?.refreshIntervalSeconds ?? undefined}
            onRefreshIntervalChange={(v) => {
              // 消すときは null を送る (欄が無い保存は原本の値を残すため)
              updateWithDraft((draft) => { draft.refreshIntervalSeconds = v ?? null; });
            }}
            stream={doc?.stream ?? undefined}
            screenId={screenId}
            tab={detailTab}
            onTabChange={setDetailTab}
            openEvent={openEvent}
            onOpenEventChange={setOpenEvent}
            focus={focus}
            onFix={goTarget}
            onSelectForCheck={(id) => { setSelectedId(id); setDetailTab("check"); }}
            onEditItemId={onEditItemId}
            onAddItemToNode={(nodeId, item) => apply((d) => ({ ...d, items: [...d.items, item], layout: { version: 1, nodes: updateNode(d.layout?.nodes ?? [], nodeId, (n) => ({ ...n, itemRef: item.id as string })) } }))}
            onGotoItemField={(itemId, field) => {
              let to: string | null = null;
              walkLayout(nodes, (n) => { if (!to && n.itemRef === itemId) to = n.id; });
              if (!to) { showToast("その項目は画面に置いていません。表で見るで、その行の値の出所と保存先を選べます", "info"); return; }
              setSelectedId(to);
              const t = fieldKeyTarget(field);
              if (t) goTarget(t);
            }}
            refs={refs}
            tables={tables}
            views={refData.views}
            designIssues={designCheck.issues}
            designLoading={designCheck.loading}
            convIssues={convIssues}
            screenPath={screens.find((x) => x.id === screenId)?.path}
            onStreamChange={(v) => {
              // 消すときは null を送る (欄が無い保存は原本の値を残すため)
              updateWithDraft((draft) => { draft.stream = v ?? null; });
            }}
          />
          )}
        </div>
        )
      )}

      {registering && selected && (
        <RegisterComponentDialog node={selected} items={items} existing={components} onRegister={registerSelected} onCancel={() => setRegistering(false)} />
      )}
      {showPartMenu && editable && (
        <QuickPickMenu title="部品を追加" where={selectedId ? "選んだ部品の後ろに" : "末尾に"} placeholder="部品の種類を入力 (例: フォーム、ボタン、一覧)" items={partMenuItems} onPick={pickPart} onClose={() => setShowPartMenu(false)} />
      )}
      {menuAt && selectedId && (
        <ListContextMenu items={menuItems} x={menuAt.x} y={menuAt.y} onClose={() => setMenuAt(null)} />
      )}
      {managing && (
        <ComponentManager initialEditId={managing.editId} screens={screens} onClose={() => setManaging(null)} />
      )}
      {/* 仮の ID の案内から開く ID 変更 (項目定義の「ID 変更」と同じ窓。参照もまとめて書き換える #1763) */}
      {showRename && (
        <RenameEntityDialog
          entityType="screen"
          currentId={screenId}
          currentName={title}
          existingIds={screens.map((s) => s.id)}
          fetchExistingIds={async () => ((await loadProject()).screens ?? []).map((s) => s.id)}
          onClose={() => setShowRename(false)}
          onSuccess={(newId, operationId, extra) => {
            setShowRename(false);
            handleRenameSuccess({ entityType: "screen", oldId: screenId, newId, label: title, navigate, wsPath, wsId, originTabType: "design", originRoute: (id) => `/screen/design/${id}` });
            setRenameUndoToast({ operationId, oldId: screenId, newId, ttlMs: extra?.ttlMs });
          }}
        />
      )}
      {renameUndoToast && (
        <RenameEntityUndoToast
          operationId={renameUndoToast.operationId}
          oldId={renameUndoToast.oldId}
          newId={renameUndoToast.newId}
          ttlMs={renameUndoToast.ttlMs}
          entityLabel="画面"
          onUndo={() => {
            handleRenameSuccess({ entityType: "screen", oldId: renameUndoToast.newId, newId: renameUndoToast.oldId, label: title, navigate, wsPath, wsId, originTabType: "design", originRoute: (id) => `/screen/design/${id}` });
            setRenameUndoToast(null);
          }}
          onDismiss={() => setRenameUndoToast(null)}
        />
      )}
    </div>
  );
}
