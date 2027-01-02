/**
 * v3 ProcessFlow 型定義 (`schemas/v3/process-flow.v3.schema.json` と 1:1 対応)
 *
 * - root 4 セクション: meta / context / actions / authoring
 * - 26 step variants (validation / dbAccess / externalSystem / componentCall / commonProcess /
 *   screenTransition / displayUpdate / branch / loop / loopBreak / loopContinue / jump / compute /
 *   return / log / audit / setGlobal / workflow / transactionScope / eventPublish / eventSubscribe /
 *   closing / cdc / aiCall / aiAgent / extension)  ※ componentCall (#1067) / aiCall / aiAgent (#940) /
 *   setGlobal (#1322 Phase B-3e) を含む
 * - WorkflowApprover.order semantics (#539 R5-2) を JSDoc で明示
 * - datetime 算術 duration() 推奨 (#539 R5-3) を JSDoc で明示
 *
 * 参考: schemas/v3/process-flow.v3.schema.json
 */

import type {
  Authoring,
  Description,
  DisplayName,
  EntityMeta,
  ErrorCode,
  EventTopic,
  TemplateString,
  FieldType,
  Identifier,
  LocalId,
  Maturity,
  Mode,
  MultilineText,
  Note,
  ProcessFlowId,
  ScreenId,
  StructuredField,
  TableColumnRef,
  TableId,
  Timestamp,
} from "./common";

// ─── ProcessFlowKind ───────────────────────────────────────────────────────

/** ProcessFlow の組み込み種別。 */
export type BuiltinProcessFlowKind = "screen" | "batch" | "scheduled" | "system" | "common" | "other";

/**
 * ProcessFlow の種別。組み込み + 拡張 (namespace:kindName)。
 * 拡張パターン: `^[a-z][a-z0-9_-]*:[a-z][a-zA-Z0-9]*$`
 */
export type ProcessFlowKind = BuiltinProcessFlowKind | string;

// ─── Sla ──────────────────────────────────────────────────────────────────

/** SLA / Timeout 設定。ProcessFlow / Action / Step の 3 レベルで使用可。 */
export interface Sla {
  timeoutMs?: number;
  onTimeout?: "throw" | "continue" | "compensate" | "log";
  errorCode?: ErrorCode;
  warningThresholdMs?: number;
  p95LatencyMs?: number;
}

// ─── Meta ─────────────────────────────────────────────────────────────────

/** ProcessFlow の identity と運用設定。EntityMeta + ProcessFlow 固有。 */
export interface ProcessFlowMeta extends EntityMeta {
  /** RFC #1284: ProcessFlow 業務識別子 (kebab-case)。EntityMeta.id の narrow brand override。 */
  id: ProcessFlowId;
  // uuid / name / description / version / maturity / createdAt / updatedAt は EntityMeta から継承
  // ProcessFlow 固有 (#1263 Phase X1: kind → flowType に rename)
  flowType: ProcessFlowKind;
  /** flowType='screen' の場合に紐付く Screen の EntityId (kebab-case)。 */
  screenId?: ScreenId;
  /** ProcessFlow が公開する API のバージョン (例: `v1`, `2026-04-25`)。 */
  apiVersion?: string;
  mode?: Mode;
  sla?: Sla;
  /** 主たる呼び出し元 (#624、任意、designer 補完精度向上用)。 */
  primaryInvoker?: PrimaryInvoker;
}

/**
 * 処理フローの主たる呼び出し元 (#624 / #1019)。任意メタ情報、実行時には参照されない。
 * 副次的呼び出し (他画面 / batch / 他フロー) は宣言不要 — 画面項目側 events[].handlerFlowId
 * のみで成立する。actionId は省略時 actions[0] 解釈 (1-action 処理フロー前提、validator 担保)。
 * 現状は kind='screen-item-event' のみ対応 (将来拡張余地あり)。
 */
export type PrimaryInvoker = {
  kind: "screen-item-event";
  screenId: ScreenId;
  itemId: string;
  eventId: string;
  /** 主たる呼び出し対象の action id (#1019、actions[].id)。省略時 actions[0]。 */
  actionId?: LocalId;
};

// ─── Context (catalogs / ambientVariables / health / readiness / resources) ──

/** エラーコード catalog エントリ。 */
export interface ErrorCatalogEntry {
  httpStatus?: number;
  defaultMessage?: string;
  /** Action.responses[].id 参照。 */
  responseId?: LocalId;
  description?: Description;
  /** Generic Definition Catalog の exception-type 参照 (#1066)。形式: 'generic-definitions/exception-type/<Name>'。 */
  exceptionTypeRef?: string;
}

/** 外部システム認証種別 (process-flow.v3 ExternalAuth.kind enum と完全一致、7 値)。
 *  iamRole / azureAd は #867 / #939 で AWS Bedrock / Azure OpenAI 認証用に追加。 */
export type ExternalAuthKind = "bearer" | "basic" | "apiKey" | "oauth2" | "iamRole" | "azureAd" | "none";

/** 外部システム認証定義 (旧 ENV: / SECRET: 形式は v3 廃止、@secret.<key> 推奨)。 */
export interface ExternalAuth {
  kind: ExternalAuthKind;
  /** `@secret.<key>` 推奨。 */
  tokenRef?: string;
  headerName?: string;
  /** kind=oauth2 の client credentials: 鍵の取り先 (トークンエンドポイント)。#1631 */
  tokenUrl?: string;
  /** kind=oauth2 の client credentials: audience (任意) */
  audience?: string;
  /** kind=oauth2 の client credentials: scope (空白区切り。任意) */
  scope?: string;
  /** kind=oauth2 の client credentials: client の id の参照 (`@secret.<key>`) */
  clientIdRef?: string;
  /** kind=oauth2 の client credentials: client の secret の参照 (`@secret.<key>`) */
  clientSecretRef?: string;
}

/** リトライポリシー。 */
export interface RetryPolicy {
  maxAttempts: number;
  backoff?: "fixed" | "exponential";
  initialDelayMs?: number;
}

/** 外部システム catalog エントリ。 */
export interface ExternalSystemCatalogEntry {
  name: DisplayName;
  baseUrl?: string;
  /** OpenAPI spec への URL または相対パス。 */
  openApiSpec?: string;
  auth?: ExternalAuth;
  timeoutMs?: number;
  retryPolicy?: RetryPolicy;
  headers?: Record<string, string>;
  description?: Description;
}

