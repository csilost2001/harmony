/**
 * 生成の指示書 (designer__get_generation_brief): コードを生成する AI が、設計から集める情報を、1 つの文書にまとめる。
 *
 * 処理フローごと: 何を作るか・技術スタック・処理の流れ (言葉)・使うテーブル・規約の参照・関連する画面の項目・テスト観点・記録の呼び方。
 * 画面ごと: 項目の制約・部品の並び (部品の木。空のとき・読み込み中・長い文・大事さも)・見た目の決めごと (CSS の変数。#1859)・関連する処理フロー・遷移・テスト観点・記録の呼び方。
 * 中身 (工程の原本など) を丸ごとは載せない。必要なら get_process_flow / get_table で読む。大きさには上限がある。
 * 仕様: docs/spec/code-generation.md
 */
import { clampLinesOf, colorVar, deriveTestViewpointSheet, expandComponentNode, pickDesignTokens, readDesignTokens, resolveDesignTokens, RADIUS_STEPS, SPACE_STEPS, STANDARD_COLOR_ROLES, TYPE_STEPS, LAYOUT_NODE_LABELS, requiredPathParams, screenFilterProblems, screenLoadActions, screenNavProblems, walkAllSteps, walkLayout, type DesignDocInput, type DocFlow, type LayoutNode, type DocScreen, type DocTable } from "@harmony/shared";
import { loadDesignInputFromRoot } from "./designInput.js";
import { readProject } from "./projectStorage.js";
import { actionsOf, flowContext, storyOf } from "./handlers/designInsight.js";

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const MAX_STORY_CHARS = 40000;
const MAX_TABLES = 30, MAX_ITEMS = 80, MAX_CASES = 60, MAX_CONV = 60, MAX_LAYOUT_NODES = 300, MAX_LAYOUT_TEXT = 80;
const more = <T,>(items: T[], max: number): { shown: T[]; extra: number } => ({ shown: items.slice(0, max), extra: Math.max(0, items.length - max) });

function tableBlock(t: DocTable): string {
  const cols = (t.columns ?? []).map((c) => `- \`${c.physicalName}\` ${c.name ?? ""} — ${c.dataType ?? "?"}${c.length ? `(${c.length}${c.scale ? `,${c.scale}` : ""})` : ""}${c.primaryKey ? " PK" : ""}${c.notNull ? " NOT NULL" : ""}${c.unique ? " UNIQUE" : ""}${c.autoIncrement ? " AUTO" : ""}${c.defaultValue ? ` 既定 ${c.defaultValue}` : ""}`);
  const fks = (t.constraints ?? []).filter((c) => c.kind === "foreignKey").map((c) => `- 外部キー: ${(c.columnIds ?? []).join(", ")} → ${c.referencedTableId ?? "?"}`);
  // 排他制約 (#1846): 行をまたぐ規則。PostgreSQL のほかの DB では DDL に出ないので、生成するコード (登録・更新の処理) で守る
  const colName = (id: string) => (t.columns ?? []).find((c) => c.id === id)?.physicalName ?? id;
  const exs = (t.constraints ?? []).filter((c) => c.kind === "exclusion").map((c) => `- 排他制約 ${c.physicalName ?? c.id ?? ""}: どの 2 行も (${(c.elements ?? []).map((e) => `${e.columnId ? colName(e.columnId) : e.expression ?? "?"} ${e.operator ?? "?"}`).join(" かつ ")}) にならない${c.where ? ` (条件: ${c.where})` : ""}。PostgreSQL では DB が守る。ほかの DB では、登録・更新の処理で、重なる行が無いことを確かめる`);
  return [`### ${t.name ?? t.physicalName ?? t.id} (\`${t.physicalName ?? ""}\`, id: ${t.id})`, ...cols, ...fks, ...exs].join("\n");
}

