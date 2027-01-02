/**
 * 検査の種類 (#1805) の試験。
 * - 種類ごとに 名前・入った版・直し方 があり、入った版は日付の形。点検の版は、いちばん新しい入った版
 * - 実際の指摘の文 (機械向けの文) が、決めた種類に当たる (型の書き違いで、別の種類やその他に落ちない)
 * - 種類ごとのまとめ: 増えた検査を先に、多い順。since の指定でだけ分け方が変わり、何も覚えない
 * - 同じ印の指摘は 1 件にまとめても、前の抑制はそのまま効く
 * - 直し方の案内は、その種類で使う道具を出す (テーブルに update_step を案内しない・仮の ID に rename_entity を案内する)
 */
import { describe, expect, it, vi } from "vitest";
import { attachIssueKind, CHECKS_VERSION, dedupeIssues, issueKindById, issueKindOf, ISSUE_KINDS, summarizeIssueKinds, UNCLASSIFIED_KIND } from "./issueKinds.js";
import { issueHint } from "./issueHints.js";
import { issueKey } from "./suppress.js";
import { applySuppressions } from "./suppress.js";
import type { DocIssue } from "../designDocument.js";

const issue = (detail: string, section = "処理フロー 注文", severity: DocIssue["severity"] = "warning"): DocIssue => ({ severity, section, message: detail, detail });

describe("種類の一覧", () => {
  it("どの種類も、id・名前・入った版 (日付)・直し方を持ち、id は重ならない", () => {
    const ids = new Set<string>();
    for (const k of ISSUE_KINDS) {
      expect(k.id).toMatch(/^[a-z][a-z0-9-]*$/);
      expect(ids.has(k.id), k.id).toBe(false);
      ids.add(k.id);
      expect(k.name.trim(), k.id).not.toBe("");
      expect(k.howTo.trim(), k.id).not.toBe("");
      expect(k.since, k.id).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(Number.isNaN(Date.parse(k.since)), k.id).toBe(false);
      expect(k.since <= CHECKS_VERSION, k.id).toBe(true);
    }
    expect(ids.has(UNCLASSIFIED_KIND.id)).toBe(false);
    expect(CHECKS_VERSION).toBe(ISSUE_KINDS.map((k) => k.since).sort().at(-1));
  });

  it("直し方に、使わない道具 (テーブルに update_step など) を書かない", () => {
    for (const k of ISSUE_KINDS) {
      if (/^table-/.test(k.id)) expect(k.howTo, k.id).not.toMatch(/update_step/);
      if (/^screen-/.test(k.id)) expect(k.howTo, k.id).not.toMatch(/update_table/);
    }
  });
});