/** Secrets catalog エントリ。 */
export interface SecretEntry {
  source: "env" | "vault" | "file";
  /** source ごとの参照名 (env=環境変数名 / vault=path / file=パス)。 */
  name: string;
  description?: Description;
  rotationDays?: number;
  lastRotatedAt?: Timestamp;
  /** 環境別の参照式 (vault://... / env://... 等)。実値は含まない。 */
  values?: Record<string, string>;
}

/** 環境変数 catalog エントリ。 */
export interface EnvVarEntry {
  type: "string" | "number" | "boolean";
  description?: Description;
  /** 環境別の値 (キー: dev/staging/prod 等)。 */
  values?: Record<string, unknown>;
  default?: unknown;
}

/** バリデーションルール (DomainEntry.constraints / ValidationStep.rules で使用)。 */
export interface ValidationRule {
  /** 対象フィールドパス (例: `email`, `items[*].quantity`)。 */
  field: string;
  type: "required" | "regex" | "maxLength" | "minLength" | "range" | "enum" | "custom";
  /**
   * 違反時の振る舞い。`Step.kind` 等の discriminator と多義性回避のため `severity` と命名 (旧 `kind` から rename)。
   * - `error`: エラー表示しブロック
   * - `msg`: メッセージのみ表示続行可
   * - `noaccept`: 値を受け付けない
   * - `default`: 既定値設定
   */
  severity?: "error" | "msg" | "noaccept" | "default";
  pattern?: string;
  /** `@conv.regex.<key>` 参照。 */
  patternRef?: string;
  length?: number;
  min?: number;
  max?: number;
  /** `@conv.limit.<key>` 参照。 */
  minRef?: string;
  /** `@conv.limit.<key>` 参照。 */
  maxRef?: string;
  /** `@conv.limit.<key>` 参照 (length の代替)。loader 段階で integer 値に展開される。 */
  lengthRef?: string;
  values?: string[];
  condition?: TemplateString;
  /** 違反メッセージ (`@conv.msg.<key>` 推奨)。 */
  message?: string;
  /** Generic Definition Catalog の exception-type 参照 (#1066)。形式: 'generic-definitions/exception-type/<Name>'。severity='error' 時に違反を業務例外として throw する際の意味論を catalog から引く。 */
  exceptionTypeRef?: string;
}

/** ドメイン型 catalog エントリ。 */
export interface DomainEntry {
  type: FieldType;
  constraints?: ValidationRule[];
  /** UI 表示ヒント (例: `email`, `tel`, `textarea`)。 */
  uiHint?: string;
  /** 単位 (例: 通貨 `JPY`、`kg`)。 */
  unit?: string;
  /** 小数の丸め規則。half-up=四捨五入 / half-even=銀行丸め / down=切り捨て / up=切り上げ / none=丸めない。 */
  rounding?: "half-up" | "half-even" | "down" | "up" | "none";
  description?: Description;
}

/** 組み込み関数 catalog エントリ。 */
export interface FunctionEntry {
  /** 関数シグネチャ (例: `formatCurrency(amount: number, currency: string): string`)。 */
  signature: string;
  returnType: string;
  description: Description;
  examples?: string[];
}

/** イベント pub/sub catalog エントリ。 */
export interface EventEntry {
  description?: Description;
  /** ペイロードの JSON Schema (draft 2020-12)。 */
  payload?: Record<string, unknown>;
}

/**
 * AI モデルエンドポイント定義 (#1142 同根の schema sync ギャップ吸収)。
 * 1 エントリ = 1 provider+model+認証の組合せ。step 側は modelRef でキー参照することで
 * provider 切替を catalog 編集に閉じ込める (LangChain / Camunda / Azure Foundry 等の業界共通パターン)。
 *
 * 対応 schema: schemas/v3/process-flow.v3.schema.json#/$defs/ModelEndpointEntry
 */
export interface ModelEndpointEntry {
  /**
   * AI provider 識別子。
   * 組み込み 6 種 (anthropic / openai / google / aws-bedrock / ollama / azure-openai) または
   * 拡張 (`namespace:provider` 形式)。
   */
  provider:
    | "anthropic"
    | "openai"
    | "google"
    | "aws-bedrock"
    | "ollama"
    | "azure-openai"
    | string;
  /** プロバイダー固有のモデル ID (例: 'claude-opus-5-6' / 'claude-sonnet-5-6' / 'claude-haiku-5-5' / 'gpt-4o' / 'llama3.1:70b')。 */
  model: string;
  /** API base URL (Ollama / Azure OpenAI / 自前 BYO endpoint で必須)。 */
  endpoint?: string;
  /** 認証方式 (tokenRef は @secret.<key> 形式で参照)。 */
  auth?: ExternalAuth;
  /** step 側で未指定時に適用するデフォルトパラメータ (step 側 parameters が優先)。 */
  defaults?: AiInferenceParameters;
  /** プライマリ呼び出し失敗時の fallback endpoint key (modelEndpoints 内の別キー参照)。 */
  fallback?: string;
  description?: Description;
}

/** ProcessFlow 内 catalog 群を階層化集約。 */
export interface Catalogs {
  /** エラーコード catalog。キー: ErrorCode (UPPER_SNAKE)。 */
  errors?: Record<string, ErrorCatalogEntry>;
  /** 外部システム catalog。キー: systemId (Identifier / camelCase)。 */
  externalSystems?: Record<string, ExternalSystemCatalogEntry>;
  /** Secrets catalog。キー: secretKey (Identifier / camelCase)。 */
  secrets?: Record<string, SecretEntry>;
  /** 環境変数 catalog。キー: EnvVarKey (UPPER_SNAKE)。 */
  envVars?: Record<string, EnvVarEntry>;
  /** ドメイン型 catalog。キー: ドメイン名 (PascalCase)。 */
  domains?: Record<string, DomainEntry>;
  /** 組み込み関数 catalog。キー: 関数名 (Identifier / camelCase)。 */
  functions?: Record<string, FunctionEntry>;
  /** イベント catalog。キー: EventTopic (dot.lowercase + underscore)。 */
  events?: Record<string, EventEntry>;
  /** AI モデルエンドポイント catalog。キー: endpointKey (Identifier / camelCase)。 */
  modelEndpoints?: Record<string, ModelEndpointEntry>;
}

/** 健全性チェック 1 件。 */
export interface HealthCheck {
  name: DisplayName;
  kind: "db" | "http" | "custom";
  target?: string;
  timeout?: number;
}