/** ドメインの単位・丸め規則 (`context.catalogs.domains`) と、工程の結果の形 (`outputBinding.shape`)。生成コードの桁・丸め・型がずれないように */
function unitAndRounding(flow: DocFlow, actions: ReadonlyArray<object>): string[] {
  const out: string[] = [];
  const domains = (flow as { context?: { catalogs?: { domains?: unknown } } }).context?.catalogs?.domains;
  if (isRecord(domains)) {
    for (const [name, d] of Object.entries(domains)) {
      if (!isRecord(d) || (d.unit === undefined && d.rounding === undefined)) continue;
      out.push(`- ドメイン \`${name}\`: ${[d.unit !== undefined ? `単位 ${String(d.unit)}` : "", d.rounding !== undefined ? `丸め ${String(d.rounding)}` : ""].filter(Boolean).join(" / ")}`);
    }
  }
  for (const act of actions) {
    try {
      for (const st of walkAllSteps(Array.isArray((act as { steps?: unknown }).steps) ? ((act as { steps?: unknown }).steps as never) : undefined)) {
        const ob = isRecord(st) ? st.outputBinding : undefined;
        if (isRecord(ob) && (ob.shape === "one" || ob.shape === "list") && typeof ob.name === "string") out.push(`- 変数 \`${ob.name}\` (工程 \`${String((st as Record<string, unknown>).id ?? "?")}\`): ${ob.shape === "one" ? "1 件" : "一覧 (0 件以上)"}`);
      }
    } catch { /* 壊れた工程は飛ばす */ }
  }
  return out.slice(0, 40);
}

function convRefs(obj: unknown): string[] {
  return [...new Set([...JSON.stringify(obj).matchAll(/@conv\.[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)*/g)].map((m) => m[0]))].sort();
}

function resolveConv(ref: string, input: Awaited<ReturnType<typeof loadDesignInputFromRoot>>["input"]): string {
  const [, group, key] = ref.split(".");
  const pick = (m: Record<string, unknown> | undefined) => (m && key ? m[key] : undefined);
  const v = group === "limit" ? pick(input.limits) : group === "regex" ? pick(input.regex) : group === "msg" ? pick(input.messages) : group === "role" ? pick(input.roles) : group === "permission" ? pick(input.permissions) : undefined;
  if (v === undefined) return "";
  const s = JSON.stringify(v);
  return s.length > 160 ? `${s.slice(0, 159)}…` : s;
}

function itemLine(i: NonNullable<DocScreen["items"]>[number]): string {
  const parts = [i.type !== undefined ? String(typeof i.type === "string" ? i.type : JSON.stringify(i.type)) : "", i.direction ?? "", i.required ? "必須" : "", i.minLength !== undefined ? `最小 ${i.minLength} 文字` : "", i.maxLength !== undefined ? `最大 ${i.maxLength} 文字` : "", i.min !== undefined ? `≥ ${i.min}` : "", i.max !== undefined ? `≤ ${i.max}` : "", i.pattern ? `形式 ${i.pattern}` : ""].filter(Boolean);
  return `- \`${i.id}\` ${i.label ?? ""} — ${parts.join(" / ")}`;
}

function recordHowTo(kind: string, id: string): string {
  return [
    "## 生成したら",
    "",
    `1. \`designer__record_generation\` で、作ったファイルを記録する (\`sources\` に元にした設計: \`{ "kind": "${kind}", "id": "${id}" }\`)。テストのファイルは、パスに \`test\` か \`spec\` を含める`,
    "2. テストの名前かコメントに、テスト観点の ID を書く (観点表の ID。下の「テスト観点」) — `designer__check_test_coverage` が覆い方を数える",
    "3. 設計が変わったら、再生成の前に `designer__check_generation_drift` と `designer__get_regeneration_diff`",
  ].join("\n");
}

/** 技術スタックの JSON。TypeScript のバックエンドで ORM が未指定なら、既定 (prisma) で作ることを添える (#1560) */
function techStackBlock(techStack: unknown): string {
  const block = "```json\n" + JSON.stringify(techStack, null, 2) + "\n```";
  const backend = isRecord(techStack) && isRecord(techStack.backend) ? techStack.backend : undefined;
  if (backend?.language === "typescript" && backend.orm === undefined) return `${block}\n\nORM は未指定 (backend.orm)。既定の prisma として作る。`;
  return block;
}

