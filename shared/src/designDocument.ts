/**
 * 設計書 (基本設計 + 処理設計) の HTML 生成。
 *
 * 原本 (画面 / 処理フロー / テーブル / 規約の JSON) から、日本の設計書の体裁
 * (表紙・一覧・項目定義表・処理記述表・CRUD 図) を HTML で組み立てる。
 * frontend の設計書ビューと、CLI の HTML 出力 (scripts/export-design-doc.mjs) で共通に使う。
 * 出力は一方向 (HTML を編集して原本に戻すことはしない)。
 *
 * 仕様: docs/spec/design-document.md
 */
import { buildVarLabels, conditionText, noteWithWords, segsToText, walkAllSteps } from "./flowWords.js";
import { buildDecisionModel, decisionColumnName, isGuardLike } from "./flowDecision.js";
import { buildOutline, layoutFlow, deriveTestViewpoints, stepText, truncate, type FlowStep, type FlowActionLike, type DiagramLayout, type FlowContext } from "./flowStructure.js";
import { LAYOUT_NODE_LABELS, clampLinesOf, walkLayout, type LayoutNode, type ScreenLayout } from "./screenLayout.js";
import { businessFlowToSvg, validateBusinessFlow, BUSINESS_STEP_KIND_LABELS, BUSINESS_LANE_KIND_LABELS, type BusinessFlow } from "./businessFlow.js";
import {
  reportToHtml, validateReport, parseSource, fieldWidths, REPORT_SECTION_LABELS, REPORT_FIELD_KIND_LABELS, REPORT_AGGREGATE_LABELS, REPORT_FORMAT_LABELS,
  type Report,
} from "./report.js";
import { deriveAccessMatrix, type AccessPermission, type AccessRole } from "./accessMatrix.js";
import { deriveScreenInputCases } from "./testViewpoints.js";
import type { ResponseStream, ScreenStream } from "./screenStream.js";
import type { RowLink } from "./screenNav.js";
import { expandComponentNode, expandLayout, validateLayoutWithComponents, type LayoutComponentDef } from "./layoutComponents.js";
import { listPreviewBody, resolveListColumns, type ListPreviewCell, type ListViewDefinitionLike } from "./listPreview.js";
import type { CheckSettings } from "./analysis/settings.js";
import type { ExternalSpecSummary } from "./analysis/externalContract.js";
import { localDate, opLetters, type CrudLetter } from "./analysis/common.js";
import { applySuppressions, issueKey, type SuppressionStatus } from "./analysis/suppress.js";
import { attachIssueKind, dedupeIssues } from "./analysis/issueKinds.js";
import { finalizeIssue, issueText, screenNames, screenProblemPart, stripFieldPaths, withText, type IssueLocation } from "./analysis/issueText.js";
import { deriveSqlCatalog, findDuplicateSql } from "./analysis/sqlCatalog.js";
import { stateMachineToMermaid } from "./diagrams.js";
import { COLOR_ROLE_LABELS, PRESSED_EFFECT_LABELS, RADIUS_STEPS, RADIUS_STEP_LABELS, SPACE_STEPS, SPACE_STEP_LABELS, STANDARD_COLOR_ROLES, TYPE_STEPS, TYPE_STEP_LABELS, colorVar, isHexColor, pickDesignTokens, readDesignTokens, resolveDesignTokens } from "./designTokens.js";
import { MATURITY_LABELS } from "./analysis/progress.js";
import { actionTriggerLabel, processFlowTypeLabel, screenAuthLabel, screenKindLabel } from "./uiTerms.js";
import { checkIntegrity } from "./analysis/integrity.js";
import { checkDesignLint } from "./analysis/designLint.js";
import { checkScreenBehavior } from "./analysis/screenBehavior.js";
import { checkGenericDefinitions } from "./analysis/genericChecks.js";
import { textOrEmpty } from "./multilineText.js";
import { checkKanbans } from "./kanbanGen.js";
import { namingIssues } from "./analysis/naming.js";
import { deriveOperationMatrix } from "./analysis/accessOps.js";
import { customRuleIssues } from "./analysis/customRules.js";
import { DEFAULT_DOCUMENT_TITLE, DEFAULT_STAMPS, renumberChapters, type DocTemplate } from "./docTemplate.js";

// ── 入力 (原本 JSON の必要部分だけを構造的に受け取る) ─────────────────────

export interface DocScreenItem {
  id: string;
  label?: string;
  type?: unknown;
  direction?: string;
  required?: boolean;
  readonly?: boolean;
  nonVisual?: boolean;
  minLength?: number;
  maxLength?: number;
  min?: number;
  max?: number;
  pattern?: string;
  options?: Array<{ value: string; label: string }>;
  description?: string;
  presentation?: { kind?: string; viewDefinitionId?: string; columns?: Array<{ id: string; label: string; path: string; type?: unknown }>; selection?: "none" | "single"; rowLink?: RowLink };
  events?: Array<{ id?: string; handlerFlowId?: string; handlerActionId?: string; description?: string; argumentMapping?: Record<string, unknown> }>;
  binding?: { kind?: string; path?: string; processFlowId?: string; ref?: { tableId?: string; columnId?: string } };
}

export interface DocScreen {
  id: string;
  uuid?: string;
  name?: string;
  description?: string;
  kind?: string;
  purpose?: string;
  path?: string;
  auth?: string;
  /** 表示に必要な権限 (すべて必要) */
  permissions?: string[];
  maturity?: string;
  /** 画面を開いている間、表示する値を読み直す間隔 (秒)。#1635 */
  refreshIntervalSeconds?: number;
  /** 画面がつなぐ流しと、出来事ごとの描き直し。#1635 の 2 段目 */
  stream?: ScreenStream;
  items?: DocScreenItem[];
  layout?: ScreenLayout;
}

export interface DocFlow {
  meta: { id: string; name?: string; description?: string; flowType?: string; screenId?: string; maturity?: string; sla?: unknown };
  context?: { catalogs?: { events?: Record<string, { description?: string }>; externalSystems?: Record<string, { name?: string; baseUrl?: string; openApiSpec?: string }> } };
  actions: Array<FlowActionLike & {
    id?: string;
    description?: string;
    requiredPermissions?: string[];
    /** `mandatory` = 取引の中でだけ呼ばれる処理 (#1686) */
    transaction?: string;
    sla?: unknown;
    httpRoute?: { method?: string; path?: string; auth?: string };
    responses?: Array<{ id: string; status: number; contentType?: string; description?: string; when?: string; bodySchema?: { typeRef?: string; schema?: unknown }; stream?: ResponseStream }>;
    inputs?: Array<{ name: string; type?: unknown; required?: boolean; description?: string }>;
    outputs?: Array<{ name: string; type?: unknown; description?: string }>;
  }>;
}

export interface DocTable {
  id: string;
  name?: string;
  physicalName?: string;
  category?: string;
  description?: string;
  maturity?: string;
  columns?: Array<{ id?: string; physicalName: string; name?: string; dataType?: string; length?: number; scale?: number; notNull?: boolean; primaryKey?: boolean; unique?: boolean; autoIncrement?: boolean; defaultValue?: string; comment?: string; description?: string }>;
  indexes?: Array<{ physicalName?: string; columns?: Array<{ columnId: string }>; unique?: boolean }>;
  /** 制約 (主キー・一意・CHECK・外部キー)。外部キーは影響分析・テストデータの生成が使う */
  constraints?: Array<{ id?: string; kind: string; physicalName?: string; columnIds?: string[]; referencedTableId?: string; referencedColumnIds?: string[]; expression?: string; noConstraint?: boolean; method?: string; elements?: Array<{ columnId?: string; expression?: string; operator?: string }>; where?: string }>;
}

export interface DesignDocInput {
  project: { id?: string; name: string; description?: string };
  /** 使う DB (`techStack.database.type`。postgresql / mysql など)。DB ごとに表せない設計 (排他制約など。#1846) の点検に使う。無ければ点検しない */
  database?: string;
  screens: DocScreen[];
  flows: DocFlow[];
  tables: DocTable[];
  transitions?: Array<{ id?: string; sourceScreenId: string; targetScreenId: string; label?: string; trigger?: string }>;
  messages?: Record<string, { template?: string; description?: string; params?: string[] }>;
  /** 帳票。あれば「帳票」の章を出す */
  reports?: Report[];
  /** 業務フロー (スイムレーン)。あれば「業務フロー」の章を出す */
  businessFlows?: BusinessFlow[];
  /** 規約の役割 (@conv.role.*) と権限 (@conv.permission.*)。あれば「権限」の章を出す */
  roles?: Record<string, AccessRole>;
  permissions?: Record<string, AccessPermission>;
  /** 規約カタログの上限値 (`@conv.limit.*`) と正規表現 (`@conv.regex.*`)。テスト観点で項目の制約の参照を解くのに使う */
  limits?: Record<string, { value?: number }>;
  regex?: Record<string, { pattern?: string; exampleValid?: string[]; exampleInvalid?: string[] }>;
  /** プロジェクト独自部品の定義 (画面レイアウトの展開と「独自部品」の章に使う) */
  layoutComponents?: LayoutComponentDef[];
  /** DB 規約 (`@conv.db.*`)。命名規約の既定 (namingConvention) と、更新日時・論理削除の列に使う */
  db?: Record<string, { namingConvention?: string; default?: boolean; timestampColumns?: string[]; logicalDeleteColumn?: string }>;
  /** 汎用定義 (種類と名前だけ。未使用の検出と影響分析が使う。中身も、参照の走査に使う) */
  genericDefinitions?: Array<{ kind: string; name: string; [k: string]: unknown }>;
  /** ビュー定義 (画面の一覧の表示設定)。カンバンの点検と生成が使う (#1636) */
  viewDefinitions?: Array<{ id: string; name?: string; kind?: string; [k: string]: unknown }>;
  /** 外部システムの定義 (OpenAPI) の要約。キーは `externalSystems[].openApiSpec` の値。呼び出し側と提供側の突き合わせに使う */
  externalSpecs?: Record<string, ExternalSpecSummary>;
  /** プロジェクト共通の目録 (`<データフォルダ>/catalogs/external.json`)。式の名前空間の生成 (`@fn`) が関数の目録を読む (#1648) */
  projectCatalogs?: { functions?: Record<string, unknown>; [catalog: string]: unknown };
  /** 点検の設定 (抑制・独自ルール)。`<データフォルダ>/design-check.json` */
  checkSettings?: CheckSettings;
  /** 設計の外で検出した要確認 (スキーマに合っていない点など)。要確認事項に加える */
  extraIssues?: DocIssue[];
  /** 表紙に出す版 (例: git の短縮 SHA) */
  version?: string;
  /** 設計書の体裁 (社内様式) と改訂履歴。`<データフォルダ>/document-template.json` */
  template?: DocTemplate;
  /** 作成日時 (ISO)。省略時は呼び出し時刻 */
  generatedAt?: string;
}

export interface TocEntry { id: string; title: string; level: 1 | 2 }

export interface DesignDocResult {
  /** 本文 HTML (<article class="hd-doc"> … </article>) */
  html: string;
  toc: TocEntry[];
  /** 本文用 CSS (.hd-doc 配下に閉じている) */
  css: string;
  /** 要確認事項 (抑制中のものは含まない) */
  issues: DocIssue[];
  /** 抑制の状況 (効いているもの・期限切れ・該当がなくなったもの) */
  suppression?: SuppressionStatus;
}

/** 要確認事項の対象となる設計 (分かるものだけ)。画面から開く・設計書の該当節へ飛ぶために使う */
export interface DocIssueRef { kind: "screen" | "table" | "processFlow" | "businessFlow" | "report"; id: string }
export interface DocIssue {
  severity: "error" | "warning" | "info"; section: string;
  /** 人向けの文 (画面・設計書・端末の 1 行目)。列・項目・工程は表示名で書き、内部の ID と欄の道を出さない (#1785) */
  message: string;
  ref?: DocIssueRef;
  /** 機械向けの文 (ID と欄の道を含む、これまでの文)。AI (MCP)・端末の 2 行目。抑制の印と直し方の案内はこちらから引く。`buildDesignDocument` の結果では必ずある */
  detail?: string;
  /** 機械向けの位置 (欄の道・設計の中の位置・出てくる ID)。`buildDesignDocument` の結果では必ずある (分からなければ空) */
  location?: IssueLocation;
  /** 同じ指摘を同じと見分ける印 (重大度・対象・機械向けの文から決まる)。抑制の対象を決める */
  key?: string;
  /** 検査の種類 (shared/src/analysis/issueKinds.ts の id。`buildDesignDocument` の結果では必ずある。#1805) */
  kind?: string;
  /** 同じ印の指摘が重なっていた数 (2 以上のときだけ。1 件にまとめてある。#1805) */
  repeat?: number;
}

/** 業務フローの指摘の種類 → 直す欄 (要確認の「直す」で右の設定の欄に印を付ける。#1767) */
const BUSINESS_FLOW_ISSUE_FIELD: Partial<Record<string, string>> = {
  "duplicate-id": "id", "unknown-lane": "lane", "dangling-next": "next", "dead-end": "next", "end-with-next": "next",
  "decision-branches": "next", "decision-unlabeled": "next", "unknown-screen": "screenRef", "unknown-flow": "processFlowRef", "unknown-role": "roleRef",
};

const isPlainObject = (v: unknown): boolean => !!v && typeof v === "object" && !Array.isArray(v);

// ── 小道具 ───────────────────────────────────────────────────────────────

/** 分岐の条件の欄: 人が読む言葉 + (式のときは) もとの式。言葉にできないときは、もとの文字だけ */
function conditionCell(cond: unknown, labels: ReturnType<typeof buildVarLabels>, raw: string): string {
  const words = conditionText(cond, labels);
  if (!words) return esc(raw);
  const isExpr = (cond as { kind?: string } | undefined)?.kind === "expression";
  return `${esc(words)}${isExpr && words !== raw ? `<br><code class="hd-cond-raw">${esc(raw)}</code>` : ""}`;
}

/**
 * 複合条件 (2 つ以上の条件を組み合わせた分岐) の判定表。条件の行 × 道の列で、○ 成り立つ / × 成り立たない / － 関係しない。
 * 条件が 1 つだけの分岐は、処理記述表で足りるので出さない。表の下に、見落としの指摘 (隠れる道・どの道にも入らない組み合わせ ほか)
 */
