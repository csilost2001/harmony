/**
 * v3 Harmony 型定義 (`schemas/v3/harmony.v3.schema.json` と 1:1 対応)
 *
 * ワークスペース marker (`harmony.json`) の root 定義。
 *
 * 参考: schemas/v3/harmony.v3.schema.json
 */

import type {
  Authoring,
  DisplayName,
  EntityId,
  EntityMeta,
  ExtensionApplied,
  LocalId,
  Maturity,
  Mode,
  PageLayoutId,
  PhysicalName,
  ProcessFlowId,
  ProjectId,
  ScreenGroupId,
  ScreenId,
  SequenceId,
  TableId,
  Timestamp,
  ViewDefinitionId,
  ViewId,
} from "./common";

/** entities.* 配列要素の共通プロパティ。一覧 UI 表示用最小メタ。 */
export interface EntryBase {
  id: EntityId;
  /** 一覧の番号 (1..N)。前の形では並びの永続化に使う。一覧を持たない形 (#1829) では保存せず、読むときに order の順に数える */
  no: number;
  name: DisplayName;
  updatedAt: Timestamp;
  maturity?: Maturity;
  /** 読むときに付く印: 一覧を持たない形で、この設計のファイルが読めない (名前は id)。保存の形の一部ではない */
  unreadable?: boolean;
}

export interface ScreenEntry extends EntryBase {
  id: ScreenId;
  /** ScreenKind 文字列 (login/dashboard/list/detail/form 等)。 */
  kind?: string;
  /**
   * Screen 用途種別 (RFC #1021)。
   * 'page' (デフォルト) = 画面遷移図の対象 / URL ルートを持つ。
   * 'gadget' = PageLayout の region に割り当てられる自律部品。
   * 一覧 UI のフィルタ用にキャッシュ。
   */
  purpose?: "page" | "gadget";
  path?: string;
  /**
   * 本 Screen が使用する PageLayout の ID (purpose='page' のみ)。
   * 逆参照表示用にキャッシュ。RFC #1284 / I-7-1: Uuid → PageLayoutId (kebab-case EntityId base)。
   */
  pageLayoutId?: PageLayoutId;
  groupId?: ScreenGroupId;
  hasDesign?: boolean;
}

export interface TableEntry extends EntryBase {
  id: TableId;
  physicalName?: PhysicalName;
  category?: string;
  columnCount?: number;
}

export interface ProcessFlowEntry extends EntryBase {
  id: ProcessFlowId;
  /** ProcessFlowKind (screen/batch/scheduled/system/common/other 等)。#1263 Phase X1 で kind → flowType に rename。 */
  flowType?: string;
  /** flowType='screen' の場合の関連画面 ID。 */
  screenId?: ScreenId;
  actionCount?: number;
  notesCount?: number;
}

export interface ViewEntry extends EntryBase {
  id: ViewId;
  physicalName?: PhysicalName;
}

/** ViewDefinition (画面 一覧 UI viewer) entry。schemas/v3/view-definition.v3.schema.json と対応。 */
export interface ViewDefinitionEntry extends EntryBase {
  id: ViewDefinitionId;
  /** ViewDefinitionKind (list / detail / kanban / calendar、または `retail:storefront` 等の拡張参照)。 */
  kind?: string;
  /** ベースとなる source table の EntityId (kebab-case、一覧 UI 表示用)。 */
  sourceTableId?: TableId;
  columnCount?: number;
}

/** PageLayout entity entry (harmony.json 内のメタ情報)。schemas/v3/page-layout.v3.schema.json と対応 (#1021)。 */
export interface PageLayoutEntry extends EntryBase {
  id: PageLayoutId;
  /** region 数 (一覧 UI 表示用)。 */
  regionCount?: number;
  /** assignments 件数 (一覧 UI 表示用)。 */
  assignmentCount?: number;
  /** processFlowId の有無 (一覧 UI 表示用)。 */
  hasProcessFlow?: boolean;
  /** design payload (designFileRef または puckDataRef) の有無 (一覧 UI 表示用、Sonnet Should-fix 反映) */
  hasDesign?: boolean;
}