export async function buildGenerationBrief(root: string, args: { processFlowId?: string; screenId?: string }): Promise<string> {
  const { input } = await loadDesignInputFromRoot(root);
  const project = await readProject(root);
  const techStack = isRecord(project) ? project.techStack : undefined;
  const testCtx = { limits: input.limits, regex: input.regex, messages: input.messages };
  const out: string[] = [];

  if (args.processFlowId) {
    const flow = input.flows.find((f: DocFlow) => f.meta.id === args.processFlowId);
    if (!flow) throw new Error(`処理フロー「${args.processFlowId}」が見つかりません (designer__list_process_flows で一覧)`);
    const screen = flow.meta.screenId ? input.screens.find((s) => s.id === flow.meta.screenId) : undefined;
    const tableIds = new Set<string>();
    // 設計は途中でも保存できる (工程が null・文字列だったり、actions が配列でなかったりする)。壊れた部分は飛ばす
    const actionList = Array.isArray(flow.actions) ? flow.actions.filter(isRecord) : [];
    for (const act of actionList) {
      try { for (const st of walkAllSteps(Array.isArray(act.steps) ? (act.steps as never) : undefined)) { const t = isRecord(st) ? st.tableId : undefined; if (typeof t === "string") tableIds.add(t); } } catch { /* 壊れた工程は飛ばす */ }
    }
    const tables = input.tables.filter((t) => tableIds.has(t.id));
    const convs = convRefs(flow);
    const sheet = deriveTestViewpointSheet({ ...testCtx, screens: [], flows: [flow] });
    const cases = sheet.flows.flatMap((f) => f.cases);

    out.push(`# 生成の指示書: ${flow.meta.name ?? flow.meta.id} (処理フロー \`${flow.meta.id}\`)`, "");
    out.push("## 何を作るか", "", flow.meta.description ?? "(説明なし)", "");
    for (const a of actionList) out.push(`- アクション \`${a.id ?? ""}\` ${a.name ?? ""}${a.httpRoute ? ` — ${a.httpRoute.method} ${a.httpRoute.path}${a.httpRoute.auth ? ` (認証: ${a.httpRoute.auth})` : ""}` : ""}${a.requiredPermissions?.length ? ` / 必要な権限: ${a.requiredPermissions.join(", ")}` : ""}`, ...streamLines(a.responses), ...redactionLines(a.steps));
    out.push("", "## 技術スタック", "", techStack ? techStackBlock(techStack) : "(未設定。designer__get_tech_stack / save_tech_stack)", "");
    let story: string;
    try { story = storyOf(flow as never, actionsOf(flow as never, undefined), await flowContext(root)); } catch { story = "(処理の流れを組み立てられませんでした。設計が壊れている可能性があります。designer__check_design で確かめてください)"; }
    if (story.length > MAX_STORY_CHARS) story = `${story.slice(0, MAX_STORY_CHARS)}\n\n(長いので ${MAX_STORY_CHARS} 文字で切りました。続きは designer__get_flow_story { processFlowId, actionId } でアクションごとに)`;
    out.push("## 処理の流れ", "", "条件は言葉で書いてある。もとの式は designer__get_step で読む。", "", story, "");
    const tb = more(tables, MAX_TABLES);
    out.push("## 使うテーブル", "", tb.shown.length ? tb.shown.map(tableBlock).join("\n\n") : "(この処理フローが直接使うテーブルはありません)", ...(tb.extra ? [`\n(ほか ${tb.extra} 件)`] : []), "");
    const rules = unitAndRounding(flow, actionList);
    if (rules.length) out.push("## 単位・丸め・結果の形 (設計で決めてある。コードでそのまま守る)", "", ...rules, "");
    const cv = more(convs, MAX_CONV);
    out.push("## 規約の参照 (@conv.*)", "", cv.shown.length ? cv.shown.map((r) => `- \`${r}\`${resolveConv(r, input) ? ` = ${resolveConv(r, input)}` : ""}`).join("\n") : "(なし)", ...(cv.extra ? [`\n(ほか ${cv.extra} 件)`] : []), "");
    if (screen) {
      const it = more(screen.items ?? [], MAX_ITEMS);
      out.push(`## 呼び出す画面: ${screen.name ?? screen.id} (\`${screen.id}\`)`, "", ...it.shown.map(itemLine), ...(it.extra ? [`(ほか ${it.extra} 件)`] : []), "");
    }
    const cs = more(cases, MAX_CASES);
    out.push("## テスト観点", "", cs.shown.length ? cs.shown.map((c) => `- \`${c.id}\` [${c.category}] ${c.conditions.join(" かつ ") || "(条件なし)"} → ${c.expected}${c.status ? ` (HTTP ${c.status})` : ""}`).join("\n") : "(なし)", ...(cs.extra ? [`\n(ほか ${cs.extra} 件。designer__get_test_viewpoints で全部)`] : []), "");
    out.push(recordHowTo("processFlow", flow.meta.id));
    return out.join("\n");
  }

  if (args.screenId) {
    const screen = input.screens.find((s) => s.id === args.screenId);
    if (!screen) throw new Error(`画面「${args.screenId}」が見つかりません (designer__list_screens で一覧)`);
    const flows = input.flows.filter((f) => f.meta.screenId === screen.id);
    const outgoing = (input.transitions ?? []).filter((t) => t.sourceScreenId === screen.id);
    const sheet = deriveTestViewpointSheet({ ...testCtx, screens: [screen], flows: [] });
    const cases = sheet.screens.flatMap((s) => s.cases);
    out.push(`# 生成の指示書: ${screen.name ?? screen.id} (画面 \`${screen.id}\`)`, "");
    out.push("## 何を作るか", "", `${screen.description ?? "(説明なし)"}`, "", `- 経路: ${screen.path ?? "(未設定)"} / 種類: ${screen.kind ?? "?"}${screen.auth ? ` / 認証: ${screen.auth}` : ""}${screen.permissions?.length ? ` / 必要な権限: ${screen.permissions.join(", ")}` : ""}`, ...(isRefreshInterval(screen.refreshIntervalSeconds) ? [`- 読み直し: 画面を開いている間、${screen.refreshIntervalSeconds} 秒ごとに表示する値を読み直す (見えない間は止める・入力中の値は消さない。手順書 Step 3-B「読み直しの間隔」)`] : []), ...(isRecord(screen.stream) ? [`- 流し: 処理フロー \`${screen.stream.processFlowId}\` のアクション \`${screen.stream.actionId}\`${streamRoute(input.flows, screen.stream)} の流し (SSE) につなぎ、出来事ごとに描き直す (手順書 Step 3-B「画面の流し」):`, "```json", JSON.stringify(screen.stream, null, 2), "```"] : []), "");
    out.push("## 技術スタック", "", techStack ? techStackBlock(techStack) : "(未設定)", "");
    const it = more(screen.items ?? [], MAX_ITEMS);
    out.push("## 画面項目", "", it.shown.length ? it.shown.map(itemLine).join("\n") : "(項目なし)", ...(it.extra ? [`\n(ほか ${it.extra} 件)`] : []), "");
    out.push(...layoutTreeLines(screen, input));
    out.push(...designTokensBriefLines(input));
    out.push(...navBriefLines(screen, input));
    out.push("## この画面から呼ぶ処理フロー", "", flows.length ? flows.map((f) => `- \`${f.meta.id}\` ${f.meta.name ?? ""} — 生成の指示書: designer__get_generation_brief { processFlowId: "${f.meta.id}" }`).join("\n") : "(なし)", "");
    out.push("## 遷移", "", outgoing.length ? outgoing.map((t) => `- → \`${t.targetScreenId}\`${t.label ? ` (${t.label})` : ""}${t.trigger ? ` 契機: ${t.trigger}` : ""}`).join("\n") : "(なし)", "");
    const cs = more(cases, MAX_CASES);
    out.push("## テスト観点", "", cs.shown.length ? cs.shown.map((c) => `- \`${c.id}\` [${c.category}] ${c.viewpoint} — 入力: ${c.input} → ${c.expected}`).join("\n") : "(なし)", ...(cs.extra ? [`\n(ほか ${cs.extra} 件)`] : []), "");
    out.push(recordHowTo("screen", screen.id));
    return out.join("\n");
  }
  throw new Error("processFlowId か screenId のどちらかを指定してください");
}

