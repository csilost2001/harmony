/**
 * Generic Definition Catalog 型定義 (v3 schema 準拠)
 *
 * schema: schemas/v3/generic-definition.v3.schema.json
 * 23 kind (#1859 で design-tokens = 見た目の決めごとを足した。#1687 で db-function を足した。#1254 件 3.7 / #1263 Phase X2 / #1303 / #1310 / #1436 で ui-fragment 廃止 / #1499 で 状態遷移・初期データ・要件・ジョブ):
 *   既存 7: data-contract / domain-type / exception-type / application-rule /
 *            ui-behavior / runtime-policy / component-definition
 *   新規 6: validation-rule / constants / message / domain-event / log-event / log-config
 *   新規 3: dialog / message-area / options (#1303 で導入、#1318 で messageArea → message-area kebab-case 統一)
 *   新規 1: global (#1310 で導入)
 *
 * 命名規約: 複合語 kind は kebab-case で統一。prefix は log-event/logEvent、log-config/logConfig、
 * message-area/messageArea のように camelCase 短縮形を取りうる (kind と prefix は別概念)。
 */

export type GenericDefinitionKind =
  | "data-contract"
  | "domain-type"
  | "exception-type"
  | "application-rule"
  | "validation-rule"
  | "ui-behavior"
  | "runtime-policy"
  | "component-definition"
  | "constants"
  | "message"
  | "domain-event"
  | "log-event"
  | "log-config"
  | "dialog"
  | "message-area"
  | "options"
  | "global"
  | "state-machine"
  | "seed-data"
  | "requirement"
  | "job-definition"
  | "db-function"
  | "design-tokens";

export type GenericDefinitionTarget = "backend" | "frontend" | "shared" | "runtime";

export type GenericRelationKind =
  | "extends"
  | "implements"
  | "uses"
  | "transformsFrom"
  | "transformsTo"
  | "appliesTo";

export interface GenericField {
  name: string;
  type: string;
  constraints?: string[];
  description?: string;
}

export interface GenericOperation {
  name: string;
  inputs?: GenericField[];
  outputs?: GenericField[];
  description?: string;
}

export interface GenericRelation {
  kind: GenericRelationKind;
  ref: string;
  description?: string;
}

/** 状態 (state-machine) */
export interface GenericState {
  name: string;
  label?: string;
  initial?: boolean;
  /** 最初の状態のほかに、行を作るとき (INSERT) に入れてよい状態か (#1644) */
  creatable?: boolean;
  final?: boolean;
  description?: string;
}

/** 状態の遷移 (state-machine) */
export interface GenericTransition {
  from: string;
  to: string;
  trigger: string;
  guard?: string;
  /** 遷移できる条件の式 (#1646)。@row.<カラム>・@setting.<名前>・@identity.<名前>・@inputs.<名前> を読む。生成の store が判定する */
  guardExpression?: string;
  processFlowId?: string;
  actionId?: string;
  /** 人が画面から起こせる遷移か (#1636)。カンバンで引いて動かせるのは、この印のある遷移だけ */
  manual?: boolean;
  description?: string;
}

/** 要件の目標値 (requirement) */
export interface GenericMeasure {
  metric: string;
  operator: "<=" | "<" | ">=" | ">" | "==";
  value: number;
  unit?: string;
  percentile?: string;
}

/** ジョブの実行の時刻 (job-definition) */
export interface GenericSchedule {
  /** startup = アプリの起動のときに 1 度 (#1633) / stream = 外の流れ (SSE) につなぎ続ける (#1632) */
  kind: "cron" | "interval" | "event" | "manual" | "startup" | "stream";
  expression?: string;
  timezone?: string;
  /** stream のつなぐ先 (外部システムの目録のキー) */
  systemRef?: string;
  /** stream の流れの道 (baseUrl からの相対) */
  path?: string;
  /** stream で、出来事の名前ごとに動かす処理フロー (無い名前はジョブの processFlowId) */
  events?: GenericStreamEvent[];
}

/** stream の出来事 1 つと、それを受ける処理フロー */
export interface GenericStreamEvent {
  event: string;
  processFlowId: string;
}

/** DB の関数の引数 (db-function) */
export interface GenericDbFunctionParam {
  name: string;
  /** SQL の型の文字列 (integer・text・numeric(10,2) など) */
  type: string;
}

/** ジョブの再実行の方針 (job-definition) */
export interface GenericRetry {
  maxAttempts: number;
  backoff?: "none" | "fixed" | "exponential";
  intervalSeconds?: number;
}