export interface SequenceEntry extends EntryBase {
  id: SequenceId;
  physicalName?: PhysicalName;
  /** `@conv.numbering.<key>` 形式の参照。 */
  conventionRef?: string;
}

export interface ScreenGroupEntry {
  id: ScreenGroupId;
  name: DisplayName;
  /** UI 表示色 (`#RRGGBB`)。 */
  color?: string;
}

/** 画面間の遷移定義。UI 座標は screen-flow-positions に分離。 */
export interface ScreenTransitionEntry {
  id: LocalId;
  sourceScreenId: ScreenId;
  targetScreenId: ScreenId;
  label?: DisplayName;
  trigger: "click" | "submit" | "select" | "cancel" | "auto" | "back" | "other";
  /**
   * 遷移種別 (#744)。
   * - `"navigation"` (default) — 純 UI 遷移、ScreenTransitionStep 不要。
   * - `"flow-driven"` — 処理を伴う遷移、対応する ScreenTransitionStep が必要。
   */
  kind?: "navigation" | "flow-driven";
}

/** Harmony workspace が保持する各 entity への参照一覧。 */
export interface HarmonyEntities {
  screens?: ScreenEntry[];
  tables?: TableEntry[];
  processFlows?: ProcessFlowEntry[];
  views?: ViewEntry[];
  viewDefinitions?: ViewDefinitionEntry[];
  sequences?: SequenceEntry[];
  screenGroups?: ScreenGroupEntry[];
  screenTransitions?: ScreenTransitionEntry[];
  pageLayouts?: PageLayoutEntry[];
}

/** Harmony workspace identity と運用設定。 */
export interface HarmonyMeta extends EntityMeta {
  id: ProjectId;
  /** プロジェクト全体の上流/下流モード。 */
  mode?: Mode;
}

/**
 * CSS フレームワーク選択 (#793)。
 * 画面作成時に固定し、途中切替は非サポート。
 * - `"bootstrap"` — Bootstrap 5 を canvas iframe に読み込み (既存サンプル既定)。
 * - `"tailwind"` — Tailwind ベースの theme CSS を canvas iframe に読み込み (semantic class を @apply で utility にマップ)。
 *
 * 詳細仕様: docs/spec/css-framework-switching.md
 */
export type CssFramework = "bootstrap" | "tailwind";

/** デザイナー動作設定 (techStack.designer サブオブジェクト)。 */
export interface TechStackDesigner {
  /** プロジェクト全画面の default エディタ種別。画面側 (screen.design.editorKind) で override 可能。省略時は 'grapesjs' 相当。 */
  editorKind?: "grapesjs" | "puck";
  /** プロジェクト全画面の default CSS フレームワーク。画面側 (screen.design.cssFramework) で override 可能。省略時は 'bootstrap' 相当。 */
  cssFramework?: CssFramework;
}

/** バックエンド技術スタック (techStack.backend サブオブジェクト)。 */
export interface TechStackBackend {
  /** バックエンド実装言語。 */
  language?: "java" | "typescript" | "python" | "go" | "kotlin";
  /** バックエンドフレームワーク。language との組合せ制約あり (techStackConstraints.ts 参照)。 */
  framework?: "spring-boot" | "nestjs" | "express" | "fastapi" | "gin";
  /** ORM。TypeScript (nestjs / express) のときだけ意味を持つ。省略時は prisma (推奨)。 */
  orm?: "prisma" | "typeorm";
}

/** データベース技術スタック (techStack.database サブオブジェクト)。 */
export interface TechStackDatabase {
  /** データベース種別。 */
  type?: "postgresql" | "mysql" | "sqlite" | "oracle" | "sqlserver";
  /** データベースバージョン文字列 (例: '16', '8.0')。省略可。 */
  version?: string;
}

/** フロントエンド技術スタック (techStack.frontend サブオブジェクト)。 */
export interface TechStackFrontend {
  /** フロントエンドライブラリ / テンプレートエンジン。 */
  library?: "react" | "vue" | "thymeleaf" | "blade" | "none";
  /** フロントエンドフレームワーク。library との組合せ制約あり (techStackConstraints.ts 参照)。省略可。 */
  framework?: "next" | "nuxt" | "vite" | "none";
}