const VARIANT_TEXT: Record<string, string> = { primary: "主", secondary: "副", danger: "危険", link: "リンクの見た目", plain: "飾りなし", card: "カード", panel: "枠" };
const TONE_TEXT: Record<string, string> = { muted: "控えめ", note: "注記", warning: "注意" };
const ALIGN_TEXT: Record<string, string> = { left: "左寄せ", center: "中央", right: "右寄せ", between: "両端" };
const clip = (s: string): string => { const t = s.replace(/\s+/g, " ").trim(); return t.length > MAX_LAYOUT_TEXT ? `${t.slice(0, MAX_LAYOUT_TEXT - 1)}…` : t; };

/** 部品 1 つの行: ID・種類・言葉・強さ・結び先。項目に結んだ部品は、画面項目の一覧を指すだけ (制約はそちら) */
function layoutNodeLine(n: LayoutNode): string {
  const p = isRecord(n.props) ? n.props : {};
  const kind = LAYOUT_NODE_LABELS[n.type] ?? String(n.type);
  const parts: string[] = [`\`${n.id}\``, n.type === "heading" && p.level !== undefined ? `${kind} ${String(p.level)}` : kind];
  const words = [p.title, p.label, p.text, n.type === "image" ? p.alt : undefined].find((v): v is string => typeof v === "string" && v.trim() !== "");
  if (words) parts.push(`「${clip(words)}」`);
  if (typeof p.variant === "string") parts.push(VARIANT_TEXT[p.variant] ?? p.variant);
  if (typeof p.tone === "string" && p.tone !== "normal") parts.push(TONE_TEXT[p.tone] ?? p.tone);
  if (p.columns !== undefined) parts.push(`${String(p.columns)} 列`);
  if (p.span !== undefined) parts.push(`幅 ${String(p.span)}`);
  if (typeof p.align === "string") parts.push(ALIGN_TEXT[p.align] ?? p.align);
  if (p.collapsible) parts.push("畳める");
  if (n.type === "component") parts.push(`独自部品 \`${n.componentRef ?? "?"}\``);
  if (n.itemRef) parts.push(`→ 項目 \`${n.itemRef}\``);
  if (typeof p.screenRef === "string") parts.push(`→ 画面 \`${p.screenRef}\``);
  parts.push(...semanticParts(p));
  return parts.join(" ");
}