/** 健全性チェックグループ。 */
export interface HealthCheckGroup {
  checks: HealthCheck[];
}

/** Readiness チェックグループ。 */
export interface ReadinessCheckGroup {
  checks: HealthCheck[];
  minimumPassCount?: number;
}

/** リソース割当 (CPU / Memory)。 */
export interface ResourceQuota {
  request?: string;
  limit?: string;
}

/** リソース要件。 */
export interface ResourceRequirements {
  cpu?: ResourceQuota;
  memory?: ResourceQuota;
  dbConnections?: number;
  timeout?: number;
}

/** 実行に必要な参照情報 (catalog 群 / ambient / 健全性 / リソース)。 */
export interface Context {
  catalogs?: Catalogs;
  /** ミドルウェア由来の自動注入変数 (`@requestId` / `@traceId` 等)。@fieldErrors 暗黙束縛は #1221 で廃止。 */
  ambientVariables?: StructuredField[];
  /** 規約カタログ defaults の本フロー固有 override。 */
  ambientOverrides?: Record<string, string>;
  health?: HealthCheckGroup;
  readiness?: ReadinessCheckGroup;
  resources?: ResourceRequirements;
}

// ─── ActionDefinition / HttpRoute / HttpResponseSpec ────────────────────

/** Action の HTTP route。 */
export interface HttpRoute {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** URL パターン。例: `/api/orders`, `/api/orders/:id` */
  path: string;
  auth?: "required" | "optional" | "none";
}

/** Action.trigger (組み込み + 拡張)。 */
export type ActionTrigger =
  | "click"
  | "submit"
  | "select"
  | "change"
  | "load"
  | "timer"
  | "auto"
  | "other"
  | string; // namespace:kind 形式の拡張

/** Response body schema (typeRef または inline schema の oneOf)。 */
export type BodySchema =
  | { typeRef: string; schema?: never }
  | { schema: Record<string, unknown>; typeRef?: never };

/** 流し (SSE) の応答: 上流の流しを中継し、行ごとに手書きの関数を当てる。shared/src/screenStream.ts と同じ形 */
export type ResponseStream = import("@harmony/shared").ResponseStream;

/** HTTP response 仕様。 */
export interface HttpResponseSpec {
  /** Response ID (例: `201-created`, `400-validation`)。 */
  id: LocalId;
  status: number;
  contentType?: string;
  bodySchema?: BodySchema;
  description?: Description;
  /** 発生条件 (人間向け説明)。 */
  when?: string;
  /** この応答が流し (SSE) のとき、中身の作り方 (#1635 の 2 段目)。contentType は text/event-stream。 */
  stream?: ResponseStream;
}

/** Action 1 件の定義。 */
export interface ActionDefinition {
  id: LocalId;
  name: DisplayName;
  trigger: ActionTrigger;
  /** GrapesJS の DOM 要素 ID (画面側からの紐付け用)。 */
  elementRef?: string;
  description?: Description;
  inputs?: StructuredField[];
  outputs?: StructuredField[];
  maturity?: Maturity;
  sla?: Sla;
  /** `@conv.permission.<key>` または permission キー名。 */
  requiredPermissions?: string[];
  httpRoute?: HttpRoute;
  /** `mandatory` = 取引の中でだけ呼ばれる処理 (Spring の MANDATORY。#1686)。 */
  transaction?: "mandatory";
  responses?: HttpResponseSpec[];
  steps: Step[];
}

// ─── StepBaseProps (全 Step variant 共通) ──────────────────────────────

/** outputBinding.transformations の 1 エントリ。SELECT 結果列の型変換指示。 */
export interface OutputBindingTransformation {
  /** 変換対象の column 名 (SELECT alias 名)。例: "itemCount"、"totalAmount"。 */
  field: string;
  /**
   * 変換後の型。
   * - integer: parseInt
   * - float: parseFloat
   * - boolean: truthy 判定
   * - date: new Date
   * - json: JSON.parse
   */
  type: "integer" | "float" | "boolean" | "date" | "json";
}

/**
 * Step 結果の outputBinding (構造化のみ、v3 で string 短縮形廃止)。
 * #1263 Phase X2 (#1264 verdict 観点 4): TransactionScopeStep で使用する場合は `expose` field で
 * TX 外参照可な値を明示宣言する。
 */
export interface OutputBinding {
  /** 結果変数名 (Identifier / camelCase)。 */
  name: Identifier;
  /** 結果変数の呼び名 (例: 「取引先」)。「流れ」表示で名前の代わりに出す。実行には影響しない (#1530)。 */
  label?: string;
  /** 結果の形。one=1 件 / list=0 件以上の一覧。省略時は推定 (断定しない)。check_design が使い方との食い違いを見つける。 */
  shape?: "one" | "list";
  /** 代入方式。assign=上書き / accumulate=数値加算 / push=配列追加。既定: assign。 */
  operation?: "assign" | "accumulate" | "push";
  /** accumulate / push 時の初期値。JSON 値 (例: 0, []) または式文字列。 */
  initialValue?: unknown;
  /**
   * TransactionScopeStep 専用 (#1264 verdict 観点 4 / #1267 Round 7 option C で拡張)。
   * TX 外 (親 scope) から参照可能な key の明示宣言。Identifier (lowerCamelCase) の配列で、
   * 以下を指定可:
   *
   * **予約値** (全 TX で常に利用可能、expose に明示宣言不要):
   * - `committed`: `@var.action.<name>.committed` (boolean、TX commit 成否)
   * - `error`: `@var.action.<name>.error` (`{code, message}`、rollback 時のみ)
   * - `diagnostics`: `@var.action.<name>.diagnostics` (TX 実行 metrics)
   *
   * **任意 inner var 名**: TX 内 step の outputBinding.name を expose に列挙すると、
   * TX 外から `@var.action.<txName>.<innerVar>.<field>` で参照可能になる。
   *
   * **canonical access form**: TX 外参照は `@var.action.<txName>.<key>` または shorthand
   * `@<txName>.<key>` のみ。TX 内 inner var の `@<innerVar>` 直接参照は禁止
   * (validator Check 32 で静的検出)。
   */
  expose?: string[];
  /**
   * 結果列の型変換指示。runtime が SELECT 結果を binding に格納する前に各 field の型を変換する。
   * SQL 方言 (PG COUNT(*)→bigint→string、SUM(...)→decimal→string 等) を吸収する責務を
   * フレームワーク側に持たせ、SQL を DB 中立に保つ。SQL 側に CAST(...) を書く必要がなくなる。
   */
  transformations?: OutputBindingTransformation[];
}

