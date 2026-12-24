/**
 * reference-completer 基盤型定義 (Phase 1 / #1255)
 *
 * ProcessFlow エディタ / ScreenItemsView 等の入力フィールドで
 * @conv.* / @stepResult.* / @inputs.* / screenId / tableId 等の各種 reference を
 * 補完する統合 API の型定義。
 */

import type { ConventionsCatalog } from "../../schemas/conventionsValidator";
import type { LoadedExtensions } from "../../schemas/loadExtensions";
import type { ProcessFlow } from "../../types/v3";

/** 補完候補 1 件。 */
export interface Candidate {
  /** 補完で入力される文字列。 */
  value: string;
  /** 表示テキスト（省略時 value）。 */
  label?: string;
  /** サブテキスト (title / maturity 等)。 */
  hint?: string;
  /** 選んでいる候補の下に出す詳しい説明 (型・定義元・現在の値など)。 */
  detail?: string;
  /** 確定時の suffix (例: category → ".")。 */
  trailing?: string;
}

/** 補完状態。 */
export type CompletionState =
  | { phase: "idle" }
  | {
      phase: "active";
      /** どの Resolver が生成したかの識別子。 */
      resolverId: string;
      /** 入力済み prefix (置換対象)。 */
      prefix: string;
      /** 補完候補一覧。 */
      candidates: Candidate[];
      /** 置換する文字数 (通常 prefix.length)。 */
      replaceLen: number;
    };

/** workspace 全体の参照情報。useWorkspaceReferences の返却型。 */
export interface WorkspaceRefs {
  screens: { id: string; name: string; maturity?: string }[];
  tables: {
    id: string;
    physicalName: string;
    name: string;
    maturity?: string;
    /** カラム (SQL の補完・外部キーの提案用)。一覧だけを読んだ場合は無い。 */
    columns?: { physicalName: string; name: string; dataType?: string; length?: number; primaryKey?: boolean; notNull?: boolean }[];
  }[];
  viewDefinitions: { id: string; name: string; maturity?: string }[];
  processFlows: {
    id: string;
    name: string;
    kind: string;
    maturity?: string;
    /**
     * アクション。inputs は画面の「渡す値」の行、transitions は画面遷移の工程 (sure = 最上位で必ず移る画面・maybe = 分岐の中など)。
     * どちらも、画面の右の詳細の「動き」が使う (#1768)
     */
    actions?: { id: string; name?: string; inputs?: { name: string; label?: string; required?: boolean }[]; transitions?: { sure: string[]; maybe: string[] } }[];
  }[];
  components: { name: string }[];
  exceptionTypes: { name: string }[];
  modelEndpoints: { id: string; name?: string }[];
  secrets: { id: string; name?: string }[];
  events: { topic: string; description?: string }[];
  /** プロジェクト共通の外部システムの目録 (catalogs/external.json の externalSystems)。流れを受けるジョブのつなぐ先の候補 (#1632) */
  externalSystems?: { id: string; name?: string }[];
}

/** 補完計算に必要なコンテキスト情報。 */
export interface CompletionContext {
  /** フィールド種別 (field-level resolver の起動判定用)。 */
  fieldKind?: string;
  /** 規約カタログ (@conv.* resolver 用)。 */
  conventions?: ConventionsCatalog | null;
  /** ワークスペース全参照情報 (cross-resource ID resolver 用)。 */
  workspace?: WorkspaceRefs;
  /** 現在編集中の ProcessFlow (scoped expression resolver 用)。 */
  flow?: ProcessFlow;
  /** 拡張定義 (extensionRef resolver 用)。 */
  extensions?: LoadedExtensions;
  /** handlerActionId resolver: 対象 flow の id。 */
  handlerFlowId?: string;
  /** 現在編集中の画面の画面項目一覧 (@screen.<id>.item.<id> resolver 用、#1282)。 */
  /** selectable: 行を選べる一覧 (presentation.selection = single)。後ろに selectedRow を補う (#1650) */
  currentScreenItems?: { id: string; label?: string; selectable?: boolean }[];
  /** 現在編集中の画面の screenId (@screen.<id>.item.<id> resolver 用、#1282)。 */
  currentScreenId?: string;
  /**
   * 現在編集中の root 設計書の kind (designer-time alias `@this` 用、#1301)。
   * Phase A は "screen" のみ完全動作、他は Phase B で対応。
   */
  currentDocumentKind?: "screen" | "processFlow" | "table" | "view" | "viewDefinition" | "sequence" | "pageLayout";
  /**
   * 現在編集中の具体要素 (designer-time alias `@self` 用、#1301 / #1308)。
   * Phase B (#1308) で kind="step" / "column" / "region" の bind 経路を開放。
   * resolver 側は全 kind に対応済 (selfResolver.ts の FIELDS_BY_SELF_KIND 参照)。
   */
  currentSelfRef?:
    | { kind: "screenItem"; id: string; fields?: { name: string; label?: string }[] }
    | { kind: "step"; id: string; fields?: { name: string; label?: string }[] }
    | { kind: "column"; id: string; fields?: { name: string; label?: string }[] }
    | { kind: "region"; id: string; fields?: { name: string; label?: string }[] };
  /**
   * 現在 workspace の generic-definition catalog (kind 別、#1303)。
   * dialog / messageArea / options 等の kind を引数に取り、name 候補配列を返す。
   * genericDefinitionResolver で @dialog.* / @messageArea.* / @options.* の補完に使用。
   */
  genericDefinitionsByKind?: Record<string, { name: string }[]>;
}

/** 補完 Resolver インターフェース。 */
export interface Resolver {
  /** 識別子。 */
  id: string;
  /**
   * 入力値・カーソル位置・コンテキストから補完状態を計算する。
   * 補完対象外なら null または { phase: "idle" } を返す。
   */
  match(value: string, cursorPos: number, ctx: CompletionContext): CompletionState | null;
}