const IMPORTANCE_TEXT: Record<string, string> = { high: "大事さ: 目立たせる", low: "大事さ: 控えめ" };

/** 部品の意味の欄 (#1859): 空のとき・読み込み中・長い文・大事さ。書いたものだけ */
function semanticParts(p: Record<string, unknown>): string[] {
  const out: string[] = [];
  const act = isRecord(p.emptyAction) ? p.emptyAction : undefined;
  if (typeof p.emptyText === "string" || act) {
    out.push(`/ 空のとき${typeof p.emptyText === "string" ? `「${clip(p.emptyText)}」` : ""}${act && typeof act.label === "string" ? ` + 次の操作のボタン「${clip(act.label)}」${typeof act.screenRef === "string" ? ` (→ 画面 \`${act.screenRef}\`)` : ""}` : ""}`);
  }
  if (p.loading === "spinner" || p.loading === "skeleton" || typeof p.loadingText === "string") {
    out.push(`/ 読み込み中: ${p.loading === "spinner" ? "回る印" : "骨組み"}${typeof p.loadingText === "string" ? `「${clip(p.loadingText)}」` : ""}`);
  }
  const lines = clampLinesOf(p as never);
  if (lines !== undefined) out.push(`/ 長い文: ${lines} 行で切る (続きは …)`);
  else if (p.longText === "wrap") out.push("/ 長い文: 折り返して全部出す");
  if (typeof p.importance === "string" && IMPORTANCE_TEXT[p.importance]) out.push(`/ ${IMPORTANCE_TEXT[p.importance]}`);
  return out;
}

/**
 * 見た目の決めごと (#1859。手順書 Step 3-B「見た目の決めごと」): 作るコードは色・寸法を直書きせず、CSS の変数で受ける。
 * 決めごとの無いプロジェクトでは、この節を出さない (今までの指示書のまま)
 */