/** 外部呼び出しチェーン (multi-phase external system call)。 */
export interface ExternalChain {
  chainId: LocalId;
  phase: "authorize" | "capture" | "cancel" | "other";
}

/**
 * Step の失敗系挙動を集約する object (#1263 Phase X3 / #1254 件 2 案 D)。
 * outcomes / rollbackOn / retryPolicy / onTimeout を 1 object に統一し schema 浅 nest 化。
 * step kind に応じて意味のある subset のみ使用する (validator が semantic 妥当性を判定)。
 */
export interface ErrorHandling {
  /** 成功 / 失敗 / timeout 時の挙動分岐。ExternalSystemStep / AiCallStep / AiAgentStep / TransactionScopeStep で意味あり。 */
  outcomes?: ExternalCallOutcomes;
  /** TX rollback を引き起こす error code 集合 (TransactionScopeStep のみ)。 */
  rollbackOn?: ErrorCode[];
  /** 再試行ポリシー。外部呼び出し系 step (ExternalSystemStep / AiCallStep / AiAgentStep) で意味あり。 */
  retryPolicy?: RetryPolicy;
  /** timeout 時挙動。WorkflowStep.onTimeout (Step[]) とは別概念。step 単位の timeout 結果分岐。 */
  onTimeout?: "throw" | "continue" | "compensate" | "log";
}

/**
 * 全 Step variant 共通のプロパティ集合。
 * 各 variant は本定義を allOf でマージし、固有プロパティを追加 + unevaluatedProperties: false で閉じる。
 *
 * #1263 Phase X3 (#1254 件 5): `lineage` field 削除 (AST 解析で復元可能、保守コスト高)。
 * #1263 Phase X3 (#1254 件 2): 失敗系 field (outcomes / rollbackOn / retryPolicy / onTimeout) を
 * `errorHandling` object に集約、`runIf` / `tryCatch` 分岐は独立 (lifecycle 順表示:
 * pre `runIf` → main → post `errorHandling`)。
 */
export interface StepBaseProps {
  id: LocalId;
  description?: Description;
  /**
   * この工程から、新しい見出し (区切り) を始める。「流れ」表示で見出しの帯になる (最上位の工程のみ)。
   * 実行には影響しない。docs/spec/process-flow-story-view.md (#1530)
   */
  heading?: string;
  notes?: Note[];
  maturity?: Maturity;
  sla?: Sla;
  /** 実行条件式 (pre 評価)。false なら本 step を skip。lifecycle 上は `errorHandling` (post) と独立。 */
  runIf?: TemplateString;
  requiredPermissions?: string[];
  outputBinding?: OutputBinding;
  /** Saga 補償対象の Step.id 参照。 */
  compensatesFor?: LocalId;
  externalChain?: ExternalChain;
  /** 配下の工程 (入れ子)。親の本体の処理のあと配列順に実行。docs/spec/process-flow-substeps.md (#1487) */
  subSteps?: Step[];
  /**
   * 失敗系挙動の集約 object (#1263 Phase X3 / #1254 件 2 案 D)。
   * step kind に応じて意味的に有効な subset のみ使用 (例: rollbackOn は transactionScope のみ、
   * retryPolicy は外部呼び出し系のみ)。UI lifecycle 順表示で post セクション扱い。
   */
  errorHandling?: ErrorHandling;
}

// ─── ValidationStep ─────────────────────────────────────────────────────

/** ValidationStep 内インライン分岐。 */
export interface ValidationInlineBranch {
  /** OK 時の後続 step 列。 */
  ok: Step[];
  /** NG 時の後続 step 列。 */
  ng: Step[];
  ngJumpTo?: LocalId;
  /** NG 時の Response.id 参照。 */
  ngResponseId?: LocalId;
  ngBodyExpression?: TemplateString;
  /** NG 時に eventPublish を実行してから ngResponseId を返す。 */
  ngEventPublish?: {
    topic: EventTopic;
    payload: TemplateString;
  };
}

export interface ValidationStep extends StepBaseProps {
  kind: "validation";
  description: Description;
  /** 人間向けバリデーション概要。 */
  conditions?: string;
  rules?: ValidationRule[];
  /** rules[] 結果格納変数名。#1221 で必須化 (旧 '@fieldErrors' 暗黙束縛は廃止)。慣習: `fieldErrors`。 */
  fieldErrorsVar: Identifier;
  inlineBranch?: ValidationInlineBranch;
}

// ─── DbAccessStep ───────────────────────────────────────────────────────

/** DB 操作。組み込み + 拡張 (namespace:UPPER_SNAKE)。 */
export type DbOperation =
  | "SELECT"
  | "INSERT"
  | "UPDATE"
  | "DELETE"
  | "MERGE"
  | "LOCK"
  | string; // namespace:UPPER_SNAKE

/** 影響行数チェック。 */
export interface AffectedRowsCheck {
  operator: ">" | ">=" | "=" | "<" | "<=";
  expected: number;
  onViolation: "throw" | "abort" | "log" | "continue";
  errorCode?: ErrorCode;
  description?: Description;
}

/** キャッシュヒント。 */
export interface CacheHint {
  ttlSeconds: number;
  key?: TemplateString;
  invalidateOn?: EventTopic[];
  description?: Description;
}

/**
 * DB アクセス step。#1263 Phase X3 (#1254 件 5):
 * - `lineage` field 削除 (StepBaseProps から削除済み)
 * - `naturalQuery` 自然言語 SQL 追加 (dual representation)
 * - maturity-aware: `maturity: "draft"` で naturalQuery のみ可 (sql 省略可)、
 *   `maturity: "committed"` で sql 必須 (validator Check 33 で enforce)
 */
export interface DbAccessStep extends StepBaseProps {
  kind: "dbAccess";
  description: Description;
  /** 対象 Table の EntityId (kebab-case。物理名直書きは v3 廃止)。 */
  tableId: TableId;
  operation: DbOperation;
  /** 対象フィールド (人間向け簡易表記)。 */
  fields?: string;
  /** 完全 SQL 文 (式補間は @<var> / @conv.* / @env.* 等)。`maturity: "committed"` で必須、`draft` で省略可。長い SQL は行の配列でも書ける (#1686)。 */
  sql?: MultilineText;
  /**
   * 自然言語による SQL 記述 (#1263 Phase X3 / #1254 件 5)。設計初期の dual representation で AI が後で
   * 実 SQL に変換する想定。例: `"在庫数を product_id で取得"` / `"カート明細を customer_id で SELECT、店舗情報と JOIN"`。
   * `maturity: "draft"` の段階で sql の代わりに記述可能、`committed` で実 SQL に変換必須
   * (validator Check 33 で enforce)。
   */
  naturalQuery?: MultilineText;
  /** 一括 INSERT 時に VALUES に展開する配列変数の式。 */
  bulkValues?: TemplateString;
  affectedRowsCheck?: AffectedRowsCheck;
  cache?: CacheHint;
}