// 種類ごとの実際の文の見本 (同梱の見本・試験の点検・手元の点検から写した)。種類を足したら、ここにも 1 件足す (下の試験が見張る)
const KIND_SAMPLES: Record<string, [section: string, detail: string]> = {
  "screen-flow-duplicate-edge": ["画面フロー", "画面の遷移の ID「cart--dashboard」が 2 本にあります (カート → ダッシュボード、カート → ダッシュボード)。git の取り込みで同じ遷移が 2 本になったときに起きます"],
  "layout-component-def": ["独自部品 見出し", "独自部品 ID「Head」は小文字英数字とハイフン (kebab-case) にしてください"],
  "layout-content": ["画面 顧客", "見出し「h1」が空です"],
  "permission-def": ["権限", "継承元の役割「admin」が定義されていません"],
  "external-contract": ["外部システム 決済", "operationId「createPayment」が相手の定義にありません"],
  "check-settings": ["読み込み", "design-check.json: 抑制 1 件目: key・理由・日時・重大度が要ります"],
  "business-flow-ref": ["業務フロー 業務", "工程「x」のレーン「zz」が存在しません"],
  "business-flow-structure": ["業務フロー 注文から出荷まで", "開始の工程がありません"],
  "convention-ref": ["処理フロー 注文", "規約の上限値「@conv.limit.nope」が、規約に定義されていません"],
  "convention-regex": ["命名規約", "@conv.regex.namingTable の正規表現が使えません: 繰り返しのグループは、区切りになる 1 文字 (グループ内の他の要素と重ならない、繰り返しのついていない文字) を持つ形だけ使えます (例: (_[a-z0-9]+)*。入力しだいで、極端に遅くなる式を避けるため)"],
  "crud-gap": ["CRUD 商品マスタ", "登録 (C) する処理フローがありません"],
  "custom-rule": ["テーブル 顧客", "ルール「x」: テーブル「顧客」の a.b.c が必要です"],
  "db-function": ["DB の関数 get_stock", "本体 (body) が空です"],
  "design-tokens": ["見た目の決めごと AppStyle", "明るい配色で、「文字」(text #777777) と「画面の地」(background #ffffff) の明るさの比が 4.47 です。文字を読めるように 4.5 以上にしてください"],
  "screen-semantics": ["画面 取引一覧", "見出し「取引一覧」の「空のときの文 (emptyText)」は、見出しでは使われません (使えるのは 一覧表・項目・独自部品)"],
  "doc-shape": ["帳票 納品書", "形の違う項目があります (params: 一覧であるはずが、文字 / sections[0].fields: 一覧であるはずが、文字)。読むときは、その部分を読み飛ばしています (図・一覧・検査に出ません)。get_report で原本を読み、直して保存してください"],
  "duplicate-name": ["画面 顧客", "画面の名前「顧客」が 2 件にあります (a、b)。一覧・設計書で見分けられないので、名前を変えてください"],
  "duplicate-physical-name": ["テーブル 顧客", "テーブルの物理名「customers」が 2 件にあります (a、b)。CREATE TABLE が失敗します"],
  "ai-claude-unsent-params": ["処理フロー 注文", "アクション a の工程 s: Claude に送られない推論パラメータ (parameters.temperature) があります。いまの Claude は temperature / topP / topK を受けないので、作るコードは送りません"],
  "expr-sql-js": ["処理フロー 注文", "アクション a の工程 s: SQL の中に JavaScript の式 (@items.map(i => i.id)) があります。SQL には埋め込めません"],
  "expr-syntax": ["処理フロー 店舗在庫照会", "アクション act-001 の工程 step-02: 式に、式の言語で書けない書き方「===」があります (runIf)。=== / !== は書けません。== / != を使ってください (型強制なしの比べ方です)。仕様: docs/spec/process-flow-expression-language.md §5"],
  "expr-unknown-function": ["処理フロー タグ管理", "アクション act-create の工程 step-02: 式に、式の言語にない関数「LOWER(」があります (expression)。SQL の関数は、DB アクセスの SQL の中だけで使えます。SQL の側で計算してください"],
  "file-shape": ["画面 screens/cart-confirm.json", "ファイルの中身がオブジェクトではありません"],
  "file-unreadable": ["読み込み", "process-flows/x.json を読めない (または見つからない) ため、検査に含まれていません"],
  "flow-branch-empty": ["処理フロー 注文", "アクション a の工程 s: 道「A」の条件が空です (常に成り立たない扱いになります)"],
  "flow-call-args": ["処理フロー 注文", "アクション a の工程 c: 呼び先の処理フロー「共通」の入力に、引数「extra」がありません (argumentMapping)"],
  "flow-duplicate-step-id": ["処理フロー タグ管理", "アクションをまたいで、同じ工程の id が使われています (「step-01」「step-01-ng-01」「step-02」「step-03」「step-04」 ほか 3 件)。工程を id で指す操作 (update_step など) は、actionId を付けないと断ります。designer__renumber_step_ids で振り直してください"],
  "flow-function-catalog": ["処理フロー 注文", "関数の目録の「calc」の signature (a: number) が、処理フロー「x」(a: string) と違います"],
  "flow-maturity": ["テーブル 注文", "確定 (committed) ですが、承認されていません。承認を受けてください"],
  "flow-missing-screen": ["処理フロー 注文", "アクション a の工程 s: 遷移先の画面「x」がありません (targetScreenId)"],
  "flow-missing-table": ["処理フロー 注文", "アクション act-001 の工程 step-02: テーブル「no-such-table」がありません (tableId)"],
  "flow-redaction": ["処理フロー 注文", "アクション a の工程 s: 応答を待たない (fireAndForget) ので、応答の伏せ字 (responseRedaction) は当たりません"],
  "flow-response": ["処理フロー 注文", "アクション a の工程 s: レスポンス「r」が、このアクションの responses にありません (responseId)"],
  "flow-shape": ["処理フロー 処理1", "アクション a1 の工程 u: 変数「rows」は 1 件 (shape: one) と宣言されていますが、一覧として読んでいます (@rows[0])。一覧なら shape を list に、1 件なら添字・一覧の関数なしで読んでください"],
  "flow-sla": ["非機能要件 OrderConfirmResponseTime", "対象の処理フロー「注文確定」に、SLA の宣言がありません (要件を、処理フローの SLA に写すことを検討してください)"],
  "flow-stream": ["処理フロー 処理1", "アクション a1 の応答 r-s の定期的に読む源 1: 列「nope」が、表「表1」にありません"],
  "flow-transaction": ["処理フロー 注文", "アクション a の工程 s: 取引の中でだけ呼べる処理フロー「在庫」(transaction: \"mandatory\") を、取引の外から呼んでいます"],
  "flow-type": ["処理フロー 迷子", "処理の種別は screen か batch (迷子)"],
  "flow-unused-input": ["処理フロー 投稿検索", "アクション act-001 の入力「tagSlug」は、どの工程からも読まれていません。要らなければ消し、使うなら工程で @inputs.tagSlug として読んでください"],
  "flow-validation-rules": ["処理フロー 処理1", "アクション a1 の工程 v-1: 欄「a」の regex の rules に pattern か patternRef がありません。確かめを生成できません"],
  "job-definition": ["ジョブ J", "間隔「P」が、ISO 8601 の期間 (例: PT15M) になっていません"],
  "kanban": ["ビュー定義 board", "カンバン: 列の id「zzLaneK」が重なっています"],
  "diagram-storage": ["画面の遷移・図の配置の保存", "[both-forms] 画面の遷移が、前の形 (harmony.json) と新しい形 (screen-transitions/<id>.json) の両方にあります (前の形にだけあるもの 1 件・値の違うもの 0 件)。読むときは両方を合わせ、同じ id は新しい形を使います。片付くまで画面の遷移の保存はできません。"],
  "conventions-storage": ["規約の保存", "[both-forms] 規約が、前の形 (conventions/catalog.json の区分) と新しい形 (conventions/<区分>/<キー>.json) の両方にあります (前の形にだけある規約 1 件・値の違う規約 0 件)。読むときは両方を合わせ、同じ規約は新しい形を使います。片付くまで規約の保存はできません。designer__migrate_storage (only: [\"conventions\"]、to は残したい形、apply: true) をもう一度流してください"],
  "order-overlap": ["規約の保存", "[order-overlap] 規約の区分「msg」で、並び (order の数 140) が 「branchA」と「branchB」で重なっています (枝を合わせたときなどに起きます)。"],
  "entity-list-storage": ["設計の一覧の保存", "[file-unreadable] 設計のファイル tables/cart.json が読めません (JSON として読めません)。一覧には id で出し、ほかの設計は読み続けます"],
  "layout-component-storage": ["独自部品の保存", "[both-forms] 独自部品が、前の形 (layout-components.json) と新しい形 (layout-components/) の両方にあります (前の形にだけある部品 1 件・中身の違う部品 0 件)。読むときは両方を合わせ、同じ id は新しい形を使います。片付くまで独自部品の保存・削除はできません。移す命令 (designer__migrate_layout_components を apply: true で。to は残したい形) をもう一度流してください"],
  "layout-duplicate-id": ["帳票 納品書", "部 ID「zzSec1」が重複しています"],
  "layout-nesting": ["画面 顧客", "ボタンは表の中に置けません"],
  "layout-ref": ["画面 検索画面", "独自部品「keyword-search」の定義が見つかりません (部品「box」)"],
  "message-args": ["処理フロー 処理1", "「@conv.msg.bare(…)」に、メッセージの引数「field」が渡されていません"],
  "naming-rule": ["テーブル 顧客", "物理名「Customers」が命名規約に合っていません (@conv.regex.namingTable: 英小文字の snake_case)"],
  "permission-missing": ["処理フロー 配送指示", "更新を伴う操作「配送指示実行」(画面「配送指示」)に、必要な権限が決まっていません (誰でも実行できます)"],
  "permission-undefined": ["画面 注文一覧", "必要な権限「order:view」が規約に定義されていません"],
  "ref-missing": ["処理フロー 注文", "/actions/0/steps/2/x: 画面「x」がありません (screenId)"],
  "registry-mismatch": ["読み込み", "処理フロー「b2b-order-entry」は harmony.json の一覧に載っていません (設計書・検査には含めました。アプリで保存すると一覧に載ります)"],
  "report-ref": ["帳票 納品書", "出力契機の画面「order-complete」が存在しません"],
  "report-structure": ["帳票 納品書", "明細部がありません"],
  "requirement-def": ["非機能要件 R", "測るもの (measure.metric) が空です"],
  "scaffold": ["開発コンテナの雛形", "開発コンテナの雛形の記録がありません (雛形 spring-boot-thymeleaf、いまの版 28d1ace0fa69)。designer__get_scaffold_update で、いまの雛形と比べて取り込めます"],
  "schema-enum": ["画面 ダッシュボード", "スキーマ: 「/items/0/direction」の値が、決められた選択肢にありません (in / out / both)"],
  "schema-format": ["処理フロー 法人向け受注登録 (与信・在庫・承認の複合チェック)", "スキーマ: 「/meta/uuid」の形式が違います (^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$)"],
  "schema-generic-kind": ["汎用定義 ui-fragment/messageArea", "スキーマ: 汎用定義の種類「ui-fragment」(フォルダの名前) のスキーマがありません。種類の綴りを確かめてください"],
  "schema-one-of": ["処理フロー 法人向け受注登録 (与信・在庫・承認の複合チェック)", "スキーマ: 「/actions/0/inputs/3/type」が、どの形式にも当てはまりません"],
  "schema-other": ["処理フロー 注文", "スキーマ: 「/meta」: must match \"then\" schema"],
  "schema-required": ["ページレイアウト main-layout.design", "スキーマ: 全体に、必須の項目「id」がありません"],
  "schema-type": ["処理フロー 法人向け受注登録 (与信・在庫・承認の複合チェック)", "スキーマ: 「/actions/0/inputs/3/type」の型が違います (object である必要があります)"],
  "schema-unknown-field": ["ページレイアウト main-layout.design", "スキーマ: 全体に、定義にない項目「pages」があります"],
  "screen-behavior": ["画面 プロフィール/設定", "項目「表示名」「目標 CEFR レベル」「興味分野」はテーブル「ユーザー」の列に結ばれていますが、この画面から呼ぶ処理は、テーブル「ユーザー」に書いていません (binding)"],
  "screen-binding-table": ["画面 顧客", "項目「i」の結びつき先のテーブル「x」がありません (binding.ref.tableId)"],
  "screen-event-flow": ["画面 顧客", "項目「i」のイベントが呼ぶ処理フロー「f」がありません (handlerFlowId)"],
  "screen-filter-input": ["画面 ログ", "絞り込みの入力「cardNo」(問い合わせの名前「cardNo」) を受け取る入力が、画面を開いたときに読むアクション (log-get/act-001) にありません"],
  "screen-item-duplicate-id": ["画面 顧客", "画面項目の ID「name」が 2 回使われています"],
  "screen-load-input": ["画面 投稿詳細", "画面を開いたときに読むアクション post-detail-get/act-001 の必須の入力「postId」を、この画面が渡せません (画面の経路の :postId・問い合わせの名前「postId」の絞り込みの入力 (binding.kind = queryParam)・経路に結んだ画面項目「postId」(binding.kind = routeParam) のどれかを置いてください)"],
  "screen-nav": ["画面 顧客", "部品「b1」の行き先の画面「x」がありません"],
  "screen-nav-params": ["画面 顧客の編集", "部品「zzNodeLink」の行き先「顧客の一覧」(/customers/[storeId]) の「storeId」に渡す値がありません。引数 (params) に書くか、この画面の経路に同じ名前を持たせてください"],
  "screen-no-layout": ["画面 ダッシュボード", "画面レイアウト (業務部品) が未作成です"],
  "screen-stream": ["画面 画面1", "画面の流しがつなぐ処理フロー「nope」がありません"],
  "screen-unplaced-items": ["画面 商品検索", "画面に配置されていない項目が 1 件あります"],
  "seed-data": ["初期データ S", "2 行目に、必須のカラム「pk2」の値がありません"],
  "setting-ref": ["処理フロー 注文", "アクション a の工程 s: 式の「@setting.fooBar」は、設定の目録 (seed-data のキー) から作れません"],
  "sql-duplicate": ["SQL の重複", "同じ SQL が複数か所にあります (複数の処理フローにまたがります): insert into photos (post_id, url, thumbnail_url, alt, captio… — 共通処理・ビュー定義にまとめられないか検討してください (場所は、設計の分析の「整理」>「SQL」)"],
  "state-guard": ["状態遷移 OrderStatus", "遷移「キャンセルする」(confirmed → cancelled) の条件「出荷前」を確かめる所がありません (処理フローが無く、式 (guardExpression) もありません)。行の値・設定・呼び出し元・入力で決まる条件なら式で書くと、生成のコードが判定します"],
  "state-guard-expr": ["状態遷移 S", "遷移「終える」(B → C) の条件の式: @row.nothing のカラムが、テーブル「表1」にありません"],
  "state-machine": ["状態遷移 S", "状態「B」が重複しています"],
  "state-machine-flow": ["状態遷移 S", "状態を入れるカラム「c-gone」が、テーブル「表1」にありません"],
  "table-decimal": ["テーブル 注文", "カラム「rate3」の DECIMAL に小数の桁数 (scale) がありません。DDL では DECIMAL(7, 2) になり、小数 3 桁以上の値 (率など) は丸まります。scale を書いてください (整数なら 0)"],
  "table-fk-table": ["テーブル 注文", "外部キーの参照先のテーブル「x」がありません (referencedTableId)"],
  "table-exclusion": ["テーブル 契約", "排他制約「contracts_no_overlap」は、この DB (mysql) では表せません。DDL には出さないので、アプリの処理で守るか、PostgreSQL にしてください"],
  "table-fk-type": ["テーブル 注文", "外部キー (→ 顧客) の列の数が、参照先と合っていません (2 列 → 1 列)"],
  "table-index": ["テーブル 注文", "索引「idx_pk」は、主キーと同じ列の並びです (id)。主キーには索引が付くので、要りません"],
  "temporary-id": ["テーブル table-001", "仮の ID「table-001」が残っています。ファイル名・URL・参照に使われます。編集画面の「ID 変更」で、意味のある英語の ID (例: equipment-loan) に変えてください"],
  "test-scenario-ref": ["処理フロー 処理1", "試験シナリオ sc-1「在庫不足」 の then[0] (errorMessage): msgKey「okk」が、規約のメッセージにありません"],
  "unused-design": ["独自部品 商品検索パネル", "どの画面でも使われていません"],
};