function decisionTablesHtml(a: { steps?: readonly FlowStep[] }, labels: ReturnType<typeof buildVarLabels>, rows: ReadonlyArray<{ no: string; step?: FlowStep }>): string {
  const noOf = new Map(rows.filter((r) => r.step).map((r) => [r.step!.id, r.no]));
  const parts: string[] = [];
  for (const st of walkAllSteps(a.steps)) {
    if (st.kind !== "branch") continue;
    const m = buildDecisionModel(st, { label: labels.full, implicitElse: isGuardLike(st) });
    // 複合条件だけ: 3 つ以上の条件、または、1 つの道が 2 つ以上の条件を「かつ」でつなぐもの (「A または B」だけの分岐は、処理記述表で足りる)
    if (!m || m.rows.length < 2 || (m.rows.length < 3 && !m.columns.some((c) => !c.unparsed && c.cells.filter((x) => x !== "any").length >= 2))) continue;
    const cap = (c: (typeof m.columns)[number]) => decisionColumnName(c).replace(/^道 /, "");
    const glyph = { yes: "○", no: "×", any: "－" } as const;
    const head = ["条件 ＼ 道", ...m.columns.map((c) => esc(`${cap(c)}${c.label ? ` ${c.label}` : ""}`))];
    const body: string[][] = m.rows.map((r, i) => [
      esc(segsToText(r.segs, labels.full)),
      ...m.columns.map((c) => (c.unparsed ? `<span class="hd-dt-na">·</span>` : `<span class="hd-dt-${c.cells[i] ?? "any"}">${glyph[c.cells[i] ?? "any"]}</span>`)),
    ]);
    body.push(["そのとき", ...m.columns.map((c) => esc(c.implicit ? "次の工程へ進む" : c.steps[0] ? stepText(c.steps[0]) : "（何もしない）"))]);
    const unparsed = m.columns.filter((c) => c.unparsed).map((c) => `道 ${esc(c.code)}: ${esc(c.unparsed ?? "")}`);
    const issues = m.issues.map((i) => `<li class="hd-dt-${i.level}">${i.level === "warn" ? "⚠" : "ⓘ"} ${esc(i.text)}</li>`);
    parts.push(`<h4 class="hd-sub">判定表<small>${esc(noOf.get(st.id) ?? "")} ${esc(truncate(stepText(st), 40))}</small></h4>
        <div class="hd-scroll">${table(head, body, "hd-dt")}</div>
        <p class="hd-note">上の道から順に調べ、最初に成り立った道に進みます。○ 成り立つ / × 成り立たない / － 関係しない</p>
        ${unparsed.length ? `<p class="hd-note">表にできない条件: ${unparsed.join(" / ")}</p>` : ""}
        ${issues.length ? `<ul class="hd-dt-issues">${issues.join("")}</ul>` : ""}`);
  }
  return parts.join("");
}

/** 工程の「条件・備考」の欄: 実行条件の式は、言葉 + もとの式 */
function noteCell(note: string, runIf: string | undefined, labels: ReturnType<typeof buildVarLabels>): string {
  const n = noteWithWords(note, runIf, labels);
  return `${esc(n.text)}${n.raw ? `<br><code class="hd-cond-raw">${esc(n.raw)}</code>` : ""}`;
}

export function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** 説明文: エスケープした上で Markdown の **強調** と `コード` だけを描画する (設計データの説明は Markdown で書かれることがある) */
export function prose(s: unknown): string {
  return esc(s)
    .replace(/\*\*([^*]+?)\*\*/g, "<strong>$1</strong>")
    .replace(/`([^`]+?)`/g, "<code>$1</code>");
}

const anchor = (kind: string, id: string) => `${String(kind).replace(/[^A-Za-z0-9_-]/g, "_")}-${String(id).replace(/[^A-Za-z0-9_-]/g, "_")}`;

function typeText(t: unknown): string {
  if (typeof t === "string") {
    return ({ string: "文字列", number: "数値", integer: "整数", boolean: "真偽", date: "日付", datetime: "日時", json: "JSON" } as Record<string, string>)[t] ?? t;
  }
  if (t && typeof t === "object") {
    const o = t as Record<string, unknown>;
    if (o.kind === "array") return `${typeText(o.itemType)} の配列`;
    if (o.kind === "tableRow") return `${String(o.tableId)} の行`;
    if (o.kind === "tableList") return `${String(o.tableId)} の一覧`;
    if (o.kind === "domain") return `ドメイン ${String(o.domainKey ?? "")}`;
    if (o.kind === "extension") return String(o.extensionRef ?? o.ref ?? o.name ?? "拡張型");
    return String(o.kind ?? "構造");
  }
  return "";
}

const DIRECTION: Record<string, string> = { in: "入力", out: "表示", both: "入出力" };
/** 成熟度の名前 (画面の言葉の表 uiTerms.ts と同じ。下書き / 暫定 / 確定。#1785) */
const MATURITY: Record<string, string> = MATURITY_LABELS;

function table(headers: string[], rows: string[][], cls = ""): string {
  if (rows.length === 0) return `<p class="hd-empty">（なし）</p>`;
  return `<table class="hd-table ${cls}"><thead><tr>${headers.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
}

function infoGrid(pairs: Array<[string, string]>): string {
  return `<dl class="hd-info">${pairs.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v || "―"}</dd></div>`).join("")}</dl>`;
}

/** 応答の伏せ字 (#1653): 何をどの欄で伏せるかを 1 行で添える (外部システムの工程の responseRedaction・流しの relay.redaction) */
function redactionNote(r: unknown): string {
  if (!isPlainObject(r)) return "";
  const rr = r as { preset?: unknown; patterns?: unknown; fields?: unknown; scope?: unknown; terminal?: unknown };
  const what = [rr.preset === "secretLike" ? "秘密らしい語・鍵の形" : rr.preset === "secretAssign" ? "秘密らしい名前への値の代入・鍵の形" : "", ...(Array.isArray(rr.patterns) ? rr.patterns.map((p) => `<code>${esc(String(p))}</code>`) : [])].filter(Boolean).join("・");
  const where = Array.isArray(rr.fields) && rr.fields.length ? ` (欄 ${rr.fields.map((f) => `<code>${esc(String(f))}</code>`).join("・")})` : "";
  return `<br><span class="hd-tag">応答の伏せ字</span> ${what || "なし"}${where}${rr.scope === "match" ? " の合った所" : " の行"}を伏せる${rr.terminal === true ? " (端末の文字として)" : ""}`;
}

// ── 流し (SSE。#1635 の 2 段目) ───────────────────────────────────────────

/** アクションの流しの応答 (上流の中継・行ごとの関数・出来事) */
function responseStreamsHtml(responses: ReadonlyArray<{ id: string; stream?: ResponseStream }> | undefined): string {
  const rows = (responses ?? []).filter((r) => isPlainObject(r?.stream)).map((r) => {
    const st = r.stream!;
    const q = isPlainObject(st.relay?.query) ? Object.entries(st.relay.query as Record<string, string>).map(([k, v]) => `${esc(k)}=<code>${esc(v)}</code>`).join("&amp;") : "";
    const relay = isPlainObject(st.relay) ? `<code>${esc(st.relay.systemRef)}</code> の <code>${esc(st.relay.path)}</code>${q ? `?${q}` : ""}` : "";
    const filter = isPlainObject(st.lineFilter) ? `<code>${esc(st.lineFilter!.module)}</code>${st.lineFilter!.export ? ` の <code>${esc(st.lineFilter!.export)}</code>` : " (default export)"} <span class="hd-tag">手書き</span>` : "なし";
    const redaction = isPlainObject(st.relay) ? redactionNote((st.relay as { redaction?: unknown }).redaction) : "";
    const events = Array.isArray(st.events) ? st.events.map((e) => `<code>${esc(e)}</code>`).join("、") : "";
    const extra = [st.heartbeatSeconds ? `ping ${st.heartbeatSeconds} 秒ごと` : "", st.maxDurationSeconds ? `${st.maxDurationSeconds} 秒で閉じる` : ""].filter(Boolean).join(" / ");
    return [`<code>${esc(r.id)}</code>`, relay, filter + redaction, events, esc(extra)];
  });
  // 定期的に読む出来事の源 (#1673)
  const srcRows = (responses ?? []).filter((r) => isPlainObject(r?.stream) && Array.isArray(r.stream!.sources)).flatMap((r) => (r.stream!.sources ?? []).filter(isPlainObject).map((s) => [
    `<code>${esc(r.id)}</code>`, `<code>${esc(s.event)}</code>`,
    `<code>${esc(s.tableId)}</code>${s.where ? ` (<code>${esc(s.where)}</code>)` : ""}`,
    (Array.isArray(s.watchColumns) ? s.watchColumns : []).map((c) => `<code>${esc(c)}</code>`).join("、"),
    esc(`${s.intervalSeconds ?? "?"} 秒ごと`),
    isPlainObject(s.payload) ? Object.entries(s.payload!).map(([k, c]) => `${esc(k)} ← <code>${esc(c)}</code>`).join("<br>") : "見る列そのまま",
    isPlainObject(s.closeOnChange) ? `<code>${esc(s.closeOnChange!.column)}</code> が変わったら bye (${esc(s.closeOnChange!.reason)})` : "",
  ]));
  const srcTable = srcRows.length ? `<h4 class="hd-sub">定期的に読む出来事の源</h4>${table(["応答", "出来事", "読む表 (条件)", "見る列", "間隔", "中身", "閉じる"], srcRows)}` : "";
  return rows.length ? `<h4 class="hd-sub">流しの応答 (SSE)</h4>${table(["応答", "中継する上流", "行ごとの関数", "出来事", "つながり"], rows)}${srcTable}` : "";
}

/** 画面の流しと、出来事ごとの描き直し */
function screenStreamHtml(stream: ScreenStream | undefined, flowIds: ReadonlySet<string>): string {
  if (!isPlainObject(stream)) return "";
  const st = stream!;
  const on = Array.isArray(st.on) ? st.on : [];
  const rows = on.map((o) => [
    `<code>${esc(o?.event ?? "")}</code>`,
    (Array.isArray(o?.set) ? o.set : []).map((x) => `<code>${esc(x?.target)}</code> ← <code>${esc(x?.from)}</code>`).join("<br>"),
    o?.reload ? "読み直す" : "",
  ]);
  const fb = st.fallback;
  const fallback = `つながっていない間は${fb?.useRefreshInterval === false ? "読み直さない" : "間隔の読み直し"}・${fb?.retryAfterSeconds ?? 60} 秒後につなぎ直す`;
  return `<h4 class="hd-sub">流し (SSE)<small>${esc(fallback)}</small></h4>
      <p class="hd-desc">処理フロー ${flowIds.has(st.processFlowId) ? `<a href="#${anchor("flow", st.processFlowId)}">${esc(st.processFlowId)}</a>` : `<code>${esc(st.processFlowId)}</code> (ありません)`} のアクション <code>${esc(st.actionId)}</code> の流しにつなぐ。</p>
      ${isPlainObject(st.query) ? `<p class="hd-desc">問い合わせ: ${Object.entries(st.query!).map(([k, v]) => `${esc(k)}=<code>${esc(v)}</code>`).join("、")}</p>` : ""}
      ${st.liveTarget ? `<p class="hd-desc">つながっているか (真偽) を <code>${esc(st.liveTarget)}</code> に渡す。</p>` : ""}
      ${table(["出来事", "置き換える値 (先 ← 中身)", "読み直し"], rows)}`;
}

// ── 画面レイアウトの静的描画 ──────────────────────────────────────────────

/** 数のはずの値 (props の level / columns / span) を、数にして出す。文字列が来ても (スキーマ違反でも保存できる)、属性に混ぜない */
const num = (v: unknown, fallback: number): number => (typeof v === "number" || typeof v === "string") && v !== "" && Number.isFinite(Number(v)) ? Number(v) : fallback;

/** viewDefs: 一覧表の列をビュー定義で決めているとき、その列を読むためのビュー定義 (#1854) */
export function layoutToHtml(layout: ScreenLayout | undefined, items: readonly DocScreenItem[], defs: readonly LayoutComponentDef[] = [], viewDefs: readonly ListViewDefinitionLike[] = []): string {
  if (!layout || layout.nodes.length === 0) return `<p class="hd-empty">（レイアウト未作成）</p>`;
  const byId = new Map(items.map((i) => [i.id, i]));
  const vdById = new Map(viewDefs.map((v) => [v.id, v]));
  const field = (n: LayoutNode): string => {
    const it = n.itemRef ? byId.get(n.itemRef) : undefined;
    if (!it) return `<div class="lv-missing">項目未設定 ${esc(n.itemRef ?? "")}</div>`;
    const req = it.required ? `<span class="lv-req">必須</span>` : "";
    const ctl = it.direction === "out"
      ? `<div class="lv-display">${esc(it.label)}</div>`
      : it.options?.length ? `<div class="lv-input">${esc(it.options[0].label)} ▾</div>`
        : it.type === "boolean" ? `<div class="lv-check">☐ ${esc(it.label)}</div>`
          : `<div class="lv-input${it.type === "integer" || it.type === "number" ? " lv-num" : ""}"></div>`;
    return `<div class="lv-field"><div class="lv-label">${esc(it.label ?? it.id)}${req}<code>${esc(it.id)}</code></div>${ctl}</div>`;
  };
  const tbl = (n: LayoutNode): string => {
    const it = n.itemRef ? byId.get(n.itemRef) : undefined;
    const title = n.props?.title ?? it?.label ?? "";
    // 列と見本の行は、設計の画面の紙面と同じ関数で作る (listPreview.ts。#1854)
    const res = resolveListColumns(it, (id) => vdById.get(id));
    const src = res.ok && res.source === "viewDefinition" ? `<span class="lv-table-src">列: ビュー定義「${esc(res.viewDefinitionName)}」</span>` : "";
    let body: string;
    if (!res.ok) {
      body = `<div class="lv-table-empty">${esc(res.reason === "no-columns" ? "列未定義" : res.message)}</div>`;
    } else {
      const b = listPreviewBody(res.columns);
      const cell = (c: ListPreviewCell): string => `<td${c.numeric || c.align === "right" ? ` class="lv-num"` : c.align === "center" ? ` class="lv-center"` : ""}>${esc(c.text)}</td>`;
      const rows = b.state === "rows" ? b.rows.map((r) => `<tr>${r.map(cell).join("")}</tr>`).join("")
        : b.state === "loading" ? ""
          : `<tr><td colspan="${res.columns.length}" class="lv-table-state">${esc(b.message)}</td></tr>`;
      body = `<div class="lv-table-scroll"><table class="lv-table"><thead><tr>${res.columns.map((c) => `<th>${esc(c.label)}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></div>`;
    }
    return `<div class="lv-table-wrap">${title || src ? `<div class="lv-table-title">${esc(title)}${title ? `<code>${esc(n.itemRef ?? "")}</code>` : ""}${src}</div>` : ""}${body}</div>`;
  };
  // 部品の意味の欄 (#1859): 空のとき・読み込み中・長い文・大事さを、部品の下に小さく書き添える (書いた部品だけ)
  const semNote = (n: LayoutNode): string => {
    const p = n.props ?? {};
    const parts: string[] = [];
    if (p.emptyText || p.emptyAction?.label) parts.push(`空のとき${p.emptyText ? `「${esc(p.emptyText)}」` : ""}${p.emptyAction?.label ? ` 次の操作「${esc(p.emptyAction.label)}」${p.emptyAction.screenRef ? ` → <code>${esc(p.emptyAction.screenRef)}</code>` : ""}` : ""}`);
    if (p.loading || p.loadingText) parts.push(`読み込み中: ${p.loading === "spinner" ? "回る印" : "骨組み"}${p.loadingText ? `「${esc(p.loadingText)}」` : ""}`);
    const lines = clampLinesOf(p);
    if (lines !== undefined) parts.push(`長い文: ${lines} 行で切る`);
    else if (p.longText === "wrap") parts.push("長い文: 折り返す");
    if (p.importance === "high") parts.push("大事さ: 目立たせる");
    else if (p.importance === "low") parts.push("大事さ: 控えめ");
    return parts.length ? `<div class="lv-sem">${parts.join(" / ")}</div>` : "";
  };
  const render = (n: LayoutNode): string => {
    const note = semNote(n);
    const html = renderNode(n);
    return note ? `<div class="lv-sem-wrap${n.props?.importance === "high" ? " lv-imp-high" : ""}">${html}${note}</div>` : html;
  };
  const renderNode = (n: LayoutNode): string => {
    const p = n.props ?? {};
    const kids = (n.children ?? []).map(render).join("");
    switch (n.type) {
      case "heading": return `<div class="lv-h lv-h${num(p.level, 2)}">${esc(p.text)}</div>`;
      case "text": return `<p class="lv-text lv-tone-${esc(p.tone ?? "normal")}">${esc(p.text)}</p>`;
      case "field": return field(n);
      case "table": return tbl(n);
      case "button": {
        const it = n.itemRef ? byId.get(n.itemRef) : undefined;
        return `<span class="lv-btn lv-btn-${esc(p.variant ?? "secondary")}">${esc(p.label ?? it?.label ?? "ボタン")}</span>`;
      }
      case "link": return `<span class="lv-link">${esc(p.label ?? "リンク")}</span>`;
      case "message-area": return `<div class="lv-message">メッセージ表示領域</div>`;
      case "image": return `<div class="lv-image">画像 ${esc(p.alt ?? "")}</div>`;
      case "divider": return `<hr class="lv-divider">`;
      case "html": return `<div class="lv-html">自由 HTML</div>`;
      case "form":
      case "search-panel":
        return `<div class="lv-box lv-${esc(n.type)}">${p.title || n.type === "search-panel" ? `<div class="lv-box-title">${esc(p.title ?? "検索条件")}</div>` : ""}<div class="lv-grid lv-cols-${num(p.columns, 1)}">${kids}</div></div>`;
      case "section": return `<div class="lv-box lv-section">${p.title ? `<div class="lv-box-title">${esc(p.title)}</div>` : ""}<div class="lv-stack">${kids}</div></div>`;
      case "columns": return `<div class="lv-columns">${kids}</div>`;
      case "column": return `<div class="lv-stack" style="flex:${num(p.span, 6)} 1 0">${kids}</div>`;
      case "tabs": return `<div class="lv-tabs"><div class="lv-tab-strip">${(n.children ?? []).map((t, i) => `<span class="${i === 0 ? "active" : ""}">${esc(t.props?.title ?? `タブ ${i + 1}`)}</span>`).join("")}</div>${n.children?.[0] ? render(n.children[0]) : ""}</div>`;
      case "tab": return `<div class="lv-stack">${kids}</div>`;
      case "component": {
        const def = defs.find((c) => c.id === n.componentRef);
        if (!def) return `<div class="lv-missing">独自部品「${esc(n.componentRef ?? "")}」の定義が見つかりません</div>`;
        const inner = expandComponentNode(n, defs).nodes.map((x) => render(x as LayoutNode)).join("");
        const hand = def.implementation?.kind === "handwritten";
        return `<div class="lv-component"><div class="lv-component-tag">${hand ? "手書きの部品" : "独自部品"} ${esc(def.label)}</div>${inner || (hand ? `<div class="lv-empty">（ここに手書きの部品が入ります: ${esc(def.implementation?.module ?? "")}）</div>` : "")}</div>`;
      }
      case "button-bar": return `<div class="lv-bar lv-align-${esc(p.align ?? "left")}">${kids}</div>`;
      default: return "";
    }
  };
  return `<div class="lv-paper">${layout.nodes.map(render).join("")}</div>`;
}

