/**
 * 画面の言葉の検査 (#1785・#1766)。一覧・絞り込み・設定・設計の分析・連携と運用・マーカー・汎用定義の一覧・設計書・ワークスペースの画面と、
 * 編集画面 (処理フロー・画面フロー・テーブル・DB のビュー・ビュー定義・シーケンス・ページレイアウト・帳票・業務フロー・汎用定義・規約・拡張。#1766) で、
 * 見出し・選択肢・列名・ボタン名に、設計データの英語の名前 (`draft` / `provisional` / `committed` など) と、
 * ワークスペースの意味の「プロジェクト」「探索ルート」が戻っていないことを見る。
 *
 * 画面に出る文字だけを見る (ソースを TypeScript の構文木で読む): JSX の文字・見出しや説明の属性 (title・label・placeholder・aria-label など)・
 * 見出しの欄 (header・label・hint など)・日本語を含む文字列。原本の値 (`value="draft"`・`m === "draft"`) は見ない。
 * 欄の「?」(`<KeyName>欄の名前</KeyName>`。ポインタを合わせたときだけ出る) の中は見ない (要る人には「?」で設計データの名前を見せる)。
 *
 * まだ直していない所 (編集画面。あとの弾で直す) は、下の PENDING に名前と理由で書く。PENDING の所は、言葉が残っていてよいが、
 * 残りが 0 になったら、PENDING から外すこと (外し忘れも落ちる)。
 * 言葉の対応表: docs/spec/ui-terms.md
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const ROOT = path.resolve(__dirname, "../../..");

/** 検査する画面 (repo からの道。フォルダは中の .tsx / .ts を全部。試験のファイルは除く) */
const SCOPE = [
  // 一覧の画面と、一覧の共通の部品 (絞り込み・並べ替え・列の設定)
  "frontend/src/components/flow/ScreenListView.tsx",
  "frontend/src/components/table/TableListView.tsx",
  "frontend/src/components/process-flow/ProcessFlowListView.tsx",
  "frontend/src/components/process-flow/MaturityBadge.tsx",
  "frontend/src/components/view/ViewListView.tsx",
  "frontend/src/components/view-definition/ViewDefinitionListView.tsx",
  "frontend/src/components/sequence/SequenceListView.tsx",
  "frontend/src/components/business-flow/BusinessFlowListView.tsx",
  "frontend/src/components/report/ReportListView.tsx",
  "frontend/src/components/page-layout/PageLayoutListView.tsx",
  "frontend/src/components/gadget/GadgetListView.tsx",
  "frontend/src/components/common/ListViewBar.tsx",
  "frontend/src/components/common/FilterBar.tsx",
  "frontend/src/components/common/SortBar.tsx",
  "frontend/src/components/common/ColumnPrefsMenu.tsx",
  "frontend/src/components/common/SelectByConditionMenu.tsx",
  "frontend/src/components/common/SelectionActionBar.tsx",
  "frontend/src/components/common/DataList.tsx",
  "frontend/src/components/common/ListPeek.tsx",
  "frontend/src/components/common/ListContextMenu.tsx",
  "frontend/src/components/common/RowMoreMenu.tsx",
  "frontend/src/components/common/ViewModeToggle.tsx",
  "frontend/src/components/common/BulkEditDialog.tsx",
  "frontend/src/utils/listGroup.ts",
  // 汎用定義の一覧
  "frontend/src/components/generic-definition/GenericDefinitionListView.tsx",
  "frontend/src/components/generic-definition/GenericDefinitionCatalogView.tsx",
  // 設定 (表示の設定・設定の書き出し・AI 設定)
  "frontend/src/components/common/DisplaySettings.tsx",
  "frontend/src/components/common/SettingsBackupDialog.tsx",
  "frontend/src/components/codex/CodexSettingsView.tsx",
  "frontend/src/components/common/NotificationHistory.tsx",
  "frontend/src/components/project/TechStackView.tsx",
  "frontend/src/components/HeaderMenu.tsx",
  "frontend/src/components/CommonHeader.tsx",
  // 設計の分析・連携と運用・マーカー・ダッシュボード・設計書・ワークスペース
  "frontend/src/components/analysis",
  "frontend/src/components/operations",
  "frontend/src/components/markers",
  "frontend/src/components/common/MarkerListPanel.tsx",
  "frontend/src/components/dashboard",
  "frontend/src/components/document",
  "frontend/src/components/workspace",
  "frontend/src/utils/completionChecklist.ts",
  "frontend/src/utils/tours.ts",
  "frontend/src/components/history",
  "shared/src/designDocument.ts",
  // 編集画面 (#1766)。画面の設計 (項目定義・画面デザイナ) は #1768 で直す (下の EDITORS_NOT_YET)
  "frontend/src/components/process-flow",
  "frontend/src/components/flow",
  "frontend/src/components/table",
  "frontend/src/components/view",
  "frontend/src/components/view-definition",
  "frontend/src/components/sequence",
  "frontend/src/components/page-layout",
  "frontend/src/components/report",
  "frontend/src/components/business-flow",
  "frontend/src/components/gadget",
  "frontend/src/components/generic-definition",
  "frontend/src/components/conventions",
  "frontend/src/components/extensions",
  "frontend/src/components/common/KeyName.tsx",
  "frontend/src/components/common/AdvancedFold.tsx",
  // 画面の設計の 1 つの編集 (#1768 の PR 2 で作った所。切り替え・窓・前の版の続きの帯)。欄を作り直すのは PR 3・4 (EDITORS_NOT_YET)
  "frontend/src/components/screen-editor",
  // 画面の設計の右の詳細 (見た目 / データ / 動き / チェック。#1768 の PR 3 で作り直した)。表で見る (項目定義の表) は PR 4
  "frontend/src/components/screen-layout/inspector",
  "frontend/src/components/screen-layout/LayoutInspector.tsx",
  "frontend/src/components/screen-items/EventEffectsEditor.tsx",
];