function designTokensBriefLines(input: DesignDocInput): string[] {
  const { def, others } = pickDesignTokens(input.genericDefinitions);
  // 決めごとを書いていないプロジェクトでは出さない (今までの指示書のまま。#1859 の「前の設計は今までどおり」)
  if (!def) return [];
  const written = readDesignTokens(def);
  const t = resolveDesignTokens(def);
  const roles = [...STANDARD_COLOR_ROLES, ...Object.keys(t.colors).filter((r) => !(STANDARD_COLOR_ROLES as readonly string[]).includes(r)).sort()];
  const lines = [
    "## 見た目の決めごと (手順書 Step 3-B「見た目の決めごと」)",
    "",
    `- 決めごと: 汎用定義 \`design-tokens/${def.name}\`${others.length ? ` (ほかの ${others.map((o) => o.name).join("・")} は使わない)` : ""}`,
    "- 色・字の大きさ・余白・角を直書きしない (Tailwind の色の段 `bg-blue-600` / 16 進の色 / `text-[13px]` を書かない)。下の CSS の変数で受ける",
    "- 変数の CSS は `npm run export:design-tokens -- <ワークスペース> --out <フロントの置き場>/design-tokens.css` で書き出し、最初に読み込む。Tailwind は `--format tailwind` の theme.extend を tailwind.config に入れ、`bg-primary` `text-on-primary` `text-text-muted` `border-border` `p-md` `rounded-medium` `text-body` `min-h-touch` で受ける",
    "- 暗い配色: 変数の CSS が `prefers-color-scheme: dark` と `<html data-theme=\"dark\">` で切り替える。画面のコードに `dark:` の色を書かない",
    "- 押せる部品 (ボタン・リンク・入力欄) には class `touch-target` (最小の大きさ) と `pressable` (押した反応) を付ける",
    `- 色の役割: ${roles.map((r) => `\`${colorVar(r)}\`${written.colors?.[r] ? "" : " (既定)"}`).join(" ")}`,
    `- 字: \`--font-family\`${written.fontFamily ? "" : " (既定)"} / ${TYPE_STEPS.map((x) => `\`--font-size-${x}\` ${t.typeScale[x]}px`).join(" ")}`,
    `- 余白: ${SPACE_STEPS.map((x) => `\`--space-${x}\` ${t.spacing[x]}px`).join(" ")} / 角: ${RADIUS_STEPS.map((x) => `\`--radius-${x}\` ${t.radius[x]}px`).join(" ")}`,
    `- 押せる大きさ \`--touch-min\` ${t.touchTarget.minSize}px / 押した反応 ${t.pressed.effect} (${t.pressed.durationMs}ms)`,
    "- 部品の「大事さ: 目立たせる」は、主の色 (`--color-primary`) か大きな字 (`--font-size-h2`) で、「控えめ」は `--color-text-muted` で表す",
    "",
  ];
  return lines;
}

/**
 * 部品の並び (#1855): レイアウトの部品の木を、上から順に字下げの一覧で出す。項目に結ばない部品 (見出し・文・区画・ボタン) も出す。
 * 独自部品は、中身を展開して 1 段下に出す (ID は `<部品の ID>__<中の ID>`)。レイアウトの無い画面では何も出さない
 */
function layoutTreeLines(screen: DocScreen, input: DesignDocInput): string[] {
  const nodes = screen.layout?.nodes;
  if (!Array.isArray(nodes) || nodes.length === 0) return [];
  const defs = input.layoutComponents ?? [];
  const lines: string[] = [];
  let total = 0;
  const push = (n: LayoutNode, depth: number) => {
    total++;
    if (lines.length < MAX_LAYOUT_NODES) lines.push(`${"  ".repeat(depth)}- ${layoutNodeLine(n)}`);
  };
  try {
    walkLayout(nodes, (n, _parent, depth) => {
      push(n, depth);
      if (n.type === "component") {
        try { walkLayout(expandComponentNode(n, defs).nodes as LayoutNode[], (x, _q, d) => push(x, depth + 1 + d)); } catch { /* 壊れた独自部品は飛ばす */ }
      }
    });
  } catch {
    lines.push("- (部品の木を読めませんでした。designer__check_design で確かめてください)");
  }
  return [
    "## 部品の並び (上から順。字下げが入れ子。項目の制約は「画面項目」)",
    "",
    ...lines,
    ...(total > lines.length ? [`(ほか ${total - lines.length} 件。designer__get_screen_layout で全部)`] : []),
    "",
  ];
}

