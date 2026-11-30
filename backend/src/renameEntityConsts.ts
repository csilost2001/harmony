/**
 * rename の、参照側の field 名の表 (entity 種別ごとの scalar / 複合 / 配列 / map 値) と legacy dir の定数。
 * renameEntity.ts から #1611 で分けた (動きは変えていない。公開の export は renameEntity.ts から出し直す)。
 */
import type { RenameEntityType } from "./renameTypes.js";

// ── 内部定数 ────────────────────────────────────────────────────────────────

/** ProcessFlow legacy dir (#1141 互換、actions/<id>.json も rename 対象) */
export const PROCESS_FLOW_LEGACY_DIR = "actions";

/**
 * 各 entity 種別を参照する側の field 名 map (RFC #1284 I-6 設計コメント)。
 *
 * 単純な scalar field のみリスト。複合 ref ({tableColumnRef: {tableId, columnId}} 等) は
 * 別途 specialRefHandlers で扱う。
 *
 * 例: rename target が "table" の場合、参照側 JSON 内の `tableId: "<oldId>"` を更新する。
 *
 * M-2/M-3 (Opus 独立レビュー): 各種スキーマ上の追加 ref field を追補:
 * - table: sourceTableId (view-definition.v3 §25), targetTableId (er-layout.v3 §41),
 *   referencedTableId (table.v3 §195 FK)
 * - screen: sourceScreenId / targetScreenId (harmony.v3 §290 ScreenTransitions、
 *   process-flow.v3 §1244 ScreenTransitionStep)
 *
 * Phase F M-1 (Codex 独立レビュー): ProcessFlow を参照する追加 field:
 * - handlerFlowId (screen-item.v3 §114 ScreenItemEvent — 画面項目 click 等の handler)
 * - refId (process-flow.v3 §1193 CommonProcessStep — 他 ProcessFlow を呼ぶ step)
 * 同一 PF を `processFlowId` と `handlerFlowId` 両方で参照する fixture (retail global-header) あり。
 *
 * Phase H N-1 (Opus round 2 独立レビュー): screen 側から `initialScreen` を削除。
 * `harmony.v3.schema.json` top-level は `additionalProperties: false` で `initialScreen` を
 * 許容しないため、実 harmony.json には present しない (dead code、`grep initialScreen
 * schemas/v3/harmony.v3.schema.json` で 0 hit)。test fixture のみで artificial に seed
 * していたため、misleading な map entry を排除。
 */
export const SCALAR_REF_FIELDS: Record<RenameEntityType, string[]> = {
  // screenRef: 業務部品の木 (screen.layout) の button / link の遷移先 (props.screenRef)。
  // 独自部品の差し込み値 (layout 内 args) のうち、種類が「画面」の差し込み口の値は専用の処理
  // (rewriteComponentScreenArgs) で更新する。文言・項目の差し込み値は区別できないため触れない
  screen: ["screenId", "sourceScreenId", "targetScreenId", "screenRef"],
  table: ["tableId", "sourceTableId", "targetTableId", "referencedTableId"],
  processFlow: ["processFlowId", "handlerFlowId", "refId"],
  sequence: ["sequenceId"],
  view: ["viewId"],
  viewDefinition: ["viewDefinitionId"],
  pageLayout: ["pageLayoutId"],
};

/**
 * 複合 ref 構造 (entity 種別 → 親 field 名 → 内部 sub-field 名)。
 *
 * 例: rename target が "table" → 親 "tableColumnRef" → sub "tableId" を更新。
 *
 * S-1 (Opus 独立レビュー): 実 schema (`schemas/v3/`) 全 grep を根拠に整理:
 * - `screenItemRef` (common.v3.schema.json §408 ScreenItemRef): 実在
 * - `tableColumnRef` (view-definition.v3.schema.json §197 + 他): 実在
 * - `viewColumnRef` / `processFlowResponseRef` / `actionRef` / `actionStepRef`:
 *   全 schema で 0 hit のため削除 (dead code、misleading)
 */
export const COMPOSITE_REF_FIELDS: Record<RenameEntityType, Array<{ parent: string; sub: string }>> = {
  screen: [{ parent: "screenItemRef", sub: "screenId" }],
  table: [{ parent: "tableColumnRef", sub: "tableId" }],
  processFlow: [],
  sequence: [],
  view: [],
  viewDefinition: [],
  pageLayout: [],
};

/**
 * array<EntityId> 形の ref field (entity 種別 → 親 field 名)。
 *
 * Phase F M-3 (Codex 独立レビュー): walker は scalar string match のみだったため
 * array<string> 形の ref を取りこぼしていた。schema に基づき:
 * - View.dependencies[]: items=EntityId (Table or View どちらの id も入る、view.v3 §27)
 * - ProcessFlow.tableIds[] (CdcStep): items=EntityId (Table のみ、process-flow.v3 §1722)
 *
 * 当該 array に oldId と一致する string が含まれる場合、新 id に置換する。
 */
export const ARRAY_REF_FIELDS: Record<RenameEntityType, string[]> = {
  screen: [],
  table: ["dependencies", "tableIds"],
  processFlow: [],
  sequence: [],
  view: ["dependencies"],
  viewDefinition: [],
  pageLayout: [],
};

/**
 * object map で値が EntityId の ref field (entity 種別 → 親 field 名)。
 *
 * Phase F M-3 (Codex 独立レビュー): walker は scalar string match のみだったため
 * map value 形の ref を取りこぼしていた。schema に基づき:
 * - PageLayout.assignments: {regionName: EntityId} (gadget Screen を参照、page-layout.v3 §26)
 *
 * 当該 map の value 群を走査し、oldId と一致する value を新 id に置換する。
 */
export const MAP_VALUE_REF_FIELDS: Record<RenameEntityType, string[]> = {
  screen: ["assignments"],
  table: [],
  processFlow: [],
  sequence: [],
  view: [],
  viewDefinition: [],
  pageLayout: [],
};