/**
 * まだ直していない所 (道 → 理由)。言葉が残っていてよい。直したら外す。
 * 編集画面は #1766 で直した。画面の設計は #1768 (下の EDITORS_NOT_YET)。
 */
const PENDING: Record<string, string> = {
};

/** 原本の値をそのまま打つ欄の入力例など、英語の名前が要る所 (道・画面の文・理由)。ここに足すのは、原本の値を打たせる欄だけ */
const ALLOWED: Array<{ file: string; text: string; reason: string }> = [
  { file: "frontend/src/components/analysis/tabs/RulesTab.tsx", text: "例: draft,committed", reason: "独自の検査ルールの「候補」。design-check.json に原本の値を書く欄" },
  { file: "frontend/src/components/analysis/tabs/RulesTab.tsx", text: "例: committed (空 = 値がある場合)", reason: "独自の検査ルールの「等しい値」。原本の値を書く欄" },
  { file: "frontend/src/components/process-flow/internal/step-cards/ComponentCallStepCardBody.tsx", text: "例: generic-definitions/component-definition/OrderValidator", reason: "参照の道 (原本の値) を打つ欄の入力例" },
  { file: "frontend/src/components/generic-definition/GenericDefinitionEditor.tsx", text: "例: generic-definitions/data-contract/OrderForm", reason: "参照の道 (原本の値) を打つ欄の入力例" },
  { file: "frontend/src/components/table/TriggersDefaultsTab.tsx", text: "本体 (SQL / PL/pgSQL)", reason: "言語の名前 (PL/pgSQL)。ページレイアウトの略ではない" },
  { file: "frontend/src/components/history/HistoryShareTab.tsx", text: "Harmony の設計ファイルを読んで、次の依頼に答えてください。 - 設計: … 「 … 」 (id: … ) - ファイル: … (ワークスペースからの相対パス) 依頼:", reason: "AI に渡す頼みの文 (AI には設計データの名前で書く)" },
  { file: "frontend/src/components/process-flow/AiRequestPanel.tsx", text: "このステップに実行条件 (runIf) を追加してください。", reason: "AI に送る頼みの文 (AI には設計データの名前で頼む。ボタンの名前は日本語)" },
];