// ─── ExternalSystemStep ─────────────────────────────────────────────────

/** Arazzo 互換の成功判定条件。 */
export interface Criterion {
  type: "simple" | "regex" | "jsonpath" | "xpath";
  /** Arazzo Runtime Expression ($ 記法) 推奨。 */
  expression: string;
  context?: string;
}

/** 外部 HTTP 呼び出しの記述。 */
export interface ExternalHttpCall {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  query?: Record<string, string>;
  body?: TemplateString;
}

/** 外部呼び出しの結果分岐定義。 */
export interface ExternalCallOutcomeSpec {
  action: "continue" | "abort" | "compensate";
  description?: Description;
  jumpTo?: LocalId;
  sideEffects?: NonReturnStep[];
  sameAs?: "success" | "failure" | "timeout";
}

/** 外部呼び出し結果の 3 分岐 (success / failure / timeout)。 */
export interface ExternalCallOutcomes {
  success?: ExternalCallOutcomeSpec;
  failure?: ExternalCallOutcomeSpec;
  timeout?: ExternalCallOutcomeSpec;
}

/** Circuit breaker config。 */
export interface CircuitBreakerConfig {
  failureThreshold: number;
  timeout: number;
  halfOpenMaxCalls?: number;
}

/** Bulkhead config。 */
export interface BulkheadConfig {
  maxConcurrent: number;
  maxWait?: number;
}

export interface ExternalSystemStep extends StepBaseProps {
  kind: "externalSystem";
  description: Description;
  /** ProcessFlow.context.catalogs.externalSystems のキー参照 (Identifier / camelCase)。 */
  systemRef: Identifier;
  httpCall?: ExternalHttpCall;
  /** OpenAPI operation 参照 (例: `/v1/payment_intents POST`)。 */
  operationRef?: string;
  operationId?: string;
  /** OpenAPI request body schema への JSON Pointer。 */
  requestBodyRef?: string;
  responseRef?: string;
  timeoutMs?: number;
  circuitBreaker?: CircuitBreakerConfig;
  bulkhead?: BulkheadConfig;
  fireAndForget?: boolean;
  auth?: ExternalAuth;
  idempotencyKey?: TemplateString;
  headers?: Record<string, string>;
  apiVersion?: string;
  cache?: CacheHint;
  successCriteria?: Criterion[];
  /** 応答の後処理: 秘密らしい行を伏せる・文字を置き換える (#1653)。応答を受け取った直後に当てる。 */
  responseRedaction?: ResponseRedaction;
}

/**
 * 外部システムの応答の伏せ字 (#1653)。応答の中の文字列を行ごとに見て、型か決まった型の組に合う行を伏せる。
 * 意味の正本は @harmony/shared の applyResponseRedaction。仕様: docs/spec/process-flow-external-system.md
 */
export interface ResponseRedaction {
  /** 決まった型の組。secretLike = 秘密らしい語・鍵の形 (語がある行を丸ごと伏せる) / secretAssign = 秘密らしい名前に値の代入がある行・鍵の形の行だけ伏せる (説明の文・条件文・使用量は残す) */
  preset?: "secretLike" | "secretAssign";
  /** 伏せる型 (正規表現。フラグは書かない) */
  patterns?: string[];
  /** patterns で大文字と小文字を区別しない (省くと true) */
  ignoreCase?: boolean;
  /** line = 合った行を丸ごと伏せる (既定) / match = 合った所だけを置き換える (preset では、値と鍵の形の並びだけ。名前は残る) */
  scope?: "line" | "match";
  /** 置き換える文字 (省くと「[伏せた]」) */
  replacement?: string;
  /** 見る欄 (応答の本体からの道)。省くと応答の中の文字列をすべて */
  fields?: string[];
  /** 端末の画面の文字として扱う (色の指定だけ残し、ほかの制御の並びを落として見分ける) */
  terminal?: boolean;
}

// ─── 残り step variants ────────────────────────────────────────────────

/**
 * 他 ProcessFlow (kind='common') を呼び出す step。
 * #1263 Phase X2 (#1264 verdict 観点 3): `returnMapping` 廃止、
 * StepBaseProps.outputBinding (`{ name }`) で 1 object bind に統一。
 */
export interface CommonProcessStep extends StepBaseProps {
  kind: "commonProcess";
  description: Description;
  /** 呼び出し先 ProcessFlow の EntityId (kebab-case。kind='common' の他フロー)。 */
  refId: ProcessFlowId;
  /** 呼び先 inputs 名 → 引数式の対応。 */
  argumentMapping?: Record<string, TemplateString>;
}

/**
 * ProcessFlow 内で Generic Definition Catalog の component-definition を呼び出す step (#1066)。
 * #1263 Phase X2 (#1264 verdict 観点 3): `returnMapping` 廃止、
 * StepBaseProps.outputBinding (`{ name }`) で 1 object bind に統一。
 */
export interface ComponentCallStep extends StepBaseProps {
  kind: "componentCall";
  description: Description;
  /** Generic Definition Catalog の component-definition への参照 (例: "generic-definitions/component-definition/OrderValidator")。 */
  componentRef: string;
  /** 呼び出す operation 名 (component-definition の operations[].name と一致)。 */
  operation?: string;
  /** 呼び先 inputs 名 → 引数式の対応。 */
  argumentMapping?: Record<string, TemplateString>;
}

export interface ScreenTransitionStep extends StepBaseProps {
  kind: "screenTransition";
  description: Description;
  targetScreenId: ScreenId;
}

export interface DisplayUpdateStep extends StepBaseProps {
  kind: "displayUpdate";
  description: Description;
  /** 更新対象 (式 / DOM / variable)。 */
  target: string;
}

/**
 * Branch 1 件 (kind=expression 等の discriminated union)。
 * #1263 Phase X2 (#1264 verdict 観点 3): tryCatch variant に `errorVar` (catch block 内で
 * error 全体を bind する変数名) を追加。
 */
