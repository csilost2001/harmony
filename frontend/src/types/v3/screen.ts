/**
 * v3 Screen 型定義 (`schemas/v3/screen.v3.schema.json` と 1:1 対応)
 *
 * - 業務情報のみを保持、UI 座標は `screen-flow-positions.ts` に分離
 * - GrapesJS の生 HTML データは本型の対象外
 *
 * 参考: schemas/v3/screen.v3.schema.json
 */

import type { Authoring, EntityMeta, PageLayoutId, ProcessFlowId, ScreenGroupId, ScreenId } from "./common";
import type { ScreenItem } from "./screen-item";
import type { ScreenLayout } from "@harmony/shared";

export type { ScreenLayout, LayoutNode, LayoutNodeType, LayoutNodeProps } from "@harmony/shared";

/** 組み込み画面種別 (12 種)。 */
export type BuiltinScreenKind =
  | "login"
  | "dashboard"
  | "list"
  | "detail"
  | "form"
  | "search"
  | "confirm"
  | "complete"
  | "error"
  | "modal"
  | "wizard"
  | "other";

/**
 * 画面種別。組み込み + 拡張参照 (`namespace:kindName`)。
 * 例: `retail:storefront`
 */
export type ScreenKind = BuiltinScreenKind | string;

/**
 * 画面デザインの参照情報。
 * 生 HTML/CSS/component tree は別ファイルで管理し、本型は参照のみ持つ。
 *
 * 詳細仕様: docs/spec/multi-editor-puck.md § 2.3 / § 2.5
 *           docs/spec/css-framework-switching.md § 1.3 / § 2.5
 */
export interface ScreenDesign {
  /**
   * 本画面のエディタ種別。画面作成時に固定、以降変更不可。
   * 省略時は project.techStack.designer.editorKind を参照、それも省略なら 'grapesjs'
   * (multi-editor-puck.md § 2.5)。
   */
  editorKind?: "grapesjs" | "puck";
  /**
   * 本画面の CSS フレームワーク。画面作成時に固定、以降変更不可。
   * 省略時は project.techStack.designer.cssFramework を参照、それも省略なら 'bootstrap'
   * (css-framework-switching.md § 1.3.1)。
   */
  cssFramework?: "bootstrap" | "tailwind";
  /**
   * GrapesJS デザインファイルへの相対パス (editorKind='grapesjs' のとき)。
   * editorKind='puck' のときは指定しない。
   */
  designFileRef?: string;
  /**
   * Puck Data JSON への相対パス (editorKind='puck' のとき)。
   * editorKind='grapesjs' のときは指定しない。
   */
  puckDataRef?: string;
  /** サムネイル画像への相対パス または data URL。 */
  thumbnailRef?: string;
}

/** Screen entity 本体。EntityMeta + 業務情報 + 画面項目集合 + authoring。 */
export interface Screen extends EntityMeta {
  $schema?: string;
  id: ScreenId;
  kind: ScreenKind;
  /** URL ルーティングパス。例: `/customers`, `/customers/:id`, `/orders/new` */
  path: string;
  /** 画面を開いている間、表示する値を読み直す間隔 (秒、1 以上)。未指定は読み直さない (#1635)。 */
  refreshIntervalSeconds?: number;
  /** 画面がつなぐ流し (SSE) と、出来事ごとの描き直し (#1635 の 2 段目)。shared/src/screenStream.ts */
  stream?: import("@harmony/shared").ScreenStream;
  /** 認証要件。未指定は required 相当。 */
  auth?: "required" | "optional" | "none";
  /**
   * 画面の用途 (RFC #1021)。`page` (既定) = 画面遷移図の対象で URL を持つ / `gadget` = 画面遷移図の対象外で、PageLayout の region に割り当てる自律部品。
   * schemas/v3/screen.v3.schema.json#/$defs/Screen/properties/purpose
   */
  purpose?: "page" | "gadget";
  /** 本画面が使う PageLayout の ID (purpose = page のときのみ意味を持つ)。 */
  pageLayoutId?: PageLayoutId;
  /** 本画面に紐付く ProcessFlow の ID (1 画面 = 1 処理フロー + 複数アクション)。 */
  processFlowId?: ProcessFlowId;
  /** 所属画面グループ ID。 */
  groupId?: ScreenGroupId;
  /** 画面項目定義一覧 (フォーム要素・表示要素)。 */
  items?: ScreenItem[];
  /** 画面レイアウト (業務部品の木)。items[] を itemRef で参照する。docs/spec/screen-layout.md */
  layout?: ScreenLayout;
  /** 本画面表示に必要な permission キー (`@conv.permission.<key>`)。 */
  permissions?: string[];
  /** 旧形式の画面デザイン参照 (GrapesJS / Puck)。layout 移行済みの画面では不要。 */
  design?: ScreenDesign;
  authoring?: Authoring;
}