/**
 * 編集画面のうち、まだ検査の外のもの。画面の設計 (項目定義・画面デザイナ) は #1768 で 1 つの画面にまとめるときに直す。
 * 道・理由・残っている言葉の例。
 */
const EDITORS_NOT_YET: Array<{ path: string; reason: string; except?: string[] }> = [
  { path: "frontend/src/components/screen-items", except: ["frontend/src/components/screen-items/EventEffectsEditor.tsx"], reason: "項目定義。結びの種類 Form / DTO / Route Param / Session、readonly・placeholder・helperText・visibleWhen・handlerFlowId・argumentMapping などの見出し (#1768 で画面の設計を 1 つにまとめるときに直す)" },
  { path: "frontend/src/components/screen-layout", except: ["frontend/src/components/screen-layout/inspector", "frontend/src/components/screen-layout/LayoutInspector.tsx"], reason: "画面デザイナ。プロジェクト独自部品・Binding 設定 (queryParam)・lowerCamelCase の文 (#1768)" },
];

/** 画面に出してはいけない言葉 (設計データの英語の名前と、ワークスペースの意味の言い方) */
const FORBIDDEN: Array<{ re: RegExp; why: string }> = [
  { re: /\b(draft|provisional|committed)\b/, why: "成熟度は 下書き / 暫定 / 確定" },
  { re: /\b(ambientVariables|secrets|handlerFlowId|handlerActionId|argumentMapping|helperText|visibleWhen|enabledWhen|errorMessages)\b/, why: "欄の名前は画面の言葉で (shared/src/screenEditorTerms.ts)" },
  { re: /\b(tableColumn|viewColumn|flowVariable|queryParam|routeParam|fragmentParam|Route Param)\b/, why: "結びの種類は SCREEN_ITEM_BINDING_KIND_LABELS" },
  { re: /\b(region|regions|assignment|assignments)\b/, why: "ページレイアウトは 領域 / 割り当て" },
  { re: /\bviewer\b/, why: "ビュー定義の形は 表示の種類" },
  { re: /\b(component-definition|exception-type|data-contract|domain-type|state-machine|seed-data|job-definition|db-function)\b/, why: "汎用定義の種類は GENERIC_DEFINITION_KIND_LABELS" },
  { re: /\bProcessFlow\b/, why: "処理フロー" },
  { re: /\bGeneric Definition\b/, why: "汎用定義" },
  { re: /\bkind\b/, why: "種類" },
  { re: /\bPL\b/, why: "ページレイアウト" },
  { re: /\b[Pp]rojects?\b/, why: "ワークスペース" },
  { re: /\b(root|roots|recent)\b/, why: "ワークスペースを探す場所 / 最近使ったワークスペース" },
  { re: /探索ルート|ルート追加/, why: "ワークスペースを探す場所" },
  { re: /プロジェクト(?!の決まり)/, why: "ワークスペース (メニューの「プロジェクトの決まり」はそのまま)" },
  // 編集画面 (#1766)
  { re: /[（(]\s*(?:[a-z]+[A-Z][A-Za-z]*(?:\.[A-Za-z]+)*\s*[)）、,:]|[a-z][A-Za-z]*\s*:\s)/, why: "欄の名前の後ろに設計データの名前を括弧で添えない (要る人には <KeyName> の「?」で見せる)" },
  { re: /^[a-z]+[A-Z][A-Za-z]*(?:\.[A-Za-z]+)*$/, why: "設計データの名前をそのまま見出し・選択肢にしない (日本語の名前 + <KeyName>)" },
  { re: /^(Blocks|Flow|Inspector|BLOCKS|FLOW|INSPECTOR)$/, why: "区画の見出しは ブロック / 工程 / 詳細" },
  { re: /(?<![@.\w])(steps|inputs|outputs)\b/, why: "工程 / 入力 / 出力" },
  { re: /レビュー中|仮確定/, why: "成熟度は 下書き / 暫定 / 確定" },
  { re: /^[a-z][A-Za-z]*\s*[（(][^)）]*[぀-ヿ㐀-鿿]/, why: "選択肢の頭に設計データの名前を出さない (「assign (代入)」→「代入」)" },
];