// ── 処理フロー図 (SVG) ─────────────────────────────────────────────────────

export function diagramToSvg(lay: DiagramLayout, title: string): string {
  const parts: string[] = [];
  for (const f of lay.frames) {
    parts.push(`<g class="fd-frame fd-frame-${esc(f.kind)}"><rect x="${f.x}" y="${f.y}" width="${f.w}" height="${f.h}" rx="8"/><text x="${f.x + 10}" y="${f.y + 16}" class="fd-frame-label">${esc(f.label)}</text></g>`);
  }
  for (const e of lay.edges) {
    const d = e.points.map(([x, y], i) => `${i ? "L" : "M"}${x},${y}`).join(" ");
    const marker = e.arrow ? ` marker-end="url(#fd-arrow${e.tone === "error" ? "-err" : ""})"` : "";
    const label = e.label && e.points.length >= 4 ? `<text x="${e.points[3][0] + 6}" y="${(e.points[2][1] + e.points[3][1]) / 2 + 4}" class="fd-edge-label">${esc(e.label)}</text>` : "";
    parts.push(`<g class="fd-edge fd-edge-${esc(e.tone ?? "normal")}"><path d="${d}"${marker}/>${label}</g>`);
  }
  for (const n of lay.nodes) {
    const cls = `fd-node fd-tone-${esc(n.tone)}${n.conditional ? " fd-cond" : ""}`;
    if (n.shape === "diamond") {
      const cx = n.x + n.w / 2, cy = n.y + n.h / 2;
      parts.push(`<g class="${cls}"><polygon points="${cx},${n.y} ${n.x + n.w},${cy} ${cx},${n.y + n.h} ${n.x},${cy}"/><text x="${cx}" y="${cy - 3}" text-anchor="middle" class="fd-caption">${esc(n.caption)}</text><text x="${cx}" y="${cy + 13}" text-anchor="middle" class="fd-text">${esc(n.text)}</text></g>`);
    } else if (n.shape === "pill") {
      parts.push(`<g class="${cls}"><rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="${n.h / 2}"/><text x="${n.x + n.w / 2}" y="${n.y + n.h / 2 + 4}" text-anchor="middle" class="fd-text"><tspan class="fd-bold">${esc(n.caption)}</tspan>  ${esc(n.text)}</text></g>`);
    } else {
      parts.push(`<g class="${cls}"><rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="6"/><rect x="${n.x}" y="${n.y}" width="4" height="${n.h}" class="fd-stripe"/><text x="${n.x + 12}" y="${n.y + 16}" class="fd-caption">${esc(n.caption)}</text><text x="${n.x + 12}" y="${n.y + 33}" class="fd-text">${esc(n.text)}</text>${n.sub ? `<text x="${n.x + 12}" y="${n.y + 48}" class="fd-sub">${esc(n.sub)}</text>` : ""}</g>`);
    }
  }
  return `<svg class="hd-diagram" viewBox="0 0 ${lay.width} ${lay.height}" width="${lay.width}" height="${lay.height}" role="img" aria-label="${esc(title)}"><defs><marker id="fd-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" class="fd-head"/></marker><marker id="fd-arrow-err" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" class="fd-head-err"/></marker></defs>${parts.join("")}</svg>`;
}

// ── CRUD ─────────────────────────────────────────────────────────────────

export type { CrudLetter };

export interface CrudMatrix {
  tables: Array<{ id: string; name: string }>;
  rows: Array<{ flowId: string; flowName: string; cells: Record<string, CrudLetter[]> }>;
  findings: Array<{ tableId: string; message: string }>;
}

/** 処理フローの DB アクセスから CRUD 図を導出する */
export function deriveCrud(flows: readonly DocFlow[], tables: readonly DocTable[]): CrudMatrix {
  const order = ["C", "R", "U", "D"] as const;
  const rows: CrudMatrix["rows"] = [];
  const used = new Set<string>();
  for (const f of flows) {
    // テーブル ID をキーにするので、`__proto__` でも壊れないよう、プロトタイプの無いオブジェクトにする
    const cells: Record<string, Set<CrudLetter>> = Object.create(null);
    const walk = (steps: readonly FlowStep[]) => {
      for (const s of steps) {
        if (s.kind === "dbAccess" && typeof s.tableId === "string") {
          const set = (cells[s.tableId] ??= new Set());
          for (const l of opLetters(String(s.operation ?? ""))) set.add(l);
          used.add(s.tableId);
        }
        const x = s as Record<string, unknown>;
        walk((x.steps as FlowStep[]) ?? []);
        walk((x.subSteps as FlowStep[]) ?? []);
        for (const b of (x.branches as Array<{ steps: FlowStep[] }>) ?? []) walk(b.steps ?? []);
        walk(((x.elseBranch as { steps?: FlowStep[] }) ?? {}).steps ?? []);
        walk((x.onCommit as FlowStep[]) ?? []);
        walk((x.onRollback as FlowStep[]) ?? []);
      }
    };
    for (const a of f.actions) walk(a.steps ?? []);
    rows.push({
      flowId: f.meta.id,
      flowName: f.meta.name ?? f.meta.id,
      cells: Object.fromEntries(Object.entries(cells).map(([k, v]) => [k, order.filter((l) => v.has(l))])),
    });
  }
  const tableList = tables.map((t) => ({ id: t.id, name: t.name ?? t.id }));
  const findings: CrudMatrix["findings"] = [];
  for (const t of tableList) {
    const letters = new Set(rows.flatMap((r) => r.cells[t.id] ?? []));
    if (!used.has(t.id)) findings.push({ tableId: t.id, message: "どの処理フローからも使われていません" });
    else {
      if (!letters.has("C")) findings.push({ tableId: t.id, message: "登録 (C) する処理フローがありません" });
      if (!letters.has("R")) findings.push({ tableId: t.id, message: "参照 (R) する処理フローがありません" });
    }
  }
  return { tables: tableList, rows, findings };
}

// ── 本体 ─────────────────────────────────────────────────────────────────