export type BranchCondition =
  | { kind: "expression"; expression: TemplateString }
  | {
      kind: "tryCatch";
      errorCode: ErrorCode;
      /**
       * catch block 内で tryCatch error 全体を bind する変数名 (#1264 verdict 観点 3)。
       * 指定時は branch.steps 配下で `@var.<errorVar>` (例: `@var.caughtError.code`、
       * `@var.caughtError.message`) として参照可能。
       * 専用 scope を持たず、enclosing scope に named binding として導入される。
       */
      errorVar?: Identifier;
      description?: Description;
    }
  | { kind: "affectedRowsZero"; stepId?: LocalId; description?: Description }
  | {
      kind: "externalOutcome";
      stepId?: LocalId;
      outcome: "success" | "failure" | "timeout";
      description?: Description;
    };

export interface Branch {
  id: LocalId;
  /** 1 文字大文字 (A/B/C...)。 */
  code: string;
  label?: DisplayName;
  condition: BranchCondition;
  steps: Step[];
}

export interface ElseBranch {
  id: LocalId;
  /** 通常 'X' 等の最終枠を使用。 */
  code: string;
  label?: DisplayName;
  description?: Description;
  steps: Step[];
}

export interface BranchStep extends StepBaseProps {
  kind: "branch";
  description: Description;
  branches: Branch[];
  elseBranch?: ElseBranch;
  /** tryCatch 分岐の try 範囲となる Step.id 列。 */
  tryScope?: LocalId[];
}

export interface LoopStep extends StepBaseProps {
  kind: "loop";
  description: Description;
  loopKind: "count" | "condition" | "collection";
  countExpression?: TemplateString;
  conditionMode?: "continue" | "exit";
  conditionExpression?: TemplateString;
  collectionSource?: TemplateString;
  collectionItemName?: Identifier;
  /** 繰り返しの 1 行の呼び名 (例: 「明細の行」)。「流れ」表示で名前の代わりに出す。実行には影響しない (#1530)。 */
  collectionItemLabel?: string;
  /**
   * collection loop の現在 index を bind する変数名 (#1264 verdict 観点 3、#1263 Phase X2)。
   * 指定時は steps[] 配下で `@var.<collectionIndexName>` として参照可能 (0-based integer)。
   * 省略時は明示 index 参照不可 (item のみ)。
   * loop iteration ごとに fresh、外側 scope に持ち越されない。
   */
  collectionIndexName?: Identifier;
  steps: Step[];
}

export interface LoopBreakStep extends StepBaseProps {
  kind: "loopBreak";
  description: Description;
}

export interface LoopContinueStep extends StepBaseProps {
  kind: "loopContinue";
  description: Description;
}

export interface JumpStep extends StepBaseProps {
  kind: "jump";
  description: Description;
  jumpTo: LocalId;
}

export interface ComputeStep extends StepBaseProps {
  kind: "compute";
  description: Description;
  /** 計算式。長い式は行の配列でも書ける (#1686)。 */
  expression: MultilineText;
}

export interface ReturnStep extends StepBaseProps {
  kind: "return";
  description: Description;
  /** Action.responses[].id 参照。 */
  responseId?: LocalId;
  bodyExpression?: TemplateString;
}

export interface LogStep extends StepBaseProps {
  kind: "log";
  description: Description;
  level: "trace" | "debug" | "info" | "warn" | "error";
  message: string;
  category?: string;
  structuredData?: Record<string, string>;
}

export interface AuditStep extends StepBaseProps {
  kind: "audit";
  description: Description;
  /** 監査対象アクション (例: `order.confirm`)。 */
  action: string;
  resource?: { type: string; id: string };
  result?: "success" | "failure";
  reason?: string;
  sensitive?: boolean;
}

// ─── SetGlobalStep (#1322 Phase B-3e) ──────────────────────────────────

/**
 * globals catalog (`generic-definitions/global/<name>.json`) への write 操作 step。
 *
 * 参照側 `@var.global.<name>` / `@var.global.<name>.<field>` に対する書き込み entry point。
 * runtime の永続化 (in-memory / KV / DB) と lifetime 適用は target 言語の codegen 側
 * (Spring の @SessionScope / NestJS の SessionGuard 等) で実装する。
 *
 * spec: docs/spec/process-flow-variables.md §3.6 / docs/spec/generic-definition-layer.md §4.2
 */
export interface SetGlobalStep extends StepBaseProps {
  kind: "setGlobal";
  description: Description;
  /** 書き込み対象 globals catalog instance 名 (`@var.global.<name>` の `<name>` 部、PascalCase-ish)。 */
  globalName: string;
  /** 書き込み対象 field 名 (省略時は globals 全体を value で上書き)。指定時は globals.fields[].name のいずれかと一致。 */
  field?: Identifier;
  /** 書き込む値 (TemplateString)。`@var.flowParameter.x` / リテラル等。 */
  value: TemplateString;
  /** 値の寿命を上書き。省略時は globals catalog 側 (mappingHints.scope 等) の指定を採用。 */
  lifetime?: "application" | "session" | "request";
}

// ─── WorkflowStep ──────────────────────────────────────────────────────

export type WorkflowPattern =
  | "approval-sequential"
  | "approval-parallel"
  | "approval-veto"
  | "approval-quorum"
  | "approval-escalation"
  | "review"
  | "sign-off"
  | "acknowledge"
  | "branch-merge"
  | "discussion"
  | "ad-hoc";

/**
 * Workflow 承認者。
 *
 * `order` の semantics は `pattern` ごとに異なる (#539 R5-2):
 * - `approval-sequential`: 承認の**実行順序** (1, 2, 3 = 担当→課長→部長)
 * - `approval-parallel` / `branch-merge` / `approval-quorum`: 無視 (規約として全員 `order: 1`)
 * - `approval-veto`: 通常無視 (拒否権発動なので順序不要)。実装が「先着 1 reject で打ち切り」を採用するなら順序が意味を持つが、本 spec では順序非依存とする (全員 `order: 1` 推奨)
 * - `approval-escalation`: 通常 `order: 1` (escalateTo 経由で次層を表現)
 * - `review` / `sign-off` / `acknowledge`: 通常 1 名構成、`order: 1` 固定
 * - `discussion`: 無視 (議論順序を spec で固定しない)
 * - `ad-hoc`: 自由解釈 (運用が決める)
 *
 * 詳細: docs/spec/process-flow-workflow.md §WorkflowApprover
 */