/**
 * 一覧の絞り込み・行の選択と行のリンク・リンクの引数・幅ごとの出し分け (#1650。手順書 Step 3-B「一覧とリンク」)。
 * 書いていない画面では何も出さない。点検の指摘 (渡せない引数など) も添える
 */
function navBriefLines(screen: DocScreen, input: DesignDocInput): string[] {
  const lines: string[] = [];
  const items = screen.items ?? [];
  const loads = screenLoadActions(screen, input.flows);
  for (const it of items.filter((i) => i.binding?.kind === "queryParam")) {
    lines.push(`- 絞り込みの入力 \`${it.id}\` → 問い合わせ \`?${it.binding?.path || it.id}=\` (画面を開いたときに読むアクション ${loads.map((l) => `\`${l.flow.meta.id}/${l.action.id ?? "?"}\``).join("・") || "(無し)"} の同じ名前の入力へ)`);
  }
  for (const it of items) {
    const pr = it.presentation;
    if (pr?.selection === "single") lines.push(`- 一覧 \`${it.id}\` は 1 行を選べる (ボタンのイベントの \`@this.item.${it.id}.selectedRow.*\` / \`@screen.${screen.id}.item.${it.id}.selectedRow.*\` はこの行)`);
    if (pr?.rowLink) lines.push(`- 一覧 \`${it.id}\` の行のリンク → 画面 \`${pr.rowLink.screenRef}\` (${input.screens.find((s) => s.id === pr.rowLink?.screenRef)?.path ?? "?"})${pr.rowLink.params ? ` 引数 ${JSON.stringify(pr.rowLink.params)}` : ""}${(() => {
      const own = requiredPathParams(screen.path);
      const implicit = requiredPathParams(input.screens.find((s) => s.id === pr.rowLink?.screenRef)?.path).filter((k) => !Object.hasOwn(pr.rowLink?.params ?? {}, k) && own.includes(k));
      return implicit.length ? ` / この画面の経路から渡す ${implicit.map((k) => `${k} ← @route.${k}`).join("・")}` : "";
    })()}${pr.rowLink.column ? ` / リンクにする列 \`${pr.rowLink.column}\`` : " / 行全体"}`);
  }
  if (screen.layout) {
    walkLayout(screen.layout.nodes, (n) => {
      const p = n.props;
      if (p?.screenRef) {
        // 引数を書いたリンクと、この画面の経路から同じ名前を暗に渡すリンク (書いていない道の引数) を出す
        const path = input.screens.find((s) => s.id === p.screenRef)?.path;
        const own = requiredPathParams(screen.path);
        const implicit = requiredPathParams(path).filter((k) => !Object.hasOwn(p.params ?? {}, k) && own.includes(k));
        const parts = [
          ...(p.params ? [`引数 ${JSON.stringify(p.params)}`] : []),
          ...(implicit.length ? [`この画面の経路から渡す ${implicit.map((k) => `${k} ← @route.${k}`).join("・")}`] : []),
        ];
        if (parts.length) lines.push(`- 部品 \`${n.id}\` のリンク → 画面 \`${p.screenRef}\` (${path ?? "?"}) ${parts.join(" / ")}`);
      }
      if (p?.hideOn?.length) lines.push(`- 部品 \`${n.id}\` は ${p.hideOn.join("・")} の幅では出さない`);
    });
  }
  const problems = [...screenNavProblems(screen, input.screens), ...screenFilterProblems(screen, input.flows)];
  for (const pr of problems) lines.push(`- (要確認) ${pr.message}`);
  if (!lines.length) return [];
  return ["## 一覧とリンク (手順書 Step 3-B「一覧とリンク」)", "", ...lines, ""];
}

/** 読み直しの間隔として使える値か (1 以上の整数。#1635) */
function isRefreshInterval(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 1;
}