export interface GenericDefinition {
  $schema?: string;
  kind: GenericDefinitionKind;
  name: string;
  purpose: string;
  responsibilities: string[];
  targets: GenericDefinitionTarget[];
  fields?: GenericField[];
  operations?: GenericOperation[];
  relations?: GenericRelation[];
  constraints?: string[];
  mappingHints?: Record<string, unknown>;
  /** state-machine */
  states?: GenericState[];
  transitions?: GenericTransition[];
  stateColumn?: { tableId: string; columnId: string };
  /** seed-data */
  tableId?: string;
  rows?: Array<Record<string, unknown>>;
  /** job-definition / requirement */
  processFlowId?: string;
  /** requirement */
  measure?: GenericMeasure;
  /** job-definition */
  schedule?: GenericSchedule;
  retry?: GenericRetry;
  /** job-definition: 同時に動かさない組の名前 (#1645)。同じ名前のジョブは 1 つずつ動く */
  exclusionGroup?: string;
  /** 説明 (db-function) */
  description?: string;
  /** db-function (#1687): 引数・返りの型・印・言語・本体。対象は PostgreSQL だけ */
  params?: GenericDbFunctionParam[];
  returns?: string;
  volatility?: "immutable" | "stable" | "volatile";
  language?: "sql" | "plpgsql";
  /** 本体の SQL。文字列 1 つか行の配列 (読むときは textOf) */
  body?: string | string[];
  /** design-tokens (#1859): 色の役割 (明・暗)・字・余白・角・押せる大きさ・押した反応。全部省ける。型と読み方は @harmony/shared の designTokens */
  colors?: Record<string, GenericDesignTokenColor>;
  fontFamily?: string;
  typeScale?: Partial<Record<"small" | "body" | "h3" | "h2" | "h1", number>>;
  spacing?: Partial<Record<"xs" | "sm" | "md" | "lg" | "xl", number>>;
  radius?: Partial<Record<"small" | "medium" | "large", number>>;
  touchTarget?: { minSize?: number };
  pressed?: { effect?: "darken" | "opacity" | "scale" | "none"; durationMs?: number };
}

/** 見た目の決めごとの色 1 つ (design-tokens の colors の値。#1859) */
export interface GenericDesignTokenColor {
  light: string;
  dark?: string;
  description?: string;
}

export interface DataContractDefinition extends GenericDefinition {
  kind: "data-contract";
}

export interface ExceptionTypeDefinition extends GenericDefinition {
  kind: "exception-type";
}

export const GENERIC_DEFINITION_KINDS: GenericDefinitionKind[] = [
  "data-contract",
  "domain-type",
  "exception-type",
  "application-rule",
  "validation-rule",
  "ui-behavior",
  "runtime-policy",
  "component-definition",
  "constants",
  "message",
  "domain-event",
  "log-event",
  "log-config",
  "dialog",
  "message-area",
  "options",
  "global",
  "state-machine",
  "seed-data",
  "requirement",
  "job-definition",
  "db-function",
  "design-tokens",
];

export const GENERIC_DEFINITION_KIND_LABELS: Record<GenericDefinitionKind, string> = {
  "data-contract": "データ契約",
  "domain-type": "ドメイン型",
  "exception-type": "例外型",
  "application-rule": "アプリケーションルール",
  "validation-rule": "業務検証ルール",
  "ui-behavior": "UI ビヘイビア",
  "runtime-policy": "ランタイムポリシー",
  "component-definition": "コンポーネント定義",
  constants: "定数集",
  message: "メッセージ",
  "domain-event": "ドメインイベント",
  "log-event": "ログイベント",
  "log-config": "ログ設定",
  dialog: "ダイアログ",
  "message-area": "メッセージエリア",
  options: "選択肢",
  global: "グローバル設定",
  "state-machine": "状態遷移",
  "seed-data": "初期データ",
  requirement: "非機能要件",
  "job-definition": "ジョブ",
  "db-function": "DB の関数",
  "design-tokens": "見た目の決めごと",
};

export const GENERIC_DEFINITION_TARGETS: GenericDefinitionTarget[] = [
  "backend",
  "frontend",
  "shared",
  "runtime",
];

export const GENERIC_DEFINITION_TARGET_LABELS: Record<GenericDefinitionTarget, string> = {
  backend: "バックエンド",
  frontend: "フロントエンド",
  shared: "共有",
  runtime: "ランタイム",
};

export const GENERIC_DEFINITION_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]*$/;

export interface GenericDefinitionSummary {
  kind: GenericDefinitionKind;
  name: string;
  purpose: string;
  targets: GenericDefinitionTarget[];
  fieldCount: number;
}