export interface WorkflowApprover {
  /** `@conv.role.<key>` 推奨。 */
  role: string;
  label?: DisplayName;
  order?: number;
}

/** 定足数承認の成立条件。 */
export interface WorkflowQuorum {
  type: "all" | "any" | "majority" | "nOfM";
  /** type='nOfM' の場合に必須。 */
  n?: number;
}

export interface WorkflowStep extends StepBaseProps {
  kind: "workflow";
  description: Description;
  pattern: WorkflowPattern;
  approvers: WorkflowApprover[];
  /** pattern='approval-quorum' で必須。 */
  quorum?: WorkflowQuorum;
  onApproved?: Step[];
  onRejected?: Step[];
  onTimeout?: Step[];
  /**
   * 期限式。datetime 算術は `duration('PnDTnHnMnS')` 形式推奨 (#539 R5-3)。
   * 例: `@submittedAt + duration('P2D')`
   */
  deadlineExpression?: TemplateString;
  /** ISO 8601 期間。pattern='approval-escalation' で必須。例: `duration('P1D')` */
  escalateAfter?: string;
  /** pattern='approval-escalation' で必須。 */
  escalateTo?: {
    /** `@conv.role.<key>` */
    role?: string;
    userExpression?: TemplateString;
  };
}

// ─── TransactionScopeStep ──────────────────────────────────────────────

/**
 * TX スコープ step。#1263 Phase X2 (#1264 verdict 観点 4) + #1267 Round 7 option C:
 * `outputBinding` は `{ name, expose: ["committed", "error", ...innerVarNames] }` 形式で
 * TX 外参照可な key を明示宣言する。expose の各要素は以下のいずれか:
 *
 * **予約値** (3 値、常に利用可能、expose に明示宣言不要):
 * - `committed`: TX commit 成否 (boolean)
 * - `error`: rollback 時のエラー情報 `{code, message}`
 * - `diagnostics`: TX 実行 metrics
 *
 * **任意 inner var 名**: TX 内 step の `outputBinding.name` を expose に列挙すると
 * TX 外から参照可能 (例: `expose: ["committed", "error", "newOrder"]` で TX 内 INSERT 結果
 * `newOrder` を `@var.action.<name>.newOrder.id` で参照可)。
 *
 * **expose 宣言後の semantics**:
 * - TX commit 成功: `@var.action.<name>.committed === true`、`@var.action.<name>.error` は未定義
 * - TX rollback (rollbackOn のエラー): `@var.action.<name>.committed === false`、
 *   `@var.action.<name>.error.code` = エラーコード、`@var.action.<name>.error.message` = 例外メッセージ
 * - TX rollback (rollbackOn 外の汎用エラー): `@var.action.<name>.committed === false`、
 *   `@var.action.<name>.error.code === "UNHANDLED"`
 * - TX commit 成功 + expose に inner var 名: `@var.action.<name>.<innerVar>.<field>` で参照可
 *
 * **canonical access form**: TX 外参照は `@var.action.<txName>.<key>` または shorthand
 * `@<txName>.<key>` のみ。TX 内 inner var の `@<innerVar>` 直接参照は禁止
 * (validator Check 32 で静的検出)。旧 shorthand `@txResult.*` は #1263 Phase X2 で
 * canonical form に統一。
 *
 * 参照: docs/spec/process-flow-transaction.md §8.5、process-flow-variables.md §3.6-3.7、ISSUE #782、#1267 option C
 */
export interface TransactionScopeStep extends StepBaseProps {
  kind: "transactionScope";
  description: Description;
  isolationLevel?: "READ_COMMITTED" | "REPEATABLE_READ" | "SERIALIZABLE";
  propagation?: "REQUIRED" | "REQUIRES_NEW" | "NESTED";
  timeoutMs?: number;
  steps: Step[];
  onCommit?: Step[];
  onRollback?: Step[];
}

// ─── EventPublishStep / EventSubscribeStep ─────────────────────────────

export interface EventPublishStep extends StepBaseProps {
  kind: "eventPublish";
  description: Description;
  /** 発行先 topic。同時に context.catalogs.events のキーとして登録されている必要がある (eventRef 二重持ちは v3 廃止)。 */
  topic: EventTopic;
  payload?: TemplateString;
}

export interface EventSubscribeStep extends StepBaseProps {
  kind: "eventSubscribe";
  description: Description;
  topic: EventTopic;
  filter?: TemplateString;
}

// ─── ClosingStep ────────────────────────────────────────────────────────

export interface ClosingStep extends StepBaseProps {
  kind: "closing";
  description: Description;
  period: "daily" | "monthly" | "quarterly" | "yearly" | "custom";
  customCron?: string;
  /**
   * 締切時刻 (HH:MM または HH:MM:SS、24 時間表記、timezone なし)。例: `23:59:59`、`23:59`、`00:00:00`。
   * pattern: `^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$` (#533 R3-2)
   */
  cutoffAt?: string;
  idempotencyKey?: TemplateString;
  rollbackOnFailure?: boolean;
}

// ─── CdcStep ──────────────────────────────────────────────────────────

/** CDC 出力先 (discriminated union)。 */
export type CdcDestination =
  | { kind: "auditLog"; auditAction: string }
  | { kind: "eventStream"; topic: EventTopic }
  | { kind: "table"; tableId: TableId };

export interface CdcStep extends StepBaseProps {
  kind: "cdc";
  description: Description;
  /** 対象 Table の EntityId (kebab-case) 配列。 */
  tableIds: TableId[];
  captureMode: "full" | "incremental";
  destination: CdcDestination;
  includeColumns?: TableColumnRef[];
  excludeColumns?: TableColumnRef[];
}

// ─── AI step variants (#867 / #939、main 厳格レビュー A-1 で TS union 追加 2026-05-20) ───

/** AI tool / response schema 名。OpenAI / Anthropic / Bedrock 共通の許容パターン。 */
export type AiName = string; // pattern: ^[a-zA-Z][a-zA-Z0-9_-]*$

/** どれだけ考えるか。短い仕事は low。 */
export type AiEffort = "low" | "medium" | "high" | "xhigh" | "max";

/**
 * LLM 推論パラメータ。modelEndpoint.defaults / AiCallStep.parameters で共通使用。
 * いまの Claude で効く調整は maxTokens と effort だけ (temperature / topP / topK は Claude には送られない)。
 */