describe("指摘の文 → 種類", () => {
  it("どの種類にも見本が 1 件あり、見本はその種類に当たる (型の書き違いで、別の種類やそのほかに落ちない)", () => {
    for (const k of ISSUE_KINDS) {
      const s = KIND_SAMPLES[k.id];
      expect(s, `種類 ${k.id} の見本を KIND_SAMPLES に足してください`).toBeDefined();
      expect(issueKindOf(issue(s[1], s[0])).id, `${k.id}: ${s[1]}`).toBe(k.id);
    }
    for (const id of Object.keys(KIND_SAMPLES)) expect(issueKindById(id), id).toBeDefined();
  });

  // [機械向けの文, 対象, 種類]。実際の点検が出す文 (同梱の見本・試験の点検から写した)
  const cases: Array<[string, string, string]> = [
    ["スキーマ: 「/items/0/direction」の値が、決められた選択肢にありません (in / out / both)", "画面 顧客", "schema-enum"],
    ["スキーマ: 「/meta」に、定義にない項目「foo」があります", "処理フロー 注文", "schema-unknown-field"],
    ["スキーマ: 全体に、必須の項目「meta」がありません", "処理フロー 注文", "schema-required"],
    ["スキーマ: 「/items/1/type」が、どの形式にも当てはまりません", "画面 顧客", "schema-one-of"],
    ["スキーマ: 「/columns/0」の型が違います (object である必要があります)", "テーブル 顧客", "schema-type"],
    ["スキーマ: 汎用定義の種類「requirment」(フォルダの名前) のスキーマがありません。種類の綴りを確かめてください", "汎用定義 requirment/x", "schema-generic-kind"],
    ["アクション act-1 の工程 step-2: 式に、式の言語で書けない書き方「===」があります (runIf)。=== / !== は書けません", "処理フロー 注文", "expr-syntax"],
    ["アクション act-1 の工程 step-2: 式に、式の言語にない関数「COALESCE(」があります (expression)", "処理フロー 注文", "expr-unknown-function"],
    ["仮の ID「table-001」が残っています。ファイル名・URL・参照に使われます", "テーブル table-001", "temporary-id"],
    ["画面レイアウト (業務部品) が未作成です", "画面 顧客", "screen-no-layout"],
    ["画面に配置されていない項目が 3 件あります", "画面 顧客", "screen-unplaced-items"],
    ["登録 (C) する処理フローがありません", "CRUD 顧客", "crud-gap"],
    ["どの処理フローからも使われていません", "CRUD 顧客", "unused-design"],
    ["更新を伴う操作「注文確定」(画面「注文」)に、必要な権限が決まっていません (誰でも実行できます)", "権限", "permission-missing"],
    ["アクションをまたいで、同じ工程の id が使われています (「s1」「s2」 ほか 3 件)。工程を id で指す操作 (update_step など) は、actionId を付けないと断ります。designer__renumber_step_ids で振り直してください", "処理フロー 注文", "flow-duplicate-step-id"],
    ["索引「idx_a」(user_id) は、一意制約 (user_id, name) の先頭の並びと同じです。一意制約の索引で代用できます", "テーブル 利用者", "table-index"],
    ["処理フロー「x」は harmony.json の一覧に載っていません (設計書・検査には含めました。アプリで保存すると一覧に載ります)", "読み込み", "registry-mismatch"],
    ["process-flows/x.json を読めない (または見つからない) ため、検査に含まれていません", "読み込み", "file-unreadable"],
  ];
  it.each(cases)("%s → %s", (detail, section, kind) => {
    expect(issueKindOf(issue(detail, section)).id).toBe(kind);
  });

  it("どれにも当たらない指摘は「そのほか」になり、試験の中では止まる", () => {
    const x = issue("どの検査にも無い文");
    expect(issueKindOf(x)).toBe(UNCLASSIFIED_KIND);
    vi.stubEnv("HARMONY_STRICT_ISSUE_KINDS", "1");
    try {
      expect(() => attachIssueKind({ ...x })).toThrow(/issueKinds\.ts の ISSUE_KINDS に/);
      // 外から渡された指摘 (strict = false) は止めない
      expect(attachIssueKind({ ...x }, false).kind).toBe("other");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("種類ごとのまとめ", () => {
  const withKind = (x: DocIssue) => attachIssueKind({ ...x });
  const list = [
    ...Array.from({ length: 3 }, (_, i) => withKind(issue(`仮の ID「flow-00${i}」が残っています。ファイル名`, `処理フロー f${i}`))),
    withKind(issue("画面レイアウト (業務部品) が未作成です", "画面 a")),
    withKind(issue("画面レイアウト (業務部品) が未作成です", "画面 b", "error")),
    ...Array.from({ length: 12 }, (_, i) => withKind(issue(`アクション act-1 の工程 s${i}: 式に、式の言語で書けない書き方「===」があります (runIf)`, `処理フロー f${i}`))),
  ];

  it("多い順に並べ、種類の名前・件数・いちばん重い重大度・入った版・代表の 1 件・直し方を出す", () => {
    const since = "2000-01-01"; // 全部を「増えた検査」にして、件数の順だけを見る
    const r = summarizeIssueKinds(list, { since });
    expect(r.kinds.map((k) => [k.kind, k.count])).toEqual([["expr-syntax", 12], ["temporary-id", 3], ["screen-no-layout", 2]]);
    const layout = r.kinds.find((k) => k.kind === "screen-no-layout")!;
    expect(layout.severity).toBe("error");
    expect(layout.example.section).toBe("画面 b");
    expect(layout.bySeverity).toEqual({ warning: 1, error: 1 });
    expect(layout.since).toBe(issueKindById("screen-no-layout")!.since);
    expect(layout.howTo).toMatch(/set_screen_layout/);
    // 同じ種類が多いときは、まとめて直す・まとめて抑制する案内
    expect(r.kinds[0].bulk).toMatch(/edit_steps|まとめて/);
    expect(layout.bulk).toBeUndefined();
  });

  it("since の日より後に入った種類を、増えた検査として先に分ける。指定が無ければ、いちばん新しい点検の版の種類", () => {
    const exprSince = issueKindById("expr-syntax")!.since;
    const r = summarizeIssueKinds(list, { since: exprSince });
    // expr-syntax はその日に入ったので「後」ではない
    expect(r.kinds.find((k) => k.kind === "expr-syntax")!.isNew).toBe(false);
    const before = new Date(`${exprSince}T00:00:00Z`); before.setUTCDate(before.getUTCDate() - 1);
    const r2 = summarizeIssueKinds(list, { since: before.toISOString().slice(0, 10) });
    expect(r2.kinds.find((k) => k.kind === "expr-syntax")!.isNew).toBe(true);
    expect(r2.kinds[0].isNew).toBe(true);
    expect(r2.newChecks.issues).toBe(r2.kinds.filter((k) => k.isNew).reduce((n, k) => n + k.count, 0));
    const r3 = summarizeIssueKinds(list);
    for (const k of r3.kinds) expect(k.isNew).toBe(k.since === CHECKS_VERSION);
  });

  it("何も覚えない: 同じ指摘・同じ指定なら、何度呼んでも同じ返り", () => {
    expect(JSON.stringify(summarizeIssueKinds(list, { since: "2026-12-01" }))).toBe(JSON.stringify(summarizeIssueKinds(list, { since: "2026-12-01" })));
    expect(JSON.stringify(summarizeIssueKinds(list))).toBe(JSON.stringify(summarizeIssueKinds([...list])));
  });
});

describe("同じ指摘のまとめと抑制", () => {
  it("同じ印の指摘は 1 件にまとめ、重なった数を repeat に書く。前の抑制はそのまま効く", () => {
    const a = issue("画面レイアウト (業務部品) が未作成です", "画面 a");
    const dup = [a, { ...a }, { ...a }, issue("画面レイアウト (業務部品) が未作成です", "画面 b")].map((x) => ({ ...x, key: issueKey(x) }));
    const out = dedupeIssues(dup);
    expect(out).toHaveLength(2);
    expect(out[0].repeat).toBe(3);
    expect(out[1].repeat).toBeUndefined();
    const { active, status } = applySuppressions(out, [{ key: issueKey(a), reason: "前からの抑制", at: "2026-01-01T00:00:00Z", severity: a.severity, section: a.section, message: a.message }], "2026-12-25");
    expect(active.map((x) => x.section)).toEqual(["画面 b"]);
    expect(status.suppressed).toHaveLength(1);
  });
});

describe("直し方の案内 (#1805 の C4)", () => {
  it("テーブルのスキーマの必須の項目には update_table を案内し、update_step を案内しない", () => {
    const h = issueHint(issue("スキーマ: 「/columns/0」に、必須の項目「dataType」がありません", "テーブル 顧客"))!;
    expect(h).toMatch(/update_table/);
    expect(h).not.toMatch(/update_step/);
  });
  it("処理フローには update_step、画面には patch_design を案内する", () => {
    expect(issueHint(issue("スキーマ: 「/actions/0/steps/0」に、必須の項目「tableId」がありません", "処理フロー 注文"))).toMatch(/update_step/);
    expect(issueHint(issue("スキーマ: 「/items/0」に、必須の項目「id」がありません", "画面 顧客"))).toMatch(/patch_design/);
  });
  it("仮の ID には rename_entity を案内する", () => {
    expect(issueHint(issue("仮の ID「flow-1a2b3c4d」が残っています。ファイル名・URL・参照に使われます。編集画面の「ID 変更」で", "処理フロー flow-1a2b3c4d"))).toMatch(/rename_entity/);
  });
});