export function buildDesignDocument(input: DesignDocInput): DesignDocResult {
  const toc: TocEntry[] = [];
  const issues: DocIssue[] = [];
  const out: string[] = [];
  const screenName = new Map(input.screens.map((s) => [s.id, s.name ?? s.id]));
  const tableName = new Map(input.tables.map((t) => [t.id, t.name ?? t.physicalName ?? t.id]));
  const ctx: FlowContext = { tableName: (id) => tableName.get(id), screenName: (id) => screenName.get(id) };
  const pages = input.screens.filter((s) => s.purpose !== "gadget");
  const gadgets = input.screens.filter((s) => s.purpose === "gadget");
  const date = (input.generatedAt ?? new Date().toISOString()).slice(0, 10);
  const sec = (id: string, title: string, level: 1 | 2, body: string, chapter?: string) => {
    toc.push({ id, title, level });
    const tag = level === 1 ? "h2" : "h3";
    out.push(`<section class="hd-section hd-level-${level}" id="${id}"><${tag} class="hd-title">${chapter ? `<span class="hd-chapter">${chapter}</span>` : ""}${esc(title)}</${tag}>${body}</section>`);
  };

  // 表紙
  const tpl = input.template;
  const docTitle = tpl?.documentTitle || DEFAULT_DOCUMENT_TITLE;
  const stamps = tpl?.stamps ?? DEFAULT_STAMPS;
  const counts: Array<[string, number]> = [["画面", pages.length], ["部品画面", gadgets.length], ["処理フロー", input.flows.length], ["テーブル", input.tables.length]];
  const meta: Array<[string, string]> = [["文書", docTitle], ["版", input.version ?? "-"], ["作成日", date]];
  if (tpl?.docNumber) meta.push(["文書番号", tpl.docNumber]);
  if (tpl?.organization) meta.push(["組織", tpl.organization]);
  if (tpl?.author) meta.push(["作成者", tpl.author]);
  if (tpl?.classification) meta.push(["区分", tpl.classification]);
  toc.push({ id: "cover", title: "表紙", level: 1 });
  out.push(`<section class="hd-cover" id="cover">
    <div class="hd-cover-meta">${meta.map(([k, v]) => `<span>${esc(k)} <b>${esc(v)}</b></span>`).join("")}</div>
    <h1 class="hd-cover-title">${esc(input.project.name)}</h1>
    <p class="hd-cover-sub">${esc(tpl?.subtitle || `${docTitle}（Harmony 設計データから生成）`)}</p>
    ${input.project.description ? `<p class="hd-cover-desc">${prose(input.project.description)}</p>` : ""}
    <div class="hd-counts">${counts.map(([k, v]) => `<div><b>${v}</b><span>${k}</span></div>`).join("")}</div>
    ${stamps.length ? `<table class="hd-stamps"><tr>${stamps.map((h) => `<th>${esc(h)}</th>`).join("")}</tr><tr>${stamps.map(() => "<td></td>").join("")}</tr></table>` : ""}
    <p class="hd-note">本書は設計データ (JSON) から自動生成した閲覧用の資料です。修正は Harmony 上で行ってください。</p>
  </section>`);
  // 改訂履歴 (document-template.json の revisions。新しいものを上に)
  if (tpl?.revisions.length) {
    toc.push({ id: "revisions", title: "改訂履歴", level: 1 });
    out.push(`<section class="hd-section hd-level-1" id="revisions"><h2 class="hd-title">改訂履歴</h2>${table(
      ["版", "日付", "変更者", "内容"],
      [...tpl.revisions].reverse().map((r) => [esc(r.version), esc(r.date), esc(r.author ?? ""), prose(r.summary)]),
    )}</section>`);
  }

  // 1. 画面一覧
  sec("screens", "画面一覧", 1, table(
    ["No", "画面 ID", "画面名", "種別", "URL", "成熟度"],
    pages.map((s, i) => [String(i + 1), `<a href="#${anchor("screen", s.id)}"><code>${esc(s.id)}</code></a>`, esc(s.name), esc(screenKindLabel(s.kind)), `<code>${esc(s.path)}</code>`, esc(MATURITY[s.maturity ?? ""] ?? s.maturity ?? "")]),
  ), "1");

  // 2. 画面遷移
  const tr = input.transitions ?? [];
  sec("transitions", "画面遷移", 1, table(
    ["No", "遷移元", "遷移先", "契機"],
    tr.map((t, i) => [String(i + 1), esc(screenName.get(t.sourceScreenId) ?? t.sourceScreenId), esc(screenName.get(t.targetScreenId) ?? t.targetScreenId), esc(t.label ?? t.trigger ?? "")]),
  ), "2");

  // 3. 画面設計
  toc.push({ id: "screen-design", title: "画面設計", level: 1 });
  out.push(`<section class="hd-section hd-level-1" id="screen-design"><h2 class="hd-title"><span class="hd-chapter">3</span>画面設計</h2></section>`);
  input.screens.forEach((s, i) => {
    const items = s.items ?? [];
    const relFlows = input.flows.filter((f) => f.meta.screenId === s.id || items.some((it) => (it.events ?? []).some((e) => e.handlerFlowId === f.meta.id)));
    const defs = input.layoutComponents ?? [];
    const viewDefs = input.viewDefinitions ?? [];
    const screenIdSet = new Set(input.screens.map((x) => x.id));
    const flowIdSet = new Set(input.flows.map((x) => x.meta.id));
    const expandedNodes = s.layout ? (expandLayout(s.layout.nodes, defs).nodes as LayoutNode[]) : [];
    const layoutIssues = validateLayoutWithComponents(s.layout, items, defs, screenIdSet);
    const layoutNames = screenNames(s, LAYOUT_NODE_LABELS);
    for (const li of layoutIssues.filter((x) => x.severity !== "info")) {
      const lid = li as { nodeId?: string; itemId?: string; componentId?: string; human?: string };
      // 人向けの文は、点検が部品・項目の名前で作ったもの (同じ問題の値から。#1785)
      issues.push(withText({ severity: li.severity, section: `画面 ${s.name ?? s.id}`, ref: { kind: "screen" as const, id: s.id } }, issueText`${screenProblemPart(li.message, layoutNames, { nodeId: lid.nodeId, itemId: lid.itemId, componentId: lid.componentId }, LAYOUT_NODE_LABELS, lid.human)}`));
    }
    const unplaced = layoutIssues.filter((x) => x.code === "unplaced-item").length;
    if (s.layout && unplaced) issues.push({ severity: "info", section: `画面 ${s.name ?? s.id}`, message: `画面に配置されていない項目が ${unplaced} 件あります`, ref: { kind: "screen", id: s.id } });
    if (!s.layout) issues.push({ severity: "warning", section: `画面 ${s.name ?? s.id}`, message: "画面レイアウト (業務部品) が未作成です", ref: { kind: "screen", id: s.id } });
    // 配置済みかは点検と同じ判定 (手書きの部品の引数に渡した項目も配置済み。#1659)
    const unplacedIds = new Set(layoutIssues.filter((x) => x.code === "unplaced-item").map((x) => x.itemId));
    const events = items.flatMap((it) => (it.events ?? []).map((e) => [esc(it.label ?? it.id), esc(e.id ?? ""), e.handlerFlowId ? `<a href="#${anchor("flow", e.handlerFlowId)}">${esc(input.flows.find((f) => f.meta.id === e.handlerFlowId)?.meta.name ?? e.handlerFlowId)}</a>${e.handlerActionId ? ` / ${esc(e.handlerActionId)}` : ""}` : "", esc(e.description ?? "")]));
    let partsCount = 0;
    if (s.layout) walkLayout(expandedNodes, () => { partsCount++; });
    sec(anchor("screen", s.id), `${s.name ?? s.id}`, 2, `
      ${infoGrid([["画面 ID", `<code>${esc(s.id)}</code>`], ["種別", esc(s.purpose === "gadget" ? "部品画面" : screenKindLabel(s.kind))], ["URL", `<code>${esc(s.path ?? "")}</code>`], ["認証", esc(screenAuthLabel(s.auth))], ...(typeof s.refreshIntervalSeconds === "number" && Number.isInteger(s.refreshIntervalSeconds) && s.refreshIntervalSeconds >= 1 ? [["読み直し", esc(`${s.refreshIntervalSeconds} 秒ごと (画面が見えている間)`)] as [string, string]] : []), ["成熟度", esc(MATURITY[s.maturity ?? ""] ?? s.maturity ?? "")], ["関連処理", relFlows.map((f) => `<a href="#${anchor("flow", f.meta.id)}">${esc(f.meta.name ?? f.meta.id)}</a>`).join("、")]])}
      ${s.description ? `<p class="hd-desc">${prose(s.description)}</p>` : ""}
      ${screenStreamHtml(s.stream, flowIdSet)}
      <h4 class="hd-sub">画面レイアウト${s.layout ? `<small>部品 ${partsCount}</small>` : ""}</h4>
      ${layoutToHtml(s.layout, items, defs, viewDefs)}
      <h4 class="hd-sub">項目定義<small>${items.length} 件</small></h4>
      ${table(["No", "項目名", "項目 ID", "型", "桁 / 範囲", "必須", "入出力", "書式・選択肢", "説明"], items.map((it, k) => [
        String(k + 1),
        esc(it.label ?? "") + (it.nonVisual ? ` <span class="hd-tag">非表示</span>` : s.layout && unplacedIds.has(it.id) ? ` <span class="hd-tag">未配置</span>` : ""),
        `<code>${esc(it.id)}</code>`,
        esc(typeText(it.type)),
        esc([it.minLength !== undefined || it.maxLength !== undefined ? `${it.minLength ?? ""}〜${it.maxLength ?? ""}桁` : "", it.min !== undefined || it.max !== undefined ? `${it.min ?? ""}〜${it.max ?? ""}` : ""].filter(Boolean).join(" ")),
        it.required ? "○" : "",
        esc(DIRECTION[it.direction ?? ""] ?? it.direction ?? ""),
        esc([it.pattern ?? "", (it.options ?? []).map((o) => o.label).join(" / ")].filter(Boolean).join(" ")),
        prose(it.description ?? ""),
      ]), "hd-items")}
      ${events.length ? `<h4 class="hd-sub">イベント</h4>${table(["項目", "イベント", "処理", "説明"], events)}` : ""}
    `, `3-${i + 1}`);
  });

  // 4. 処理設計
  sec("flows", "処理一覧", 1, table(
    ["No", "処理 ID", "処理名", "種別", "画面", "アクション数"],
    input.flows.map((f, i) => [String(i + 1), `<a href="#${anchor("flow", f.meta.id)}"><code>${esc(f.meta.id)}</code></a>`, esc(f.meta.name), esc(processFlowTypeLabel(f.meta.flowType)), esc(f.meta.screenId ? screenName.get(f.meta.screenId) ?? f.meta.screenId : ""), String(f.actions.length)]),
  ), "4");
  input.flows.forEach((f, i) => {
    const actionsHtml = f.actions.map((a) => {
      const rows = buildOutline(a.steps ?? [], a, ctx);
      const labels = buildVarLabels(a);
      const outline = table(["No", "区分", "処理内容", "対象", "条件・備考"], rows.map((r) => [
        `<code>${esc(r.no)}</code>`, esc(r.kind),
        `<span style="padding-left:${r.depth * 14}px">${r.type === "branch-arm" ? "▸ " : ""}${esc(r.text)}</span>`, esc(r.target), r.type === "branch-arm" && r.condition !== undefined ? conditionCell(r.condition, labels, r.note) : noteCell(r.note, r.runIf, labels),
      ]), "hd-outline");
      const io = [
        ...(a.inputs ?? []).map((p) => ["入力", `<code>${esc(p.name)}</code>`, esc(typeText(p.type)), p.required ? "○" : "", esc(p.description ?? "")]),
        ...(a.outputs ?? []).map((p) => ["出力", `<code>${esc(p.name)}</code>`, esc(typeText(p.type)), "", esc(p.description ?? "")]),
      ];
      return `<div class="hd-action">
        <h4 class="hd-sub">アクション: ${esc(a.name ?? a.id ?? "")}${a.httpRoute ? `<small><code>${esc(a.httpRoute.method)} ${esc(a.httpRoute.path)}</code></small>` : ""}</h4>
        ${a.description ? `<p class="hd-desc">${prose(a.description)}</p>` : ""}
        ${io.length ? table(["区分", "名前", "型", "必須", "説明"], io) : ""}
        ${responseStreamsHtml(a.responses)}
        <div class="hd-diagram-wrap">${diagramToSvg(layoutFlow(a, ctx), `${f.meta.name ?? f.meta.id} ${a.name ?? ""} の処理フロー図`)}</div>
        ${outline}
        ${decisionTablesHtml(a, labels, rows)}
        <h4 class="hd-sub">テスト観点<small>分岐と終了から自動導出</small></h4>
        ${table(["No", "区分", "条件", "期待結果", "終了ステップ"], deriveTestViewpoints(a).map((v) => [
          String(v.no), `<span class="hd-sev ${v.category === "正常系" ? "hd-sev-ok" : "hd-sev-error"}">${v.category}</span>`,
          (v.conditionWords ?? v.conditions).map((c) => esc(c)).join("<br>"), esc(v.expected), `<code>${esc(v.stepNo)}</code>`,
        ]), "hd-tests")}
      </div>`;
    }).join("");
    sec(anchor("flow", f.meta.id), f.meta.name ?? f.meta.id, 2, `
      ${infoGrid([["処理 ID", `<code>${esc(f.meta.id)}</code>`], ["種別", esc(processFlowTypeLabel(f.meta.flowType))], ["画面", f.meta.screenId ? `<a href="#${anchor("screen", f.meta.screenId)}">${esc(screenName.get(f.meta.screenId) ?? f.meta.screenId)}</a>` : ""], ["成熟度", esc(MATURITY[f.meta.maturity ?? ""] ?? f.meta.maturity ?? "")]])}
      ${f.meta.description ? `<p class="hd-desc">${prose(f.meta.description)}</p>` : ""}
      ${actionsHtml}
    `, `4-${i + 1}`);
  });

  // 5. テーブル定義
  const crud = deriveCrud(input.flows, input.tables);
  sec("tables", "テーブル一覧", 1, table(
    ["No", "テーブル名", "物理名", "分類", "列数"],
    input.tables.map((t, i) => [String(i + 1), `<a href="#${anchor("table", t.id)}">${esc(t.name)}</a>`, `<code>${esc(t.physicalName)}</code>`, esc(t.category), String(t.columns?.length ?? 0)]),
  ), "5");
  input.tables.forEach((t, i) => {
    const usage = crud.rows.filter((r) => r.cells[t.id]?.length).map((r) => [`<a href="#${anchor("flow", r.flowId)}">${esc(r.flowName)}</a>`, (r.cells[t.id] ?? []).join("")]);
    // 影響範囲: この表の列に結び付いた画面項目 (binding.kind=tableColumn)
    const colLabel = new Map((t.columns ?? []).map((c) => [c.id ?? c.physicalName, `${c.name ?? ""} (${c.physicalName})`]));
    const boundItems = input.screens.flatMap((sc) => (sc.items ?? [])
      .filter((it) => it.binding?.kind === "tableColumn" && it.binding.ref?.tableId === t.id)
      .map((it) => [`<a href="#${anchor("screen", sc.id)}">${esc(sc.name ?? sc.id)}</a>`, `${esc(it.label ?? "")} <code>${esc(it.id)}</code>`, esc(colLabel.get(it.binding?.ref?.columnId ?? "") ?? it.binding?.ref?.columnId ?? "")]));
    const colName = new Map((t.columns ?? []).map((c) => [c.id ?? c.physicalName, c.physicalName]));
    sec(anchor("table", t.id), `${t.name ?? t.id}（${t.physicalName ?? ""}）`, 2, `
      ${t.description ? `<p class="hd-desc">${prose(t.description)}</p>` : ""}
      ${table(["No", "論理名", "物理名", "型", "長さ", "NN", "PK", "UK", "既定値", "説明"], (t.columns ?? []).map((c, k) => [
        String(k + 1), esc(c.name), `<code>${esc(c.physicalName)}</code>`, esc(c.dataType), esc(c.length !== undefined ? `${c.length}${c.scale !== undefined ? `,${c.scale}` : ""}` : ""),
        c.notNull ? "○" : "", c.primaryKey ? "○" : "", c.unique ? "○" : "", `<code>${esc(c.defaultValue ?? "")}</code>`, prose(c.comment ?? c.description ?? ""),
      ]), "hd-columns")}
      ${t.indexes?.length ? `<h4 class="hd-sub">インデックス</h4>${table(["名前", "列", "一意"], t.indexes.map((x) => [`<code>${esc(x.physicalName)}</code>`, esc((x.columns ?? []).map((c) => colName.get(c.columnId) ?? c.columnId).join(", ")), x.unique ? "○" : ""]))}` : ""}
      <h4 class="hd-sub">利用箇所 (CRUD)</h4>
      ${table(["処理フロー", "操作"], usage)}
      <h4 class="hd-sub">列を参照している画面項目<small>テーブル変更時の影響範囲</small></h4>
      ${table(["画面", "画面項目", "列"], boundItems)}
    `, `5-${i + 1}`);
  });

  // 同じ SQL が何度も出るときは、共通処理にまとめられないかの目安として知らせる (情報)
  // 指摘の鍵 (抑制の対象) は、重大度・部・内容から決まるので、場所や件数を内容に入れない (増減・改名で、抑制が外れないように)。場所は、設計の分析の「SQL」で見られる
  for (const d of findDuplicateSql(deriveSqlCatalog(input))) {
    issues.push({ severity: "info", section: "SQL の重複", message: `同じ SQL が複数か所にあります${d.crossFlow ? " (複数の処理フローにまたがります)" : ""}: ${d.normalized.slice(0, 60)}${d.normalized.length > 60 ? "…" : ""} — 共通処理・ビュー定義にまとめられないか検討してください (場所は、設計の分析の「整理」>「SQL」)`, ref: { kind: "processFlow", id: d.entries[0].flow.id } });
  }

  // 6. CRUD 図
  for (const fnd of crud.findings) issues.push({ severity: "info", section: `CRUD ${tableName.get(fnd.tableId) ?? fnd.tableId}`, message: fnd.message, ref: { kind: "table", id: fnd.tableId } });
  sec("crud", "CRUD 図", 1, `
    <div class="hd-scroll"><table class="hd-table hd-crud"><thead><tr><th>処理フロー ＼ テーブル</th>${crud.tables.map((t) => `<th>${esc(t.name)}</th>`).join("")}</tr></thead><tbody>
    ${crud.rows.map((r) => `<tr><th><a href="#${anchor("flow", r.flowId)}">${esc(r.flowName)}</a></th>${crud.tables.map((t) => `<td class="hd-crud-cell">${(r.cells[t.id] ?? []).map((l) => `<span class="hd-crud-${l}">${l}</span>`).join("")}</td>`).join("")}</tr>`).join("")}
    </tbody></table></div>
    ${crud.findings.length ? `<h3 class="hd-sub">所見 (自動検出)</h3><ul class="hd-findings">${crud.findings.map((f) => `<li><b>${esc(tableName.get(f.tableId) ?? f.tableId)}</b>: ${esc(f.message)}</li>`).join("")}</ul>` : ""}
    <p class="hd-note">処理フローの DB アクセスから自動導出。UPSERT は C+U、在庫減算等の更新系独自操作は U として扱う。</p>
  `, "6");

  // 7. バッチ・定期処理一覧
  const batches = input.flows.filter((f) => f.meta.flowType === "batch" || f.meta.flowType === "scheduled");
  sec("batches", "バッチ・定期処理一覧", 1, table(
    ["No", "処理", "種別", "起動", "説明"],
    batches.flatMap((f) => f.actions.map((a) => [f, a] as const)).map(([f, a], i) => [
      String(i + 1), `<a href="#${anchor("flow", f.meta.id)}">${esc(f.meta.name ?? f.meta.id)}</a> / ${esc(a.name ?? "")}`,
      f.meta.flowType === "scheduled" ? "定期" : "バッチ", esc(actionTriggerLabel(a.trigger)), esc((a.description ?? f.meta.description ?? "").slice(0, 160)),
    ]),
  ), "7");

  // 8. 外部インタフェース一覧 / 9. イベント一覧 (処理フローのステップから導出)
  const ext: string[][] = [];
  const pub = new Map<string, Set<string>>();
  const subs = new Map<string, Set<string>>();
  for (const f of input.flows) {
    const visit = (steps: readonly FlowStep[]) => steps.forEach((st) => {
      const x = st as Record<string, unknown>;
      if (st.kind === "externalSystem") {
        const http = (x.httpCall ?? {}) as { method?: string; url?: string; path?: string };
        ext.push([`<a href="#${anchor("flow", f.meta.id)}">${esc(f.meta.name ?? f.meta.id)}</a>`, `<code>${esc(String(x.systemRef ?? ""))}</code>`, esc([http.method, http.url ?? http.path].filter(Boolean).join(" ")), esc(stepText(st)) + redactionNote(x.responseRedaction)]);
      }
      const topic = String(x.topic ?? x.eventRef ?? x.event ?? "");
      if (st.kind === "eventPublish" && topic) (pub.get(topic) ?? pub.set(topic, new Set()).get(topic)!).add(f.meta.id);
      if (st.kind === "eventSubscribe" && topic) (subs.get(topic) ?? subs.set(topic, new Set()).get(topic)!).add(f.meta.id);
      visit((x.steps as FlowStep[]) ?? []);
      visit((x.subSteps as FlowStep[]) ?? []);
      for (const b of (x.branches as Array<{ steps: FlowStep[] }>) ?? []) visit(b.steps ?? []);
      visit(((x.elseBranch as { steps?: FlowStep[] }) ?? {}).steps ?? []);
      visit((x.onCommit as FlowStep[]) ?? []);
      visit((x.onRollback as FlowStep[]) ?? []);
    });
    for (const a of f.actions) visit(a.steps ?? []);
  }
  sec("interfaces", "外部インタフェース一覧", 1, table(["処理", "外部システム", "呼び出し", "内容"], ext), "8");
  const eventDesc = new Map<string, string>();
  for (const f of input.flows) for (const [k, v] of Object.entries(f.context?.catalogs?.events ?? {})) if (v?.description) eventDesc.set(k, v.description);
  const flowLink = (id: string) => `<a href="#${anchor("flow", id)}">${esc(input.flows.find((f) => f.meta.id === id)?.meta.name ?? id)}</a>`;
  const topics = [...new Set([...pub.keys(), ...subs.keys(), ...eventDesc.keys()])].sort();
  sec("events", "イベント一覧", 1, table(["イベント", "発行する処理", "購読する処理", "説明"], topics.map((t) => [
    `<code>${esc(t)}</code>`, [...(pub.get(t) ?? [])].map(flowLink).join("、"), [...(subs.get(t) ?? [])].map(flowLink).join("、"), esc(eventDesc.get(t) ?? ""),
  ])), "9");
  for (const t of topics) {
    if (!pub.has(t) && eventDesc.has(t)) issues.push({ severity: "info", section: `イベント ${t}`, message: "カタログに定義されていますが、発行する処理フローがありません" });
  }

  // 10. 独自部品 (定義があるときだけ。以降の章番号は 1 つ繰り下がる)
  const compDefs = input.layoutComponents ?? [];
  let chap = 10;
  if (compDefs.length) {
    toc.push({ id: "components", title: "独自部品", level: 1 });
    out.push(`<section class="hd-section hd-level-1" id="components"><h2 class="hd-title"><span class="hd-chapter">${chap}</span>独自部品</h2>
      <p class="hd-desc">このワークスペース専用の再利用部品です。画面では参照部品として置き、差し込み口に値を入れて使います。</p></section>`);
    const usedBy = (id: string) => input.screens.filter((sc) => {
      let hit = false;
      walkLayout(sc.layout?.nodes ?? [], (n) => { if (n.type === "component" && n.componentRef === id) hit = true; });
      return hit;
    });
    const KIND: Record<string, string> = { text: "文言", item: "画面項目", screen: "遷移先画面" };
    compDefs.forEach((c) => {
      const previewItems = c.params.filter((q) => q.kind === "item").map((q) => ({ id: q.id, label: q.label, type: "string", direction: "in" }) as DocScreenItem);
      const previewArgs = Object.fromEntries(c.params.filter((q) => q.kind === "item").map((q) => [q.id, q.id]));
      const preview = layoutToHtml({ version: 1, nodes: [{ id: "preview", type: "component", componentRef: c.id, args: previewArgs }] }, previewItems, compDefs);
      const users = usedBy(c.id);
      sec(anchor("component", c.id), `${c.label}（${c.id}）`, 2, `
        ${c.description ? `<p class="hd-desc">${prose(c.description)}</p>` : ""}
        ${c.implementation?.kind === "handwritten" ? `<p class="hd-desc"><strong>手書きの部品</strong> (生成しない): <code>${esc(c.implementation.module)}</code>${c.implementation.export ? ` の <code>${esc(c.implementation.export)}</code>` : " (default export)"}。差し込み口は部品の引数になる。下の「見た目」は画面デザイナでの仮の見た目。</p>` : ""}
        <h4 class="hd-sub">差し込み口<small>${c.params.length} 件</small></h4>
        ${table(["差し込み口", "ID", "種類", "既定値"], c.params.map((q) => [esc(q.label), `<code>${esc(q.id)}</code>`, esc(KIND[q.kind] ?? q.kind), esc(q.default ?? "")]))}
        <h4 class="hd-sub">見た目</h4>
        ${preview}
        <h4 class="hd-sub">使っている画面<small>${users.length} 画面</small></h4>
        ${users.length ? `<p>${users.map((sc) => `<a href="#${anchor("screen", sc.id)}">${esc(sc.name ?? sc.id)}</a>`).join("、")}</p>` : `<p class="hd-empty">どの画面でも使われていません。</p>`}`);
      if (!users.length) issues.push({ severity: "info", section: `独自部品 ${c.label}`, message: "どの画面でも使われていません" });
    });
    chap = 11;
  }

  // 業務フロー (定義があるときだけ)
  const bflows = input.businessFlows ?? [];
  if (bflows.length) {
    toc.push({ id: "business-flows", title: "業務フロー", level: 1 });
    out.push(`<section class="hd-section hd-level-1" id="business-flows"><h2 class="hd-title"><span class="hd-chapter">${chap}</span>業務フロー</h2>
      <p class="hd-desc">業務の流れを、誰 (レーン) が何をするか (工程) で表します。工程から、実現する画面・処理フローへたどれます。</p></section>`);
    const refs = {
      screens: new Set(input.screens.map((x) => x.id)),
      flows: new Set(input.flows.map((x) => x.meta.id)),
      roles: input.roles ? new Set(Object.keys(input.roles)) : undefined,
    };
    for (const bf of bflows) {
      const found = validateBusinessFlow(bf, refs);
      // 人向けの文は工程・レーンの名前で、機械向けの文 (抑制の印) は前の版のまま。工程・レーンの ID は位置に (#1785)
      for (const x of found.filter((y) => y.severity !== "info")) issues.push({ severity: x.severity, section: `業務フロー ${bf.name}`, message: stripFieldPaths(x.human ?? x.message), detail: x.message, location: { ...(BUSINESS_FLOW_ISSUE_FIELD[x.code] ? { field: BUSINESS_FLOW_ISSUE_FIELD[x.code] } : {}), ids: { ...(x.stepId ? { stepId: x.stepId } : {}), ...(x.laneId ? { laneId: x.laneId } : {}) } }, ref: { kind: "businessFlow", id: bf.id } });
      const laneName = new Map(bf.lanes.map((l) => [l.id, l.name]));
      const stepName = new Map(bf.steps.map((st) => [st.id, st.name]));
      const flowLabel = (id: string) => `<a href="#${anchor("flow", id)}">${esc(input.flows.find((f) => f.meta.id === id)?.meta.name ?? id)}</a>`;
      const screenLabel = (id: string) => screenName.has(id) ? `<a href="#${anchor("screen", id)}">${esc(screenName.get(id))}</a>` : esc(id);
      sec(anchor("business-flow", bf.id), `${bf.name}`, 2, `
        ${infoGrid([["業務フロー ID", `<code>${esc(bf.id)}</code>`], ["成熟度", esc(MATURITY[bf.maturity ?? ""] ?? bf.maturity ?? "")], ["レーン", bf.lanes.map((l) => `${esc(l.name)}（${BUSINESS_LANE_KIND_LABELS[l.kind ?? "person"]}${l.roleRef ? ` / 役割 <code>${esc(l.roleRef)}</code>` : ""}）`).join("、")]])}
        ${bf.description ? `<p class="hd-desc">${prose(bf.description)}</p>` : ""}
        <div class="hd-scroll hd-bf">${businessFlowToSvg(bf, { showRefs: true })}</div>
        <h4 class="hd-sub">工程<small>${bf.steps.length} 件</small></h4>
        ${table(["No", "工程", "レーン", "種類", "画面", "処理フロー", "次の工程", "説明"], bf.steps.map((st, k) => [
          String(k + 1), esc(st.name), esc(laneName.get(st.lane) ?? st.lane), BUSINESS_STEP_KIND_LABELS[st.kind],
          st.screenRef ? screenLabel(st.screenRef) : "", st.processFlowRef ? flowLabel(st.processFlowRef) : "",
          (st.next ?? []).map((n) => `${n.label ? `[${esc(n.label)}] ` : ""}${esc(stepName.get(n.to) ?? n.to)}`).join("<br>"),
          esc(st.description ?? ""),
        ]))}`);
    }
    chap += 1;
  }

  // 帳票 (定義があるときだけ)
  const reports = input.reports ?? [];
  if (reports.length) {
    toc.push({ id: "reports", title: "帳票", level: 1 });
    out.push(`<section class="hd-section hd-level-1" id="reports"><h2 class="hd-title"><span class="hd-chapter">${chap}</span>帳票</h2>
      <p class="hd-desc">紙 (PDF・Excel・CSV) に出力する帳票の設計です。用紙の図は、項目の並びと幅から描いた見本で、実際の出力ではありません。</p></section>`);
    const refs = {
      screens: new Set(input.screens.map((x) => x.id)),
      flows: new Set(input.flows.map((x) => x.meta.id)),
      tables: new Map(input.tables.map((t) => [t.id, new Set((t.columns ?? []).map((c) => c.physicalName))] as const)),
    };
    const srcLabel = (src: string | undefined) => {
      if (!src) return "";
      const p = parseSource(src);
      if (p.kind === "column") return `<a href="#${anchor("table", p.table)}">${esc(tableName.get(p.table) ?? p.table)}</a>.<code>${esc(p.column)}</code>`;
      if (p.kind === "param") return `出力条件 <code>${esc(p.id)}</code>`;
      return `<code>${esc(src)}</code>`;
    };
    for (const rp of reports) {
      for (const x of validateReport(rp, refs).filter((y) => y.severity !== "info")) issues.push({ severity: x.severity, section: `帳票 ${rp.name}`, message: stripFieldPaths(x.human ?? x.message), detail: x.message, location: { ids: { ...(x.sectionId ? { sectionId: x.sectionId } : {}), ...(x.fieldId ? { fieldId: x.fieldId } : {}) }, ...(x.code === "group-without-key" ? { field: "groupBy" } : {}) }, ref: { kind: "report", id: rp.id } });
      const t = rp.trigger;
      const kindLabel = { screen: "画面の操作", batch: "バッチ・定期", api: "外部からの要求" } as const;
      const flowLink = (id: string) => `<a href="#${anchor("flow", id)}">${esc(input.flows.find((f) => f.meta.id === id)?.meta.name ?? id)}</a>`;
      const screenLink = (id: string) => screenName.has(id) ? `<a href="#${anchor("screen", id)}">${esc(screenName.get(id))}</a>` : esc(id);
      sec(anchor("report", rp.id), rp.name, 2, `
        ${infoGrid([
          ["帳票 ID", `<code>${esc(rp.id)}</code>`],
          ["出力", esc([REPORT_FORMAT_LABELS[rp.output?.format ?? "pdf"], rp.output?.format === "csv" ? "" : `${rp.output?.paper ?? "A4"} ${rp.output?.orientation === "landscape" ? "横" : "縦"}`].filter(Boolean).join(" / "))],
          ["成熟度", esc(MATURITY[rp.maturity ?? ""] ?? rp.maturity ?? "")],
          ["出力契機", [t?.kind ? esc(kindLabel[t.kind]) : "", t?.screenRef ? screenLink(t.screenRef) : "", t?.processFlowRef ? flowLink(t.processFlowRef) : "", t?.description ? esc(t.description) : ""].filter(Boolean).join(" / ")],
        ])}
        ${rp.description ? `<p class="hd-desc">${prose(rp.description)}</p>` : ""}
        ${(rp.params ?? []).length ? `<h4 class="hd-sub">出力条件<small>${rp.params!.length} 件</small></h4>${table(["条件", "ID", "型", "必須", "説明"], rp.params!.map((p) => [esc(p.label), `<code>${esc(p.id)}</code>`, esc(p.type ?? ""), p.required ? "○" : "", esc(p.description ?? "")]))}` : ""}
        <h4 class="hd-sub">用紙の見本</h4>
        <div class="hd-scroll hd-rp">${reportToHtml(rp)}</div>
        <h4 class="hd-sub">項目定義<small>${rp.sections.reduce((a, s) => a + s.fields.length, 0)} 件</small></h4>
        ${table(["部", "項目", "種類", "データの出どころ", "集計", "書式", "揃え", "幅 %", "説明"], rp.sections.flatMap((s) => {
          const w = fieldWidths(s.fields);
          return s.fields.map((f, i) => [
            esc(`${REPORT_SECTION_LABELS[s.kind]}${s.name ? `（${s.name}）` : ""}`), esc(f.label || f.id), REPORT_FIELD_KIND_LABELS[f.kind], srcLabel(f.source),
            f.aggregate ? REPORT_AGGREGATE_LABELS[f.aggregate] : "", esc(f.format ?? ""), f.align === "right" ? "右" : f.align === "center" ? "中央" : "左",
            `${Math.round(w[i] * 10) / 10}${f.width === undefined ? " (自動)" : ""}`, esc(f.description ?? ""),
          ]);
        }))}
        ${(rp.sort ?? []).length ? `<p class="hd-note">並び順: ${rp.sort!.map((o) => `<code>${esc(o.field)}</code> ${o.order === "desc" ? "降順" : "昇順"}`).join("、")}</p>` : ""}`);
    }
    chap += 1;
  }

  // 状態遷移・初期データ・非機能要件・ジョブ (汎用定義。あるときだけ)
  {
    const gd = input.genericDefinitions ?? [];
    const sms = gd.filter((g) => g.kind === "state-machine");
    const seeds = gd.filter((g) => g.kind === "seed-data");
    const reqs = gd.filter((g) => g.kind === "requirement");
    const jobs = gd.filter((g) => g.kind === "job-definition");
    if (sms.length + seeds.length + reqs.length + jobs.length) {
      toc.push({ id: "behavior-defs", title: "状態遷移・初期データ・要件・ジョブ", level: 1 });
      out.push(`<section class="hd-section hd-level-1" id="behavior-defs"><h2 class="hd-title"><span class="hd-chapter">${chap}</span>状態遷移・初期データ・要件・ジョブ</h2>
        <p class="hd-desc">業務の状態の移り変わり、テーブルに最初から入れておく行、非機能要件の目標値、定期・出来事を契機に動く処理の定義です。</p></section>`);
      const arr = (v: unknown): Array<Record<string, unknown>> => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object") : []);
      const s = (v: unknown): string => (typeof v === "string" ? v : v === undefined || v === null ? "" : String(v));
      const cell = (v: unknown): string => (v !== null && typeof v === "object" ? JSON.stringify(v) : s(v));
      const flowLink2 = (id: string) => (id ? `<a href="#${anchor("flow", id)}">${esc(input.flows.find((f) => f.meta.id === id)?.meta.name ?? id)}</a>` : "");
      const tableLink = (id: string) => (id ? `<a href="#${anchor("table", id)}">${esc(tableName.get(id) ?? id)}</a>` : "");
      for (const g of sms) {
        const states = arr(g.states), trs = arr(g.transitions);
        const label = new Map(states.map((x) => [s(x.name), s(x.label) || s(x.name)]));
        sec(anchor("state-machine", g.name), `状態遷移: ${g.name}`, 2, `
          ${g.purpose ? `<p class="hd-desc">${prose(s(g.purpose))}</p>` : ""}
          ${isPlainObject(g.stateColumn) ? `<p class="hd-note">状態を入れるカラム: ${tableLink(s((g.stateColumn as Record<string, unknown>).tableId))} の <code>${esc(s((g.stateColumn as Record<string, unknown>).columnId))}</code></p>` : ""}
          <h4 class="hd-sub">状態<small>${states.length} 件</small></h4>
          ${table(["状態", "呼び名", "種類", "説明"], states.map((x) => [`<code>${esc(s(x.name))}</code>`, esc(s(x.label)), [x.initial ? "最初" : x.creatable ? "作るときに使える" : "", x.final ? "終わり" : ""].filter(Boolean).join("・"), esc(s(x.description))]))}
          <h4 class="hd-sub">遷移<small>${trs.length} 件</small></h4>
          ${table(["元の状態", "先の状態", "契機", "条件", "処理フロー"], trs.map((x) => [esc(label.get(s(x.from)) ?? s(x.from)), esc(label.get(s(x.to)) ?? s(x.to)), esc(s(x.trigger)), [esc(s(x.guard)), s(x.guardExpression) ? `<code>${esc(s(x.guardExpression))}</code>` : ""].filter(Boolean).join("<br>"), flowLink2(s(x.processFlowId))]))}
          <h4 class="hd-sub">状態遷移図 (Mermaid)</h4><pre class="hd-code">${esc(stateMachineToMermaid(g as never))}</pre>`);
      }
      for (const g of seeds) {
        const rows = arr(g.rows);
        const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))];
        sec(anchor("seed-data", g.name), `初期データ: ${g.name}`, 2, `
          ${g.purpose ? `<p class="hd-desc">${prose(s(g.purpose))}</p>` : ""}
          ${infoGrid([["対象のテーブル", tableLink(s(g.tableId))], ["行数", `${rows.length} 行`]])}
          ${table(keys.map(esc), rows.slice(0, 200).map((r) => keys.map((k) => esc(cell(r[k])))))}
          ${rows.length > 200 ? `<p class="hd-note">先頭の 200 行だけ載せています (全 ${rows.length} 行)。</p>` : ""}`);
      }
      if (reqs.length) {
        sec("requirements", "非機能要件", 2, table(["要件", "測るもの", "目標", "対象の処理フロー", "説明"], reqs.map((g) => {
          const m = isPlainObject(g.measure) ? (g.measure as Record<string, unknown>) : {};
          return [esc(g.name), esc(s(m.metric)), esc(`${s(m.percentile) ? `${s(m.percentile)} ` : ""}${s(m.operator)} ${s(m.value)}${s(m.unit) ? ` ${s(m.unit)}` : ""}`), flowLink2(s(g.processFlowId)), esc(s(g.purpose))];
        })));
      }
      if (jobs.length) {
        const kindLabel2: Record<string, string> = { cron: "cron", interval: "間隔", event: "出来事", manual: "手で起動", startup: "起動のとき", stream: "流れを受ける" };
        const hasGroup = jobs.some((g) => s(g.exclusionGroup));
        sec("jobs", "ジョブ", 2, table(["ジョブ", "実行の時刻", "処理フロー", "再実行", ...(hasGroup ? ["同時に動かさない組"] : []), "説明"], jobs.map((g) => {
          const sc = isPlainObject(g.schedule) ? (g.schedule as Record<string, unknown>) : {};
          const rt = isPlainObject(g.retry) ? (g.retry as Record<string, unknown>) : {};
          return [esc(g.name), esc(`${kindLabel2[s(sc.kind)] ?? s(sc.kind)}${s(sc.expression) ? ` ${s(sc.expression)}` : ""}${s(sc.systemRef) || s(sc.path) ? ` ${s(sc.systemRef)}${s(sc.path)}` : ""}${Array.isArray(sc.events) && sc.events.length ? ` (出来事 ${sc.events.length} 件)` : ""}${s(sc.timezone) ? ` (${s(sc.timezone)})` : ""}`), flowLink2(s(g.processFlowId)), rt.maxAttempts ? esc(`最大 ${s(rt.maxAttempts)} 回${s(rt.backoff) && s(rt.backoff) !== "none" ? `・${s(rt.backoff) === "fixed" ? "一定" : "だんだん長く"}` : ""}`) : "", ...(hasGroup ? [esc(s(g.exclusionGroup))] : []), esc(s(g.purpose))];
        })));
      }
      chap += 1;
    }
  }

  // DB の関数 (汎用定義 db-function。あるときだけ。#1687)
  {
    const fns = (input.genericDefinitions ?? []).filter((g) => g.kind === "db-function").sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    if (fns.length) {
      toc.push({ id: "db-functions", title: "DB の関数", level: 1 });
      out.push(`<section class="hd-section hd-level-1" id="db-functions"><h2 class="hd-title"><span class="hd-chapter">${chap}</span>DB の関数</h2>
        <p class="hd-desc">処理フローの SQL が呼ぶ、DB の関数 (PostgreSQL) の定義です。移行には、<code>npm run export:db-functions</code> が書き出す CREATE OR REPLACE FUNCTION を入れます。</p></section>`);
      const str = (v: unknown): string => (typeof v === "string" ? v : "");
      for (const g of fns) {
        const params = (Array.isArray(g.params) ? g.params : []).filter(isPlainObject).map((p) => `${str((p as Record<string, unknown>).name)} ${str((p as Record<string, unknown>).type)}`.trim());
        sec(anchor("db-function", g.name), `DB の関数: ${g.name}`, 2, `
          ${g.purpose ? `<p class="hd-desc">${prose(str(g.purpose))}</p>` : ""}
          ${str(g.description) ? `<p class="hd-desc">${prose(str(g.description))}</p>` : ""}
          ${infoGrid([["引数", params.length ? params.map((x) => `<code>${esc(x)}</code>`).join("、") : "なし"], ["返りの型", `<code>${esc(str(g.returns))}</code>`], ["印", esc(str(g.volatility) || "volatile")], ["言語", esc(str(g.language) || "sql")]])}
          <pre class="hd-code">${esc(textOrEmpty(g.body))}</pre>`);
      }
      chap += 1;
    }
  }

  // 見た目の決めごと (汎用定義 design-tokens。あるときだけ。#1859)
  {
    const { def, others } = pickDesignTokens(input.genericDefinitions);
    if (def) {
      const t = resolveDesignTokens(def);
      const w = readDesignTokens(def);
      const roles = [...STANDARD_COLOR_ROLES, ...Object.keys(t.colors).filter((r) => !(STANDARD_COLOR_ROLES as readonly string[]).includes(r)).sort()];
      const sw = (hex: string) => `<span class="hd-swatch" style="background:${isHexColor(hex) ? hex : "transparent"}"></span><code>${esc(hex)}</code>`;
      const dflt = (written: boolean) => (written ? "" : ` <span class="hd-tag">既定</span>`);
      // 段ごとに、書いていない段は「既定」(一部の段だけを書いた組も見分けられるように)
      const px = (steps: readonly string[], vals: Record<string, number>, prefix: string, label: Record<string, string>, written: Record<string, unknown> | undefined) =>
        steps.map((x) => `${esc(label[x] ?? x)} <code>${esc(`${prefix}${x}`)}</code> ${vals[x]}px${written && written[x] !== undefined ? "" : " (既定)"}`).join("、");
      toc.push({ id: "design-tokens", title: "見た目の決めごと", level: 1 });
      out.push(`<section class="hd-section hd-level-1" id="design-tokens"><h2 class="hd-title"><span class="hd-chapter">${chap}</span>見た目の決めごと</h2>
        <p class="hd-desc">画面の色の役割・字の大きさ・余白・角・押せる大きさ・押した反応です。画面の見本と、作るコードは、この決めごとを CSS の変数 (<code>npm run export:design-tokens</code> が書き出す) で受けます。画面ごとには色や大きさを書きません。${others.length ? ` ほかの決めごと (${others.map((o) => esc(o.name)).join("・")}) は使いません。` : ""}</p></section>`);
      // 点検の指摘は checkGenericDefinitions (下) が出す
      sec(anchor("design-tokens", def.name), `見た目の決めごと: ${def.name}`, 2, `
        ${typeof def.description === "string" && def.description ? `<p class="hd-desc">${prose(def.description)}</p>` : ""}
        <div class="hd-scroll"><table class="hd-table"><thead><tr><th>色の役割</th><th>変数</th><th>明るい配色</th><th>暗い配色</th></tr></thead><tbody>
        ${roles.map((r) => `<tr><th>${esc(COLOR_ROLE_LABELS[r as keyof typeof COLOR_ROLE_LABELS] ?? r)}${dflt(!!w.colors?.[r])}</th><td><code>${esc(colorVar(r))}</code></td><td>${sw(t.colors[r].light)}</td><td>${sw(t.colors[r].dark)}${w.colors?.[r] && !w.colors[r].dark ? ` <span class="hd-tag">明るい色のまま</span>` : ""}</td></tr>`).join("")}
        </tbody></table></div>
        ${infoGrid([
          ["字の形", `<code>--font-family</code> ${esc(t.fontFamily)}${dflt(!!w.fontFamily)}`],
          ["字の大きさ", px(TYPE_STEPS, t.typeScale, "--font-size-", TYPE_STEP_LABELS, w.typeScale)],
          ["余白", px(SPACE_STEPS, t.spacing, "--space-", SPACE_STEP_LABELS, w.spacing)],
          ["角の丸み", px(RADIUS_STEPS, t.radius, "--radius-", RADIUS_STEP_LABELS, w.radius)],
          ["押せる大きさ", `<code>--touch-min</code> ${t.touchTarget.minSize}px${dflt(!!w.touchTarget)}`],
          ["押した反応", `${esc(PRESSED_EFFECT_LABELS[t.pressed.effect])} (<code>--pressed-duration</code> ${t.pressed.durationMs}ms)${dflt(!!w.pressed)}`],
        ])}`);
      chap += 1;
    }
  }

  // 権限 (役割・権限の定義、または画面・処理の権限指定があるときだけ)
  const roles = input.roles ?? {};
  const permDefs = input.permissions ?? {};
  const screenSubjects = pages.filter((s) => (s.permissions ?? []).length).map((s) => ({ id: s.id, name: s.name ?? s.id, permissions: s.permissions ?? [] }));
  const actionSubjects = input.flows.flatMap((f) => f.actions.filter((a) => (a.requiredPermissions ?? []).length).map((a) => ({ id: `${f.meta.id}/${a.id ?? ""}`, flowId: f.meta.id, name: `${f.meta.name ?? f.meta.id}${a.id ? ` / ${a.id}` : ""}`, permissions: a.requiredPermissions ?? [] })));
  if (Object.keys(roles).length || Object.keys(permDefs).length || screenSubjects.length || actionSubjects.length) {
    const am = deriveAccessMatrix({ roles, permissions: permDefs, screens: screenSubjects, flows: actionSubjects });
    for (const x of am.issues) issues.push({ severity: x.severity, section: x.target, message: x.message });
    issues.push(...deriveOperationMatrix(input).issues);
    const roleLabel = (id: string) => esc(roles[id]?.name ?? id);
    const mark = (ok: boolean) => (ok ? `<span class="hd-ok">○</span>` : "");
    const matrix = (rows: typeof am.screens, linkOf: (id: string) => string, head: string) => rows.length ? `<div class="hd-scroll"><table class="hd-table hd-crud"><thead><tr><th>${head}</th><th>必要な権限</th>${am.roleIds.map((r) => `<th>${roleLabel(r)}</th>`).join("")}</tr></thead><tbody>
      ${rows.map((r) => `<tr><th>${linkOf(r.id)}</th><td>${r.permissions.map((p) => `<code>${esc(p)}</code>`).join("、")}</td>${am.roleIds.map((rid) => `<td class="hd-crud-cell">${mark(r.roles.includes(rid))}</td>`).join("")}</tr>`).join("")}
      </tbody></table></div>` : `<p class="hd-empty">権限を指定した項目はありません。</p>`;
    const openScreens = pages.length - screenSubjects.length;
    toc.push({ id: "access", title: "権限", level: 1 });
    out.push(`<section class="hd-section hd-level-1" id="access"><h2 class="hd-title"><span class="hd-chapter">${chap}</span>権限</h2>
      <p class="hd-desc">規約の役割・権限と、画面の「必要な権限」・処理の「必要な権限」から導いた一覧です。必要な権限は<b>すべて</b>持つ役割だけが使えます。</p>
      <h3 class="hd-sub">役割<small>${am.roleIds.length} 件</small></h3>
      ${table(["役割", "名称", "継承", "使える権限 (継承を含む)", "説明"], am.roleIds.map((r) => [`<code>${esc(r)}</code>`, esc(roles[r].name ?? ""), (roles[r].inherits ?? []).map((x) => `<code>${esc(x)}</code>`).join("、"), am.effective[r].map((p) => `<code>${esc(p)}</code>`).join("、"), esc(roles[r].description ?? "")]))}
      <h3 class="hd-sub">権限<small>${Object.keys(permDefs).length} 件</small></h3>
      ${table(["権限", "対象", "操作", "範囲", "付与する役割", "説明"], Object.entries(permDefs).map(([k, p]) => [`<code>${esc(k)}</code>`, esc(p.resource ?? ""), esc(p.action ?? ""), esc(p.scope ?? ""), am.roleIds.filter((r) => am.effective[r].includes(k)).map(roleLabel).join("、"), esc(p.description ?? "")]))}
      <h3 class="hd-sub">画面 × 役割<small>${screenSubjects.length} 画面</small></h3>
      ${matrix(am.screens, (id) => `<a href="#${anchor("screen", id)}">${esc(screenName.get(id) ?? id)}</a>`, "画面")}
      ${openScreens > 0 ? `<p class="hd-note">権限を指定していない画面 ${openScreens} 件は、誰でも開けます (認証の要否は各画面の「認証」)。</p>` : ""}
      <h3 class="hd-sub">処理 × 役割<small>${actionSubjects.length} 件</small></h3>
      ${matrix(am.flows, (id) => { const a = actionSubjects.find((x) => x.id === id); return a ? `<a href="#${anchor("flow", a.flowId)}">${esc(a.name)}</a>` : esc(id); }, "処理")}
      <p class="hd-note">権限を指定していない処理は省略しています (誰でも呼び出せる扱い)。</p></section>`);
    chap += 1;
  }

  // メッセージ一覧
  const msgs = Object.entries(input.messages ?? {});
  sec("messages", "メッセージ一覧", 1, table(
    ["No", "メッセージ ID", "文面", "説明"],
    msgs.map(([k, m], i) => [String(i + 1), `<code>@conv.msg.${esc(k)}</code>`, esc(m.template ?? ""), esc(m.description ?? "")]),
  ), String(chap));

  // 要確認事項 (設計の外で検出したものも含める)。命名規約・独自ルールの違反も加え、理由つきで抑制されたものを除く
  // 外から渡された指摘 (backend の点検は種類を付けて渡す)。種類の無いものは、試験の中でも止めずに「そのほか」にする
  for (const x of input.extraIssues ?? []) issues.push(attachIssueKind(x, false));
  issues.push(...checkIntegrity(input), ...checkDesignLint(input), ...checkScreenBehavior(input), ...checkGenericDefinitions(input), ...checkKanbans(input), ...namingIssues(input), ...customRuleIssues(input));
  // どの点検の指摘も、人向けの文・機械向けの文・位置の 3 つを持つ形にそろえる (#1785)。印は機械向けの文から
  // 種類 (#1805) も付け、同じ印の指摘は 1 件にまとめる (重なった数は repeat。抑制は印で決まるので、前の抑制はそのまま効く)
  for (const x of issues) { finalizeIssue(x); x.key = issueKey(x); attachIssueKind(x); }
  const unique = dedupeIssues(issues);
  issues.length = 0;
  issues.push(...unique);
  const { active, status: suppression } = applySuppressions(issues, input.checkSettings?.suppressions ?? [], input.generatedAt ? date : localDate()); // 期限の判定は、利用者の (この環境の) 日付で
  issues.length = 0;
  issues.push(...active);
  const sevLabel = { error: "エラー", warning: "警告", info: "情報" } as const;
  sec("issues", "要確認事項", 1, issues.length
    ? table(["区分", "対象", "内容"], issues.map((x) => {
      const a = x.ref ? `#${anchor(x.ref.kind === "businessFlow" ? "business-flow" : x.ref.kind === "processFlow" ? "flow" : x.ref.kind, x.ref.id)}` : "";
      return [`<span class="hd-sev hd-sev-${esc(x.severity)}">${esc(sevLabel[x.severity] ?? x.severity)}</span>`, a ? `<a href="${a}">${esc(x.section)}</a>` : esc(x.section), esc(x.message)];
    }))
    : `<p class="hd-empty">要確認事項はありません。</p>`, String(chap + 1));
  if (suppression.suppressed.length) out.splice(out.length - 1, 1, out[out.length - 1].replace(/<\/section>$/, `<p class="hd-note">理由つきで抑制している要確認が ${suppression.suppressed.length} 件あります (設計の分析の「要確認」で確認できます)。</p></section>`));

  // 付録: テスト観点 (画面入力)。画面項目の制約から、正常・異常・境界値のケースを導いた一覧。入力のある画面があるときだけ (章番号を動かさないよう、要確認事項の後ろに置く)
  const inputCases = pages.map((s) => ({ s, cases: deriveScreenInputCases(s, { limits: input.limits, regex: input.regex, messages: input.messages }) })).filter((x) => x.cases.length);
  if (inputCases.length) {
    const catClass = (c: string) => (c === "正常系" ? "hd-sev-ok" : c === "境界値" ? "hd-sev-info" : "hd-sev-error");
    toc.push({ id: "input-tests", title: "テスト観点 (画面入力)", level: 1 });
    out.push(`<section class="hd-section hd-level-1" id="input-tests"><h2 class="hd-title"><span class="hd-chapter">付録</span>テスト観点 (画面入力)</h2>
      <p class="hd-desc">画面項目の必須・桁数・範囲・形式から自動で導いた、入力のテストケースです (全 ${inputCases.reduce((n, x) => n + x.cases.length, 0)} 件)。ID は画面・項目・規則から決まります。<code>npm run export:tests</code> で CSV / JSON に書き出せます。</p>
      ${inputCases.map(({ s, cases }) => `<h3 class="hd-sub"><a href="#${anchor("screen", s.id)}">${esc(s.name ?? s.id)}</a><small>${cases.length} 件</small></h3>
      ${table(["ID", "項目", "区分", "観点", "入力", "期待結果"], cases.map((c) => [
        `<code>${esc(c.rule)}</code>`, esc(c.itemLabel), `<span class="hd-sev ${catClass(c.category)}">${c.category}</span>`, esc(c.viewpoint), esc(c.input),
        esc(c.expected) + (c.expectedMessage ? `<br><small>メッセージ: ${esc(c.expectedMessage)}</small>` : ""),
      ]), "hd-incases")}`).join("")}
    </section>`);
  }

  // 載せない章を除く (章の見出しは level-1 の section。それに続く level-2 の節も、章ごと除く)。章番号は振り直す
  const exclude = new Set(tpl?.excludeChapters ?? []);
  let html = out.join("\n");
  let outToc = toc;
  if (exclude.size) {
    const kept: string[] = [];
    let skip = false;
    for (const chunk of out) {
      const m = /^<section class="hd-section hd-level-(\d)" id="([^"]+)"/.exec(chunk);
      if (m) { if (m[1] === "1") skip = exclude.has(m[2]); if (skip) continue; } else if (!chunk.startsWith("<section class=\"hd-cover\"")) { if (skip) continue; }
      kept.push(chunk);
    }
    html = renumberChapters(kept.join("\n"));
    let skipToc = false;
    outToc = toc.filter((t) => { if (t.level === 1) skipToc = exclude.has(t.id) && t.id !== "cover"; return !skipToc; });
  }
  const accent = tpl?.accentColor ? `.hd-doc .hd-cover{border-top-color:${tpl.accentColor}}.hd-doc .hd-title{border-bottom-color:${tpl.accentColor}}` : "";
  return { html: `<article class="hd-doc">${html}</article>`, toc: outToc, css: DESIGN_DOC_CSS + accent, issues, suppression };
}