/** 欄の「?」の説明の書き出し (components/common/KeyName.tsx と同じ)。これで始まる title は見ない */
const KEY_NAME_HINT = "設計データの名前: ";

/** 見出し・説明として画面に出る属性と欄の名前 */
const VISIBLE_NAMES = new Set(["title", "label", "placeholder", "aria-label", "header", "heading", "hint", "empty", "emptyText", "description", "tooltip", "caption", "text", "confirmLabel", "cancelLabel"]);
/** 画面に出ない属性 (日本語を含んでいても見ない) */
const HIDDEN_ATTRS = new Set(["className", "data-testid", "key", "value", "id", "name", "style", "href", "to", "role", "type"]);
const CJK = /[぀-ヿ㐀-鿿]/;

function listFiles(rel: string): string[] {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) return [];
  if (fs.statSync(abs).isFile()) return [rel];
  const out: string[] = [];
  for (const name of fs.readdirSync(abs).sort()) {
    const childRel = `${rel}/${name}`;
    if (fs.statSync(path.join(ROOT, childRel)).isDirectory()) out.push(...listFiles(childRel));
    else if (/\.(tsx?|ts)$/.test(name) && !/\.test\./.test(name)) out.push(childRel);
  }
  return out;
}

/** ソースから、画面に出る文字を取り出す (行番号つき) */
function visibleTexts(source: string, fileName = "x.tsx"): Array<{ line: number; text: string }> {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: Array<{ line: number; text: string }> = [];
  const done = new Set<ts.Node>();
  const push = (node: ts.Node, text: string, literal?: ts.Node) => {
    if (literal) done.add(literal);
    const t = text.replace(/\s+/g, " ").trim();
    if (t) out.push({ line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, text: t });
  };
  const literalText = (e: ts.Node): string | null => {
    if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
    if (ts.isTemplateExpression(e)) return [e.head.text, ...e.templateSpans.map((s) => s.literal.text)].join(" … ");
    return null;
  };
  const insideHiddenAttr = (node: ts.Node): boolean => {
    for (let p: ts.Node | undefined = node.parent; p; p = p.parent) {
      if (ts.isJsxAttribute(p)) return HIDDEN_ATTRS.has(p.name.getText(sf));
      if (ts.isImportDeclaration(p) || ts.isExportDeclaration(p)) return true;
      if (ts.isCallExpression(p) && /^(console\.|require$)/.test(p.expression.getText(sf))) return true;
    }
    return false;
  };
  const visit = (node: ts.Node) => {
    // 欄の「?」(<KeyName>) の中は、設計データの名前を見せる所なので見ない。<code>・<kbd> の中は、打つ文字 (式・予約語・キー) を見せる所なので見ない
    if (ts.isJsxElement(node) && ["KeyName", "code", "kbd"].includes(node.openingElement.tagName.getText(sf))) return;
    if (ts.isJsxText(node)) push(node, node.text);
    else if (ts.isJsxAttribute(node) && node.initializer && VISIBLE_NAMES.has(node.name.getText(sf))) {
      const init = node.initializer;
      const lit = ts.isJsxExpression(init) ? init.expression : init;
      const s = lit ? literalText(lit) : null;
      if (s !== null) push(node, s, lit);
    } else if (ts.isPropertyAssignment(node) && VISIBLE_NAMES.has(node.name.getText(sf).replace(/["']/g, ""))) {
      const s = literalText(node.initializer);
      if (s !== null) push(node, s, node.initializer);
    } else if (ts.isJsxExpression(node) && node.expression && !ts.isJsxAttribute(node.parent)) {
      const s = literalText(node.expression);
      if (s !== null) push(node, s, node.expression);
    } else if (!done.has(node)) {
      // 日本語を含む文字列は、どこにあっても画面に出る文とみなす (見出しの表・通知の文など)
      const s = literalText(node);
      if (s !== null && CJK.test(s) && !insideHiddenAttr(node)) push(node, s);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/** 道の中の画面に出る文から、出してはいけない言葉の当たりを返す */
function hitsOf(rel: string): string[] {
  const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
  const seen = new Set<string>();
  const hits: string[] = [];
  for (const { line, text } of visibleTexts(src, rel)) {
    if (ALLOWED.some((a) => a.file === rel && a.text === text)) continue;
    // 「?」の説明 (ポインタを合わせたときだけ出る。KeyName と同じ書き方) は、設計データの名前を見せる所
    if (text.startsWith(KEY_NAME_HINT)) continue;
    for (const f of FORBIDDEN) {
      const m = text.match(f.re);
      if (!m) continue;
      const key = `${line}:${m[0]}`;
      if (seen.has(key)) continue;
      seen.add(key);
      hits.push(`${rel}:${line}「${m[0]}」(${f.why}): ${text.slice(0, 80)}`);
    }
  }
  return hits;
}

// 編集画面まで広げて (#1766) 読むファイルが 200 を超えたので、混んだ機械でも時間切れにならないよう上限を延ばす
describe("画面の言葉 (#1785・#1766)", { timeout: 60_000 }, () => {
  const files = [...new Set(SCOPE.flatMap(listFiles))];

  it("検査する画面のファイルがある (道の書き間違いが無い)", () => {
    for (const rel of SCOPE) expect(fs.existsSync(path.join(ROOT, rel)), rel).toBe(true);
    for (const rel of Object.keys(PENDING)) expect(files, `PENDING の ${rel} は SCOPE の中に置く`).toContain(rel);
    for (const a of ALLOWED) expect(visibleTexts(fs.readFileSync(path.join(ROOT, a.file), "utf8"), a.file).map((t) => t.text), `ALLOWED の「${a.text}」が ${a.file} に無い (要らなくなったら外す)`).toContain(a.text);
    expect(files.length).toBeGreaterThan(150);
  });

  it("見出し・選択肢・列名・ボタン名に、設計データの英語の名前と、ワークスペースの意味の「プロジェクト」が出ない", () => {
    const hits = files.filter((f) => !(f in PENDING)).flatMap(hitsOf);
    expect(hits).toEqual([]);
  });

  it("PENDING の所は、まだ言葉が残っている (直したら PENDING から外す)", () => {
    const cleared = Object.keys(PENDING).filter((f) => hitsOf(f).length === 0);
    expect(cleared, "直った所は PENDING から外してください").toEqual([]);
  });

  it("まだ検査の外の編集画面の一覧は、今ある道を指す (直したら SCOPE へ移し、ここから消す)", () => {
    for (const e of EDITORS_NOT_YET) {
      expect(fs.existsSync(path.join(ROOT, e.path)), e.path).toBe(true);
      // 直した所 (except) だけは SCOPE に入れてよい (残りはまだ検査の外)
      const done = (f: string) => (e.except ?? []).some((x) => f === x || f.startsWith(`${x}/`));
      expect(files.filter((f) => (f === e.path || f.startsWith(`${e.path}/`)) && !done(f)), `${e.path} は SCOPE と重ねない`).toEqual([]);
    }
  });

  it("取り出し: 原本の値は見ず、画面の文だけを見る", () => {
    const src = `const a = m === "draft"; const L = { draft: "下書き (draft)" };
      export function X() { return <div title="project を開く" className="draft"><option value="committed">committed</option>{"provisional"}</div>; }`;
    const texts = visibleTexts(src).map((t) => t.text);
    expect(texts).toEqual(["下書き (draft)", "project を開く", "committed", "provisional"]);
  });

  it("取り出し: 欄の「?」(<KeyName>) の中は見ない。括弧で添えた設計データの名前・そのままの名前は当たる (#1766)", () => {
    const src = `export function X() { return <><label>条件実行<KeyName>runIf</KeyName></label><label>条件実行 (runIf)</label><span>httpStatus</span><i>例: @inputs.id</i><code>committed</code><option>assign (代入)</option></>; }`;
    const texts = visibleTexts(src).map((t) => t.text);
    expect(texts).toEqual(["条件実行", "条件実行 (runIf)", "httpStatus", "例: @inputs.id", "assign (代入)"]);
    const hit = (t: string) => FORBIDDEN.some((f) => f.re.test(t));
    expect(texts.map(hit)).toEqual([false, true, true, false, true]);
  });
});