/** アクションの流しの応答 (#1635 の 2 段目) を、指示書の行にする */
function streamLines(responses: unknown): string[] {
  if (!Array.isArray(responses)) return [];
  const out: string[] = [];
  for (const r of responses) {
    if (!isRecord(r) || !isRecord(r.stream)) continue;
    const st = r.stream;
    const relay = isRecord(st.relay) ? `${String(st.relay.systemRef)} の ${String(st.relay.path)}` : "?";
    const redact = isRecord(st.relay) && isRecord(st.relay.redaction) ? ` / 上流の行を、行ごとの関数より先に伏せる: ${redactionText(st.relay.redaction)} (土台 src/external/redact.ts の makeStreamLineRedactor。手順書 Step 3-A「流しの応答」)` : "";
    const filter = isRecord(st.lineFilter) ? ` / 行ごとに手書きの関数 \`${String(st.lineFilter.module)}\`${st.lineFilter.export ? ` の \`${String(st.lineFilter.export)}\`` : " (default export)"} を当てる (作らない・上書きしない)` : "";
    const ev = Array.isArray(st.events) && st.events.length ? ` / 出来事: ${st.events.join(", ")}` : "";
    const q = isRecord(st.relay) && isRecord(st.relay.query) ? `?${Object.entries(st.relay.query).map(([k, v]) => `${k}=${String(v)}`).join("&")}` : "";
    const srcs = Array.isArray(st.sources) ? st.sources.filter(isRecord).map((s) => `${String(s.event)} (表 ${String(s.tableId)}${s.where ? ` の ${String(s.where)}` : ""} を ${String(s.intervalSeconds)} 秒ごと。見る列 ${Array.isArray(s.watchColumns) ? s.watchColumns.join("・") : ""}${isRecord(s.payload) ? `。中身 ${Object.entries(s.payload).map(([k, c]) => `${k}←${String(c)}`).join("・")}` : ""}${isRecord(s.closeOnChange) ? `。${String(s.closeOnChange.column)} が変わったら bye (${String(s.closeOnChange.reason)})` : ""})`).join("、") : "";
    out.push(`  - 応答 \`${String(r.id)}\` は流し (SSE): 上流 ${relay}${q} を中継${srcs ? ` / 定期的に読む源: ${srcs}` : ""}${redact}${filter}${ev}${st.heartbeatSeconds ? ` / ping ${st.heartbeatSeconds} 秒ごと` : ""}${st.maxDurationSeconds ? ` / ${st.maxDurationSeconds} 秒で閉じる` : ""} (手順書 Step 3-A「流しの応答」)`);
  }
  return out;
}

/** 伏せ字の宣言を 1 行に (#1653。宣言そのものは土台 redact.ts の makeRedactor にそのまま渡す) */
function redactionText(r: Record<string, unknown>): string {
  return `\`${JSON.stringify(r)}\``;
}

/** 応答の伏せ字を持つ外部システムの工程 (#1653) を、指示書の行にする */
function redactionLines(steps: unknown): string[] {
  const out: string[] = [];
  try {
    for (const st of walkAllSteps(Array.isArray(steps) ? (steps as never) : undefined)) {
      if (!isRecord(st) || st.kind !== "externalSystem" || !isRecord(st.responseRedaction)) continue;
      out.push(`  - 工程 \`${String(st.id)}\` (外部システム ${String(st.systemRef)}) の応答を、受け取った直後 (成功の判定・結果の変数の前) に伏せる: ${redactionText(st.responseRedaction)} (土台 src/external/redact.ts の makeRedactor に渡す。手順書 Step 3-F)`);
    }
  } catch { /* 壊れた工程は飛ばす */ }
  return out;
}

/** 画面の流しがつなぐアクションの経路 (指示書に添える。処理フローを読み直さずに済むように) */
function streamRoute(flows: readonly DocFlow[], stream: { processFlowId?: string; actionId?: string }): string {
  const flow = flows.find((f) => f.meta.id === stream.processFlowId);
  const action = Array.isArray(flow?.actions) ? flow!.actions.find((a) => isRecord(a) && a.id === stream.actionId) : undefined;
  return action?.httpRoute?.path ? ` (\`${action.httpRoute.method ?? "GET"} ${action.httpRoute.path}\`)` : " (経路なし)";
}