/** 単体の HTML の、文書内の検索 (章・節の本文に含まれるものだけを残す)。textContent だけを読み、設計の文字は実行しない (続編 第 9 弾 #170) */
const STANDALONE_SEARCH_SCRIPT = `(function(){var q=document.getElementById("hd-q"),c=document.getElementById("hd-q-count");if(!q||!c)return;
var secs=[].slice.call(document.querySelectorAll("main .hd-section")),links=[].slice.call(document.querySelectorAll(".hd-nav a"));
function n(s){return (s||"").normalize("NFKC").toLowerCase()}
var texts=secs.map(function(s){return n(s.textContent)});
q.addEventListener("input",function(){var v=n(q.value.trim()),hit=0;
secs.forEach(function(s,i){var ok=!v||texts[i].indexOf(v)>=0;s.hidden=!ok;if(ok)hit++});
links.forEach(function(a){var t=document.getElementById((a.getAttribute("href")||"").slice(1));a.hidden=!!t&&t.hidden});
c.textContent=v?hit+" 件の章・節が一致":""})})();`;

/** 単体の HTML ファイル (CSS 同梱、目次付き、文書内の検索つき。読み取り専用の写しとして渡せる) にする */
export function renderStandaloneDesignDoc(input: DesignDocInput): string {
  const doc = buildDesignDocument(input);
  const nav = doc.toc.map((t) => `<a class="hd-toc-${t.level}" href="#${t.id}">${esc(t.title)}</a>`).join("");
  return `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(input.project.name)} 設計書</title>
<style>
body{margin:0;font-family:"BIZ UDPGothic","Hiragino Sans","Yu Gothic UI","Meiryo",sans-serif;background:#eef0f3;color:#1d2433}
.hd-shell{display:grid;grid-template-columns:260px minmax(0,1fr);min-height:100vh}
.hd-nav{position:sticky;top:0;height:100vh;overflow:auto;background:#fff;border-right:1px solid #d6dbe3;padding:16px 10px;font-size:13px}
.hd-nav a{display:block;padding:3px 8px;border-radius:4px;color:#2b3446;text-decoration:none}
.hd-nav a:hover{background:#eef2fb}
.hd-toc-1{font-weight:700;margin-top:6px}
.hd-toc-2{padding-left:20px!important;font-size:12.5px;color:#4d576a!important}
main{padding:24px;min-width:0}
@media (max-width:900px){.hd-shell{grid-template-columns:1fr}.hd-nav{position:static;height:auto}}
.hd-nav-search{margin:0 0 8px}.hd-nav-search input{width:100%;box-sizing:border-box;font:inherit;padding:4px 8px;border:1px solid #c9d0db;border-radius:4px}
.hd-nav-count{display:block;font-size:11.5px;color:#5d677a;min-height:1.2em;margin:2px 0 6px}
.hd-snapshot-note{margin:0 0 12px;font-size:12px;color:#5d677a}
.hd-doc [hidden],.hd-nav [hidden]{display:none!important}
@media print{.hd-nav,.hd-snapshot-note{display:none}.hd-shell{display:block}main{padding:0}body{background:#fff}}
${doc.css}
</style></head>
<body><div class="hd-shell"><nav class="hd-nav" aria-label="目次"><div class="hd-nav-search"><input type="search" id="hd-q" placeholder="例: 注文" aria-label="文書内を検索"><span class="hd-nav-count" id="hd-q-count" aria-live="polite"></span></div>${nav}</nav><main><p class="hd-snapshot-note">読み取り専用の写しです${input.generatedAt ? ` (生成: ${esc(input.generatedAt.slice(0, 16).replace("T", " "))})` : ""}。設計の最新の内容は、Harmony で確かめてください。</p>${doc.html}</main></div>
<script>${STANDALONE_SEARCH_SCRIPT}</script></body></html>`;
}