export interface AiInferenceParameters {
  /** 答えの上限。考える分も含む。省くと 16000 */
  maxTokens?: number;
  /** どれだけ考えるか。省くとモデルの既定 */
  effort?: AiEffort;
  stopSequences?: string[];
  /** Claude には送られない (OpenAI 互換には送られる) */
  temperature?: number;
  /** Claude には送られない (OpenAI 互換には送られる) */
  topP?: number;
  /** どちらの AI にも送られない */
  topK?: number;
}

/** LLM message の content block (text / image)。 */
export type AiContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; source: AiImageSource };

/** vision input の画像ソース (fileRef / url / base64)。 */
export type AiImageSource =
  | { kind: "fileRef"; ref: TemplateString }
  | { kind: "url"; url: string }
  | { kind: "base64"; mediaType: "image/jpeg" | "image/png" | "image/webp" | "image/gif"; data: string };

/** LLM 入力メッセージ 1 件。 */
export interface AiMessage {
  role: "system" | "user" | "assistant";
  content: string | AiContentBlock[];
  name?: string;
}

/** messages[] の動的配列展開ディレクティブ (#939 提案 A)。 */
export interface AiMessageSpread {
  kind: "spread";
  ref: TemplateString;
  description?: Description;
}

/** messages[] の要素 1 件 (AiMessage または AiMessageSpread)。 */
export type AiMessageItem = AiMessage | AiMessageSpread;

/** LLM に提供する tool 1 件 (functionRef または inline)。 */
export type AiToolRef =
  | { kind: "functionRef"; ref: Identifier }
  | { kind: "inline"; name: AiName; description: Description; parameters: Record<string, unknown> };

/** tool 選択戦略。 */
export type AiToolChoice =
  | "auto"
  | "any"
  | "none"
  | { name: AiName };

/** LLM 出力 format 指定。 */
export type AiResponseFormat =
  | { kind: "text" }
  | { kind: "json"; description?: string }
  | { kind: "structuredObject"; schema: Record<string, unknown>; name?: AiName }
  | { kind: "streaming"; description?: string };

/** single-shot LLM 呼び出し step (#940)。 */
export interface AiCallStep extends StepBaseProps {
  kind: "aiCall";
  description: Description;
  modelRef: Identifier;
  messages: AiMessageItem[];
  tools?: AiToolRef[];
  toolChoice?: AiToolChoice;
  responseFormat?: AiResponseFormat;
  parameters?: AiInferenceParameters;
}

/** multi-step agent loop step (#940)。 */
export interface AiAgentStep extends StepBaseProps {
  kind: "aiAgent";
  description: Description;
  modelRef: Identifier;
  messages: AiMessageItem[];
  tools: AiToolRef[]; // 必須 (1 件以上)
  toolChoice?: AiToolChoice;
  maxIterations?: number;
  responseFormat?: AiResponseFormat;
  parameters?: AiInferenceParameters;
}

// ─── ExtensionStep ────────────────────────────────────────────────────

/**
 * 拡張 step (extensions.v3.stepKinds で定義)。
 * kind は namespace:StepName 形式。
 * 固有プロパティは config object に閉じる (loader が拡張定義側 schema で config を検証)。
 */
export interface ExtensionStep extends StepBaseProps {
  /** namespace:StepName 形式 (例: `retail:OrderConfirmStep`)。pattern: `^[a-z][a-z0-9_-]*:[A-Z][A-Za-z0-9]*$` */
  kind: string;
  description: Description;
  config?: Record<string, unknown>;
}

// ─── Step union (26 variants、#1322 Phase B-3e で setGlobal 追加 25→26) ──

/**
 * Step union。kind プロパティで variant を識別。組み込み 25 + ExtensionStep の計 26 variant。
 *
 * AJV `discriminator: true` モードで kind を識別子として 1 branch のみエラー報告 (#525 F-4)。
 * ただし Step.oneOf は ExtensionStep の kind がパターン (`namespace:StepName`) のため
 * AJV strict const 要件を満たさず、schema には discriminator keyword を付けていない。
 */
export type Step =
  | ValidationStep
  | DbAccessStep
  | ExternalSystemStep
  | CommonProcessStep
  | ComponentCallStep
  | ScreenTransitionStep
  | DisplayUpdateStep
  | BranchStep
  | LoopStep
  | LoopBreakStep
  | LoopContinueStep
  | JumpStep
  | ComputeStep
  | ReturnStep
  | LogStep
  | AuditStep
  | SetGlobalStep
  | WorkflowStep
  | TransactionScopeStep
  | EventPublishStep
  | EventSubscribeStep
  | ClosingStep
  | CdcStep
  | AiCallStep        // main 厳格レビュー A-1 で追加 (2026-05-20)
  | AiAgentStep       // 同上
  | ExtensionStep;

/** Return を除く Step subset (ExternalCallOutcomeSpec.sideEffects 等で使用)。 */
export type NonReturnStep = Exclude<Step, ReturnStep>;

/**
 * Step.kind の union (#1186 Phase 2-B で追加、#1322 Phase B-3e で setGlobal 追加して 25 → 26 variant)。
 * Step union から `kind` プロパティ型を抽出。26 variant + ExtensionStep の `namespace:StepName` pattern を含む。
 * ExtensionStep の kind は `string` のため最終的に `string` に decay する点に注意 (組み込み 25 + 任意の文字列)。
 */
export type StepKind = Step["kind"];

// ─── ProcessFlow root ────────────────────────────────────────────────────

/**
 * 業務処理フロー entity 1 件分。
 * root を 4 セクション (meta / context / actions / authoring) に再編し、
 * catalog 群を `context.catalogs.<kind>` に階層化することで意味付けと拡張性を確保する。
 */
export interface ProcessFlow {
  $schema?: string;
  /**
   * TemplateString の `${...}` 補間内で解釈する式言語 (#1254 件 3 verdict / #1263 Phase X2)。
   * `js-subset` (現行、docs/spec/process-flow-expression-language.md §3) が唯一の実装。
   * 将来 `cel` (Google Common Expression Language) 切替を見据えて root field として保持。
   * 省略時は `js-subset` を採用 (default)。
   */
  expressionLanguage?: "js-subset" | "cel";
  meta: ProcessFlowMeta;
  context?: Context;
  /** 実行ロジック本体。0 件も許容 (placeholder ProcessFlow 用)。 */
  actions: ActionDefinition[];
  /** 設計用 (markers / decisions / glossary / notes / testScenarios、実行不要)。 */
  authoring?: Authoring;
}