/** 認証方式 (techStack.auth サブオブジェクト)。 */
export interface TechStackAuth {
  /** 認証方式。 */
  method?: "jwt" | "session" | "oauth2" | "saml" | "signedHeader" | "none";
  /** method=signedHeader: 前段が印を載せるヘッダーの名前 (例: Tsunagi-Identity)。#1634 */
  headerName?: string;
  /** method=signedHeader: 印を確かめる公開鍵 (JWKS) の置き場所 (https の URL かファイルの道)。#1634 */
  jwks?: string;
}

/** デプロイターゲット (techStack.deployment サブオブジェクト)。 */
export interface TechStackDeployment {
  /** デプロイターゲット環境。 */
  target?: "docker" | "vm" | "lambda" | "cloud-run" | "kubernetes";
}

/**
 * Harmony workspace の技術スタック定義 (#826)。
 * AI コード生成時のターゲット環境とデザイナー動作設定を統合する。
 */
export interface HarmonyTechStack {
  /** デザイナー動作設定。editorKind / cssFramework のプロジェクト default を保持。 */
  designer?: TechStackDesigner;
  /** バックエンド技術スタック。 */
  backend?: TechStackBackend;
  /** データベース技術スタック。 */
  database?: TechStackDatabase;
  /** フロントエンド技術スタック。 */
  frontend?: TechStackFrontend;
  /** 認証方式。 */
  auth?: TechStackAuth;
  /** デプロイターゲット。 */
  deployment?: TechStackDeployment;
}

/** 保存の形の印 (`harmony.json` の `storageFormat`) */
export interface HarmonyStorageFormat {
  /** 保存の形の数。1 = いまの読み方の決まり (分けた種類は split の名前で表す) */
  version: number;
  /**
   * 1 件 1 ファイルに分けた種類の名前 (entity-lists = 設計の一覧を持たず各設計のファイルの order で並べる形・conventions = 規約を 1 件 1 ファイル conventions/<区分>/<キー>.json。#1830・
   * screen-transitions・screen-flow-positions・er-layout = 画面の遷移・図の配置。#1831・approvals・review-comments・generation・design-check・extension-steps など 5 つ = 運用の記録・点検の設定・拡張。#1832)。
   * 知らない名前が 1 つでもあれば、読む側は断る
   */
  split?: string[];
  /** この保存の形へ移した Harmony の版 (人に見せるだけで判定に使わない。型も問わない。移す命令は文字で書く。保存のたびには書き換えない) */
  writtenBy?: unknown;
}

/** 業務システム 1 案件の root 定義。ワークスペースルートの `harmony.json` に対応。 */
export interface Harmony {
  $schema?: string;
  /** 本プロジェクトが使う schema バージョン。 */
  schemaVersion: "v3";
  /**
   * 保存の形 (設計のファイルの分け方) の印。無ければ保存の形 1 (いまの形)。
   * 知らない version・知らない split の名前・形の違う印のワークスペースは、読まず・書かずに断る (docs/spec/schema-migration.md「保存の形の印」)。この版は書かない
   */
  storageFormat?: HarmonyStorageFormat;
  /**
   * 設計データ格納サブディレクトリ (ワークスペースルートからの相対パス)。
   * 推奨慣習は `"harmony"`。
   * 絶対パス・path traversal (`..` セグメント)・空文字・`"."` 単独は禁止。
   */
  dataDir: string;
  meta: HarmonyMeta;
  /**
   * 本プロジェクトが適用する拡張 namespace 一覧 (version 制約付き)。
   * 例: `[{ namespace: 'retail', version: '>=2.0.0' }]`
   */
  extensionsApplied?: ExtensionApplied[];
  entities?: HarmonyEntities;
  /** プロジェクト全体の authoring 情報 (entity 横断で共有される ADR や用語集)。 */
  authoring?: Authoring;
  /** プロジェクトの技術スタック定義 (AI コード生成ターゲット + デザイナー動作設定)。 */
  techStack?: HarmonyTechStack;
}