/** 設計書本文の CSS。.hd-doc 配下に閉じる (アプリ内表示と単体 HTML で共通)。紙面は明色固定 */
export const DESIGN_DOC_CSS = `
.hd-doc{--d-ink:#1d2433;--d-muted:#5d677a;--d-line:#d3d9e2;--d-fill:#f3f5f8;--d-accent:#2c56c9;--d-err:#c23b3b;--d-ok:#24804f;color-scheme:light;max-width:1100px;margin:0 auto;display:flex;flex-direction:column;gap:18px;color:var(--d-ink);font-size:13.5px;line-height:1.7}
.hd-doc a{color:var(--d-accent)}
.hd-doc code{font-family:ui-monospace,"SFMono-Regular",Menlo,monospace;font-size:.88em;background:var(--d-fill);padding:0 4px;border-radius:3px;overflow-wrap:anywhere}
.hd-cover,.hd-section{background:#fff;border:1px solid var(--d-line);padding:28px 32px;display:flex;flex-direction:column;gap:12px;min-width:0}
.hd-cover{border-top:6px solid var(--d-ink)}
.hd-cover-meta{display:flex;flex-wrap:wrap;gap:4px 20px;font-size:12px;color:var(--d-muted)}
.hd-cover-meta b{color:var(--d-ink);font-weight:600}
.hd-cover-title{margin:8px 0 0;font-size:2rem;line-height:1.3}
.hd-cover-sub{margin:0;font-size:1.05rem}
.hd-cover-desc{margin:0;color:var(--d-muted);max-width:70ch}
.hd-counts{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));border:1px solid var(--d-line);max-width:560px}
.hd-counts div{display:flex;flex-direction:column;align-items:center;padding:8px}
.hd-counts div+div{border-left:1px solid var(--d-line)}
.hd-counts b{font-size:1.4rem;font-variant-numeric:tabular-nums}
.hd-counts span{font-size:11.5px;color:var(--d-muted)}
.hd-stamps{border-collapse:collapse;align-self:flex-end}
.hd-stamps th,.hd-stamps td{border:1px solid var(--d-ink);width:72px;text-align:center;font-size:11px;font-weight:400;letter-spacing:.2em}
.hd-stamps td{height:62px}
.hd-note{margin:0;font-size:11.5px;color:var(--d-muted)}
.hd-swatch{display:inline-block;width:14px;height:14px;margin-right:6px;vertical-align:-2px;border:1px solid var(--d-line);border-radius:3px}
.hd-code{margin:6px 0 0;padding:8px 10px;background:var(--d-fill);border:1px solid var(--d-line);border-radius:4px;font:11.5px/1.5 ui-monospace,Consolas,monospace;white-space:pre;overflow-x:auto}
.hd-title{margin:0;font-size:1.3rem;border-bottom:2px solid var(--d-ink);padding-bottom:6px;display:flex;gap:10px;align-items:baseline}
.hd-level-2 .hd-title{font-size:1.1rem;border-bottom-width:1px}
.hd-level-1:not(:has(> :nth-child(2))){padding-bottom:14px}
.hd-chapter{font-family:ui-monospace,Menlo,monospace;color:var(--d-accent);font-size:.85em}
.hd-sub{margin:10px 0 0;font-size:.98rem;display:flex;gap:8px;align-items:baseline}
.hd-sub small{font-weight:400;color:var(--d-muted);font-size:.8rem}
.hd-desc{margin:0;max-width:85ch}
.hd-empty{margin:0;color:var(--d-muted)}
.hd-info{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));margin:0;border:1px solid var(--d-line)}
.hd-info div{display:grid;grid-template-columns:76px minmax(0,1fr);border-bottom:1px solid var(--d-line)}
.hd-info dt{background:var(--d-fill);padding:4px 8px;font-size:12px;color:var(--d-muted)}
.hd-info dd{margin:0;padding:4px 8px;min-width:0;overflow-wrap:anywhere}
.hd-table{width:100%;border-collapse:collapse;font-size:12.5px}
.hd-table th{background:var(--d-fill);text-align:left;font-weight:600;padding:5px 8px;border:1px solid var(--d-line);white-space:nowrap}
.hd-table td{padding:5px 8px;border:1px solid var(--d-line);vertical-align:top;overflow-wrap:break-word}
.hd-tag{display:inline-block;font-size:10.5px;padding:0 5px;border-radius:3px;background:#fff1d6;color:#8a5a00}
.hd-scroll{overflow-x:auto}
.hd-crud th,.hd-crud td{text-align:center}
.hd-crud tbody th{text-align:left;white-space:nowrap}
.hd-crud-cell span{font-family:ui-monospace,Menlo,monospace;font-weight:700;margin:0 1px}
.hd-ok{font-weight:700;color:var(--d-accent)}
.hd-rp{border:1px solid var(--d-line);background:var(--d-fill);padding:12px;display:flex;justify-content:center}
.hd-rp .rp-paper{--rp-w:560px}
.rp-paper{width:var(--rp-w,560px);max-width:100%;background:#fff;border:1px solid #9aa3b2;box-shadow:0 1px 4px rgba(0,0,0,.18);padding:22px 20px;display:flex;flex-direction:column;gap:10px;color:#1d2433;font-size:11px;line-height:1.5;box-sizing:border-box}
.rp-landscape{--rp-w:760px}
.rp-section{position:relative;border:1px dashed #b9c1cd;padding:16px 6px 6px}
.rp-tag{position:absolute;top:-1px;left:-1px;background:#e7ebf2;color:#4a5466;font-size:9.5px;padding:0 6px;border-radius:0 0 4px 0}
.rp-row{display:flex;gap:0;min-width:0}
.rp-cell{padding:2px 4px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;box-sizing:border-box}
.rp-right{text-align:right}.rp-center{text-align:center}
.rp-labels .rp-cell{font-weight:700;background:#f3f5f8;border-bottom:1px solid #b9c1cd}
.rp-s-detail .rp-row:not(.rp-labels) .rp-cell{border-bottom:1px solid #e6e9ef;color:#4a5466}
.rp-s-reportHeader .rp-cell{font-size:15px;font-weight:700}
.rp-s-groupFooter .rp-cell,.rp-s-reportFooter .rp-cell{font-weight:700;border-top:1px solid #1d2433}
.rp-k-aggregate{color:#2c56c9}
.rp-empty{color:#8a93a3;font-style:italic}
.rp-selected{outline:2px solid #2c56c9;outline-offset:-1px}
.hd-bf{border:1px solid var(--d-line);background:#fff;padding:6px}
.hd-bf .bf-svg{display:block;max-width:none;font-family:inherit}
@media print{.hd-bf{overflow:visible}.hd-bf .bf-svg{width:100%;height:auto}}
.bf-lane-bg{fill:#fff;stroke:var(--d-line)}.bf-lane-alt .bf-lane-bg{fill:var(--d-fill)}
.bf-lane-head{fill:#e7ebf2;stroke:var(--d-line)}.bf-lane-system .bf-lane-head{fill:#e1eee8}.bf-lane-external .bf-lane-head{fill:#f1ebdc}
.bf-lane-name{font-size:12px;font-weight:700;fill:var(--d-ink)}
.bf-edge{fill:none;stroke:#5d677a;stroke-width:1.4}.bf-edge-back{stroke-dasharray:5 3}.bf-arrowhead{fill:#5d677a}
.bf-edge-label{font-size:11px;fill:var(--d-accent);font-weight:600;paint-order:stroke;stroke:#fff;stroke-width:3px}
.bf-shape{fill:#fff;stroke:var(--d-ink);stroke-width:1.4}.bf-start .bf-shape{fill:#e3f2e9;stroke:var(--d-ok)}.bf-end .bf-shape{fill:#f3e3e3;stroke:var(--d-err)}.bf-decision .bf-shape{fill:#fff6db;stroke:#a8650b}
.bf-step-name{font-size:12px;fill:var(--d-ink)}.bf-ref{font-size:9px;fill:var(--d-accent);font-weight:700}
.hd-crud-C{color:var(--d-ok)}.hd-crud-R{color:var(--d-accent)}.hd-crud-U{color:#a8650b}.hd-crud-D{color:var(--d-err)}
.hd-findings{margin:0;padding-left:1.2em}
.hd-sev{font-size:11px;font-weight:700;padding:0 6px;border-radius:3px;white-space:nowrap}
.hd-sev-error{background:#fbe3e3;color:var(--d-err)}.hd-sev-ok{background:#e5f4ea;color:var(--d-ok)}.hd-sev-warning{background:#fff1d6;color:#8a5a00}.hd-sev-info{background:var(--d-fill);color:var(--d-muted)}
.hd-action{display:flex;flex-direction:column;gap:10px;padding-top:6px;border-top:1px dashed var(--d-line)}
.hd-diagram-wrap{overflow-x:auto;border:1px solid var(--d-line);background:#fafbfc;padding:8px}
.hd-diagram{display:block;margin:0 auto;max-width:100%;height:auto;font-family:inherit}
.fd-node rect,.fd-node polygon{fill:#fff;stroke:#b9c1cd;stroke-width:1.2}
.fd-stripe{fill:#9aa3b2!important;stroke:none!important}
.fd-tone-db rect:first-of-type{stroke:#4a72d1}.fd-tone-db .fd-stripe{fill:#2c56c9!important}
.fd-tone-decision polygon{fill:#fdf1df;stroke:#c98213}
.fd-tone-error rect{fill:#fbe7e7;stroke:var(--d-err)}.fd-tone-ok rect{fill:#e5f4ea;stroke:var(--d-ok)}.fd-tone-start rect{fill:#eef0f3;stroke:#7d879a}
.fd-tone-jump rect:first-of-type,.fd-cond rect:first-of-type,.fd-cond polygon{stroke-dasharray:6 3}
.fd-caption{font-size:10.5px;font-weight:700;fill:#5d677a}.fd-text{font-size:12px;fill:#1d2433}.fd-bold{font-weight:700}
.fd-sub{font-size:10.5px;fill:#2c56c9;font-family:ui-monospace,Menlo,monospace}
.fd-tone-error .fd-text{fill:var(--d-err)}
.fd-frame rect{fill:none;stroke-width:1.3;stroke-dasharray:7 4}
.fd-frame-tx rect{fill:#eef3fd;stroke:#4a72d1}.fd-frame-loop rect{stroke:#b9860b}.fd-frame-rollback rect{fill:#fdf1f1;stroke:var(--d-err)}.fd-frame-commit rect{stroke:var(--d-ok)}
.fd-frame-label{font-size:11px;font-weight:700;fill:#5d677a;font-family:ui-monospace,Menlo,monospace}
.fd-edge path{fill:none;stroke:#9aa3b2;stroke-width:1.4}.fd-edge-error path{stroke:var(--d-err)}.fd-edge-back path{stroke:#b9860b;stroke-dasharray:4 3}.fd-edge-dashed path{stroke-dasharray:5 4}
.fd-head{fill:#9aa3b2}.fd-head-err{fill:var(--d-err)}
.fd-edge-label{font-size:10.5px;fill:#4d576a;paint-order:stroke;stroke:#fafbfc;stroke-width:3px}
.hd-outline td:first-child{white-space:nowrap}
.hd-dt td:not(:first-child),.hd-dt th:not(:first-child){text-align:center}.hd-dt .hd-dt-yes{color:var(--d-ok);font-weight:700}.hd-dt .hd-dt-no{color:var(--d-err);font-weight:700}.hd-dt .hd-dt-any,.hd-dt .hd-dt-na{color:var(--d-muted)}.hd-dt-issues{margin:6px 0 0;padding-left:1.2em;font-size:12.5px}.hd-dt-issues .hd-dt-warn{color:var(--d-err)}.hd-dt-issues .hd-dt-info{color:var(--d-muted)}
.hd-doc .hd-cond-raw{color:var(--d-muted);font-size:.85em;background:none;padding:0}
.hd-items td:nth-child(3) code,.hd-columns td:nth-child(3) code{white-space:nowrap;overflow-wrap:normal}
.hd-items td:nth-child(2){min-width:7em}.hd-items td:nth-child(4),.hd-items td:nth-child(5),.hd-items td:nth-child(6),.hd-items td:nth-child(7){white-space:nowrap}
.hd-tests td:nth-child(2),.hd-tests td:nth-child(5){white-space:nowrap}
.hd-incases td:nth-child(1),.hd-incases td:nth-child(3){white-space:nowrap}
.hd-columns td:nth-child(2){min-width:7em}.hd-columns td:nth-child(n+4):nth-child(-n+8){white-space:nowrap}
.lv-paper{border:1px solid var(--d-line);background:#f7f8fa;padding:14px;display:flex;flex-direction:column;gap:10px;font-size:12.5px}
.lv-stack{display:flex;flex-direction:column;gap:8px;min-width:0}
.lv-h1{font-size:1.25em;font-weight:700;border-bottom:2px solid var(--d-ink);padding-bottom:3px}.lv-h2{font-size:1.08em;font-weight:700}.lv-h3{font-weight:700;color:var(--d-muted)}
.lv-text{margin:0}.lv-tone-muted,.lv-tone-note{color:var(--d-muted);font-size:.92em}.lv-tone-warning{background:#fff6e0;padding:3px 8px}
.lv-sem{margin-top:3px;font-size:.82em;color:var(--d-muted)}.lv-sem::before{content:"※ "}.lv-imp-high>.lv-field .lv-display,.lv-imp-high>.lv-h{font-weight:700}
.lv-box{background:#fff;border:1px solid var(--d-line);border-radius:6px;padding:10px;display:flex;flex-direction:column;gap:8px}
.lv-search-panel{background:#eef3fd}
.lv-box-title{font-weight:700}
.lv-grid{display:grid;gap:8px 14px}.lv-cols-1{grid-template-columns:1fr}.lv-cols-2{grid-template-columns:repeat(2,minmax(0,1fr))}.lv-cols-3{grid-template-columns:repeat(3,minmax(0,1fr))}.lv-cols-4{grid-template-columns:repeat(4,minmax(0,1fr))}
.lv-grid>:not(.lv-field){grid-column:1/-1}
.lv-columns{display:flex;gap:12px}
.lv-field{display:flex;flex-direction:column;gap:2px;min-width:0}
.lv-label{font-size:.9em;font-weight:600;color:var(--d-muted);display:flex;gap:5px;align-items:center;flex-wrap:wrap}
.lv-label code{font-weight:400;font-size:.85em}
.lv-req{font-size:10px;color:#fff;background:var(--d-err);padding:0 4px;border-radius:2px}
.lv-input{min-height:24px;border:1px solid #b9c1cd;border-radius:4px;background:#fff;padding:1px 6px}
.lv-display{border-bottom:1px dotted #b9c1cd;color:var(--d-muted)}
.lv-table-wrap{display:flex;flex-direction:column;gap:3px;min-width:0;max-width:100%}
.lv-table-scroll{overflow-x:auto;max-width:100%}
.lv-table-title{font-weight:700;display:flex;gap:6px;align-items:baseline;flex-wrap:wrap}
.lv-table-src{font-weight:400;font-size:.85em;color:var(--d-muted)}
.lv-table th{white-space:nowrap}.lv-table td.lv-num{text-align:right}.lv-table td.lv-center{text-align:center}.lv-table-state{text-align:center;color:var(--d-muted)}
.lv-table{border-collapse:collapse;width:100%;background:#fff}.lv-table th,.lv-table td{border:1px solid var(--d-line);padding:3px 6px;text-align:left;font-size:.92em}.lv-table th{background:var(--d-fill)}
.lv-component{border:1px dashed var(--d-accent,#2b5bd7);border-radius:6px;padding:6px;display:flex;flex-direction:column;gap:6px;background:rgba(43,91,215,.04)}
.lv-component-tag{font-size:11px;font-weight:700;color:var(--d-accent,#2b5bd7)}
.lv-table-empty,.lv-image,.lv-html,.lv-missing,.lv-empty{border:1px dashed #b9c1cd;padding:6px;color:var(--d-muted);text-align:center;background:#fff}
.lv-bar{display:flex;gap:6px;flex-wrap:wrap}.lv-align-right{justify-content:flex-end}.lv-align-center{justify-content:center}.lv-align-between{justify-content:space-between}
.lv-btn{display:inline-block;padding:2px 12px;border:1px solid #b9c1cd;border-radius:4px;background:#fff;font-weight:600}.lv-btn-primary{background:#2f5bd3;border-color:#2f5bd3;color:#fff}.lv-btn-danger{border-color:var(--d-err);color:var(--d-err)}
.lv-link{color:var(--d-accent);text-decoration:underline}
.lv-message{background:#e9effd;color:var(--d-accent);padding:4px 8px;border-radius:4px}
.lv-divider{border:0;border-top:1px solid var(--d-line);margin:0}
.lv-tabs .lv-tab-strip{display:flex;gap:2px;border-bottom:1px solid var(--d-line)}.lv-tab-strip span{padding:2px 10px}.lv-tab-strip .active{font-weight:700;border:1px solid var(--d-line);border-bottom:0;background:#fff}
@media (max-width:700px){.hd-info{grid-template-columns:1fr}.hd-counts{grid-template-columns:repeat(2,1fr)}.hd-cover,.hd-section{padding:18px}}
@media print{.hd-section{break-inside:auto;border:0;padding:0 0 12px}.hd-level-1{break-before:page}.hd-cover{break-after:page;border:0}}
`;
