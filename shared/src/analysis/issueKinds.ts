/**
 * 要確認の指摘の「検査の種類」(#1805)。
 *
 * 点検の指摘は数百件になることがある (版を上げると、新しい検査の警告が一度に増える)。1 件ずつ並べると、何から見ればよいか分からない。
 * そこで、指摘を「同じ直し方で直せる種類」にまとめ、種類ごとに 名前・件数・深刻さ・代表の 1 件・直し方 を出す (MCP・端末・画面で同じ)。
 *
 * - 種類は、指摘の機械向けの文 (`detail`) の型で決める (直し方の案内 `issueHint` と同じ引き方。人向けの文を直しても外れない)
 * - 種類ごとに「入った版」(`since`。その検査が入った日 YYYY-MM-DD) を持つ。点検の版 (`CHECKS_VERSION`) は、いちばん新しい入った版。
 *   版を上げたあとに増えた警告は、`since` を指定する (またはいちばん新しい版の種類) と、前からの指摘と分けて出せる。
 *   どこにも何も覚えない (同じ設計・同じ版なら、いつ・どこで点検しても同じ返り)
 * - 新しい検査を足したら、ここに種類 (名前・入った版・直し方) を足す。足し忘れると、試験の中の点検が「種類の決まらない指摘」で落ちる
 *   (`HARMONY_STRICT_ISSUE_KINDS=1`。frontend / backend / shared の試験の設定で入れてある)
 *
 * 仕様: docs/spec/design-check.md「検査の種類ごとのまとめ」
 */
import type { DocIssue } from "../designDocument.js";
import { issueHint } from "./issueHints.js";

export interface IssueKindDef {
  /** 種類の ID (英小文字とハイフン。MCP の `kind`・端末の `--kind` に渡す) */
  id: string;
  /** 種類の名前 (人向け。短く) */
  name: string;
  /** 入った版 (その検査が入った日。YYYY-MM-DD) */
  since: string;
  /** 指摘の機械向けの文 (detail) に当てる型 */
  match: RegExp;
  /** 対象 (section) にも当てるとき */
  section?: RegExp;
  /** 直し方 (短く。人にも AI にも読める。道具の名前は designer__ を省いて書いてよい) */
  howTo: string;
  /** 同じ種類が何十件も並ぶときの、まとめて直す道具か、まとめて抑制する案内 */
  bulk?: string;
}

/** まとめて抑制するときの案内 (AI は抑制しない。人が画面で理由を書く) */
export const BULK_SUPPRESS = "意図どおりの指摘なら、人が「設計の分析」の要確認で、この種類を選び「まとめて抑制…」で理由を 1 つ書いて止める (design-check.json に 1 件ずつ残る。AI は抑制しない)";

// 入った版 (git の履歴で、その文の検査が最初に入った日)。古い検査は、この仕組みの前からあるものとして BASE にまとめる
const BASE = "2026-10-01";

/**
 * 種類の一覧。上から順に当て、最初に当たったものにする (狭い型を先に書く)。
 * 名前は「何が問題か」を短く。直し方は、その種類で使う道具の名前を出す (テーブルに update_step を案内しない)。
 */
export const ISSUE_KINDS: readonly IssueKindDef[] = [
  // ── 独自ルール (design-check.json の rules。文は利用者が決める。ほかの種類より先に当てる) ──
  { id: "custom-rule", name: "独自ルールの違反", since: "2026-10-14", match: /^ルール「[^」]+」: /, section: /^(?!読み込み$)/, howTo: "design-check.json の独自ルール (設計の分析の「ルール」) が求める形に、その設計を直す。ルールが合っていなければ、ルールの側を直す" },

  // ── 読み込み・ファイル ──
  { id: "order-overlap", name: "並びの番号 (order) の重なり", since: "2026-12-31", match: /^\[order-overlap\] /, howTo: "枝を合わせたときに起きる。fix_order_overlaps (既定は予行、apply: true で書く) で、重なった件の order だけを直す。ほかのファイルは変わらない (docs/spec/design-file-format.md 7 章)", bulk: "fix_order_overlaps で、全部の範囲の重なりをまとめて直す" },
  { id: "entity-list-storage", name: "設計の一覧の保存の形", since: "2026-12-25", match: /^\[(?:file-unreadable|both-forms)\] 設計の(?:ファイル|一覧)|設計の一覧が harmony\.json と各設計のファイルの両方にあります|^設計のファイル .+ が読めません/, howTo: "読めないファイルは JSON を直すか、要らなければ消す。両方の形があるときは designer__migrate_storage (to と apply: true) で片付ける (docs/spec/entity-lists-from-files.md)" },
  { id: "conventions-storage", name: "規約の保存の形", since: "2026-12-25", match: /^(?:\[[a-z-]+\] )?(?:規約が、?前の形 \(conventions\/catalog\.json|規約のファイル |規約「[^」]+」(?:が .+ の 2 つにあります|の値が、)|規約の区分のフォルダ|conventions\/catalog\.json (?:を読めません|が JSON のオブジェクトではありません))|の名前から、規約の区分とキーに戻せません/, howTo: "読めない規約のファイルは JSON を直すか、要らなければ消す。両方の形・片付け忘れは designer__migrate_storage (only: [\"conventions\"]、to と apply: true) で片付ける (docs/spec/conventions-storage.md)" },
  { id: "diagram-storage", name: "画面の遷移・図の配置の保存の形", since: "2026-12-25", section: /^画面の遷移・図の配置の保存$/, match: /^\[[a-z-]+\] /, howTo: "読めない 1 件のファイルは JSON を直すか、要らなければ消す。両方の形・片付け忘れは designer__migrate_storage (only に screen-transitions・screen-flow-positions・er-layout のどれか、to と apply: true) で片付ける (docs/spec/diagram-layout-storage.md)" },
  { id: "file-unreadable", name: "読めないファイル", since: "2026-10-11", match: /を読めない \(または見つからない\) ため、検査に含まれていません|を読めない \(JSON が壊れている\) ため|JSON として読めません/, section: /^(?!読み込み$)|^読み込み$/, howTo: "ファイルの JSON の誤りを直すか、list_versions → restore_version で保存前の版に戻す" },
  { id: "check-settings", name: "点検の設定・設計書の体裁のファイルの読めない項目", since: "2026-10-14", section: /^読み込み$/, match: /design-check\.json|document-template\.json|^抑制 \d+ 件目|^ルール (?:\d+ 件目|「[^」]+」: )/, howTo: "データフォルダの design-check.json (抑制・独自ルール) か document-template.json の、指摘の項目を直す (画面の「設計の分析」の「ルール」・設計書の体裁からも直せる)" },
  { id: "registry-mismatch", name: "一覧 (harmony.json) とファイルの食い違い", since: "2026-10-12", match: /harmony\.json の一覧に載っていません|一覧 \(harmony\.json\) にありますが、ファイル|が見つかりません。一覧から外すには|読み出しでは一覧に足して扱っています|uuid がファイルに保存されていない設計が/, howTo: "repair_registry で一覧を直す (ファイルが要るなら restore_version で戻す)", bulk: "repair_registry で一覧の食い違いをまとめて直す" },

  // ── スキーマ ──
  { id: "schema-required", name: "スキーマ: 必須の項目が無い", since: "2026-12-10", match: /^スキーマ: .*に、必須の項目「[^」]+」がありません/, howTo: "設計の種類に合う道具で、その項目を足す (テーブル update_table・画面 set_screen_layout か patch_design・処理フロー update_step / update_process_flow・そのほか save_design か patch_design)。形は Resource harmony://schema/<種類>" },
  { id: "schema-unknown-field", name: "スキーマ: 定義にない項目", since: "2026-12-10", match: /^スキーマ: .*に、定義にない項目「[^」]+」があります/, howTo: "綴りの誤りなら正しい項目名に、要らない項目なら消す。業務で要る情報なら、既存の欄か拡張 (extensions/) で表す (スキーマは変えない)" },
  { id: "schema-enum", name: "スキーマ: 選択肢にない値", since: "2026-12-10", match: /^スキーマ: .*(?:の値が、決められた選択肢にありません|の値が、決められた値と違います)/, howTo: "指摘の括弧の中の選択肢から選んで書き直す (選べる値は Resource harmony://schema/<種類>)" },
  { id: "schema-type", name: "スキーマ: 型が違う", since: "2026-12-10", match: /^スキーマ: .*の型が違います/, howTo: "括弧の中の型で書き直す (文字列・数・オブジェクト・配列)。validate_design で保存前に確かめられる" },
  { id: "schema-one-of", name: "スキーマ: どの形式にも当てはまらない", since: "2026-12-10", match: /^スキーマ: .*が、どの形式にも当てはまりません/, howTo: "その欄の書き方 (形の候補) を Resource harmony://schema/<種類> で確かめ、候補の 1 つの形に書き直す" },
  { id: "schema-format", name: "スキーマ: 形式・長さ・件数が違う", since: "2026-12-10", match: /^スキーマ: .*(?:の形式が違います|が短すぎます|が長すぎます|が小さすぎます|が大きすぎます|の件数が少なすぎます|の件数が多すぎます|に、同じ値が重複しています)/, howTo: "括弧の中の形式・上限・下限に合わせて書き直す" },
  { id: "schema-generic-kind", name: "スキーマ: 汎用定義の種類が無い", since: "2026-12-10", match: /^スキーマ: 汎用定義の種類「[^」]+」/, howTo: "汎用定義のフォルダの名前 (種類) の綴りを直す。種類の一覧は docs/spec/generic-definition-layer.md" },
  { id: "schema-other", name: "スキーマ: そのほかの違反", since: "2026-12-10", match: /^スキーマ: /, howTo: "Resource harmony://schema/<種類> で形を確かめ、validate_design で確かめながら直す" },

  // ── 仮の ID・名前 ──
  { id: "temporary-id", name: "仮の ID・仮の物理名が残っている", since: "2026-12-23", match: /仮の (?:ID|物理名)「/, howTo: "rename_entity (既定は予行。確かめてから apply: true) で意味の分かる英語の ID に変える (参照も一緒に付け替わる)。仮の物理名は update_table で physicalName を直す", bulk: "1 件ずつ rename_entity で変える (参照の付け替えがあるので、まとめて変える道具は無い)" },
  { id: "duplicate-name", name: "同じ名前の設計が複数", since: "2026-12-01", match: /の名前「[^」]+」が \d+ 件にあります/, howTo: "役目の違いが分かる名前に変える (画面 update_screen・処理フロー update_process_flow の meta.name・テーブル update_table の name)。同じものが 2 つなら find_references で確かめて片方を消す" },
  { id: "duplicate-physical-name", name: "同じ物理名が複数", since: "2026-12-01", match: /(?:テーブル|カラム)の物理名「[^」]+」が \d+ (?:件にあります|回使われています)/, howTo: "get_table で読み、physicalName を重ならない名前にして update_table に渡す (SQL は search_design で探して合わせる)" },
  { id: "naming-rule", name: "命名規約に合わない", since: "2026-10-01", match: /命名規約|の命名の決まり/, howTo: "規約 (get_conventions) の命名の決まりに合わせて、rename_entity か各設計の更新の道具で名前を直す" },

  // ── 式 ──
  { id: "expr-syntax", name: "式の言語で書けない書き方", since: "2026-12-20", match: /式に、式の言語で書けない書き方「[^」]+」があります/, howTo: "式の仕様 §5 (docs/spec/process-flow-expression-language.md) の書き方に直す (=== は ==、スプレッドは項目を名前で並べる、new Date() は @fn.now())。get_step で読み update_step の patch で直す", bulk: "同じ書き方の誤りが多いときは、search_design で式を探し、edit_steps でまとめて直す (予行で確かめてから)" },
  { id: "expr-unknown-function", name: "式の言語にない関数", since: "2026-12-01", match: /式に、式の言語にない関数「[^」(]+\(」があります/, howTo: "SQL の関数は SQL の側で計算する。業務の関数なら context.catalogs.functions に宣言して @fn.<名前>(…) と書く。get_step → update_step で直す", bulk: "同じ関数が多いときは、関数の目録に 1 回宣言すれば、まとめて消える (add_catalog_entry)" },
  { id: "ai-claude-unsent-params", name: "Claude に送られない推論パラメータ", since: "2027-01-03", match: /Claude に送られない推論パラメータ/, howTo: "AI の工程の parameters (か modelEndpoints の defaults) から temperature / topP / topK を消し、考える量は effort、長さは maxTokens で決める (update_step。目録は catalogs/external.json)" },
  { id: "expr-sql-js", name: "SQL の中に JavaScript の式", since: "2026-12-01", match: /SQL の中に JavaScript の式/, howTo: "SQL の前に計算の工程 (compute) を足して値を作り、SQL ではその変数を渡す (update_step / edit_steps)" },
  { id: "setting-ref", name: "設定のキーに無い @setting", since: "2026-12-10", match: /「@setting\.[^」]+」は、設定の目録/, howTo: "設定の目録 (seed-data のキー) にキーを足すか、式の @setting.<名前> を近いキーの名前に直す (update_step)" },
  { id: "convention-ref", name: "規約に無い @conv の参照", since: "2026-10-24", match: /規約の[^「]+「@conv\.[^」]+」が、規約に定義されていません/, howTo: "get_conventions で定義を確かめ、足すなら update_convention_entries。綴りの誤りなら式を直す" },

  // ── 処理フロー ──
  { id: "flow-missing-table", name: "処理フローが無いテーブルを指す", since: "2026-10-24", match: /テーブル「[^」]+」がありません \(tableId\)/, howTo: "list_tables で正しい id を確かめ、update_step の patch で tableId を直す。テーブルを作るなら add_table か import_ddl" },
  { id: "ref-missing", name: "無い設計を指す参照", since: "2026-10-24", match: /^\/[^:]*: (?:テーブル|画面|処理フロー)「[^」]+」がありません \(\w+\)/, howTo: "list_tables / list_screens / list_process_flows で正しい id を確かめ、指摘の場所の欄を直す。指す先が本当に要るなら、先に作る" },
  { id: "flow-call-args", name: "呼び先の処理フローの入力と引数が合わない", since: "2026-10-24", match: /呼び先の処理フロー「[^」]+」の(?:入力に、引数「|必須の入力「)/, howTo: "get_process_flow で呼び先の inputs を確かめ、update_step の patch で argumentMapping を合わせる" },
  { id: "flow-shape", name: "変数の一覧 / 1 件の宣言が使い方と違う", since: "2026-10-24", match: /変数「[^」]+」は ?(?:一覧 \(shape: list\)|1 件 \(shape: one\)) と宣言されていますが/, howTo: "list_steps で変数を作る工程を探し、update_step の patch で outputBinding.shape を直す (読む側の式を直してもよい)" },
  { id: "flow-missing-screen", name: "処理フローが無い画面を指す", since: "2026-10-10", match: /(?:呼び出す画面|遷移先の画面)「[^」]+」がありません/, howTo: "list_screens で画面の id を確かめ、遷移先は update_step の patch で targetScreenId、呼び出す画面は update_process_flow の meta.screenId を直す" },
  { id: "flow-duplicate-step-id", name: "工程の id の重なり", since: "2026-10-24", match: /工程の id「[^」]+」が \d+ 回使われています|アクションをまたいで、同じ工程の id が使われています/, howTo: "renumber_step_ids で振り直すか、update_step で片方の id を変える (jumpTo で指していれば合わせて直す)", bulk: "renumber_step_ids で処理フローの工程の id をまとめて振り直す" },
  { id: "flow-branch-empty", name: "分岐の道の条件が空", since: "2026-10-17", match: /道「[^」]*」の条件が空です/, howTo: "get_step で分岐を確かめ、update_step で道の condition を書く (analyze_branches で重なり・抜けも見る)" },
  { id: "flow-response", name: "アクションの応答の指定が無い", since: "2026-10-24", match: /NG のときのレスポンス「[^」]+」が|レスポンス「[^」]+」が、このアクションの responses にありません/, howTo: "get_process_flow でアクションの responses を確かめ、応答を足すか responseId / ngResponseId を直す (update_action)" },
  { id: "flow-unused-input", name: "どの工程も読まない入力", since: "2026-12-01", match: /の入力「[^」]+」は、どの工程からも読まれていません/, howTo: "要らない入力なら update_action で消す。使うなら工程の式・SQL で @inputs.<名前> として読む" },
  { id: "flow-transaction", name: "取引 (transaction) の使い方", since: "2026-12-11", match: /取引の中でだけ呼べる処理フロー|取引の中で呼ぶ処理フロー「[^」]+」が、外部システムを呼んでいます|取引の決まり|transactionScope/, howTo: "get_step で工程を確かめ、取引の中へ移す (edit_steps)・呼び元に transaction: \"mandatory\" を付ける (update_action)・外部呼び出しを取引の外に出す、のどれかで直す" },
  { id: "flow-redaction", name: "外部システムの応答の伏せ字", since: "2026-12-11", match: /応答の伏せ字|伏せる型|見る欄「|決まった型の組|伏せる範囲「/, howTo: "get_step で responseRedaction を確かめて直す (preset か patterns。docs/spec/process-flow-external-system.md「応答の伏せ字」)" },
  { id: "flow-validation-rules", name: "入力の検証を生成できない書き方", since: "2026-12-10", match: /入力の検証が文章だけです|の rules に .+ がありません。確かめを生成できません|の custom の式は、rules の/, howTo: "update_step で検証の工程の rules (required / regex / minLength / maxLength / range / enum) に書き直す" },
  { id: "flow-function-catalog", name: "関数の目録の食い違い", since: "2026-12-11", match: /関数の目録の「[^」]+」の signature|の目録 \(context\.catalogs/, howTo: "同じ名前の関数の signature をそろえる (update_process_flow の context.catalogs.functions か、ワークスペース共通の目録)" },
  { id: "flow-sla", name: "処理フローに SLA の宣言が無い", since: "2026-10-30", match: /に、SLA の宣言がありません|に、性能の目標 \(SLA\) が宣言されていません|タイムアウトの宣言がありません/, howTo: "update_process_flow で処理フローの sla を書く (非機能要件の値を写す)" },
  { id: "flow-maturity", name: "成熟度と承認の食い違い", since: "2026-10-10", match: /成熟度|maturity|\(committed\) ですが、承認/, howTo: "set_maturity で成熟度を直す (下書き draft / 暫定 provisional / 確定 committed)。確定にするなら、レビューと承認 (連携と運用) で承認を受ける" },

  // ── テーブル ──
  { id: "table-fk-table", name: "外部キーの参照先が無い", since: "2026-10-24", match: /外部キーの参照先の(?:テーブル|カラム)「[^」]+」が/, howTo: "get_table で読み、constraints の referencedTableId / referencedColumnIds を直して update_table に渡す (参照先を作らないなら noConstraint: true)" },
  { id: "table-exclusion", name: "排他制約の誤り・この DB では表せない排他制約", since: "2026-12-31", match: /^排他制約「[^」]+」/, howTo: "get_table で制約を読み、patch_design (kind: table、/constraints/[id=…]) で要素の列・演算子・索引の種類を直す。PostgreSQL のほかの DB では DDL に出ないので、アプリの処理で守るか、techStack の DB を PostgreSQL にする (docs/spec/table-exclusion-constraint.md)" },
  { id: "table-fk-type", name: "外部キーの列の型が参照先と違う", since: "2026-12-01", match: /外部キーの列「[^」]+」.*(?:型|長さ)が違います|外部キー \(→ [^)]*\) の列の数が、参照先と合っていません/, howTo: "get_table で両方を読み、外部キーの列の dataType・length・scale を参照先に合わせて update_table に渡す" },
  { id: "table-decimal", name: "DECIMAL の桁数が無い", since: "2026-12-01", match: /カラム「[^」]+」の (?:DECIMAL|NUMERIC) に(?:桁数|小数の桁数 \(scale\)) ?がありません/, howTo: "get_table で読み、その列に length と scale を足して update_table に渡す" },
  { id: "table-index", name: "要らない索引", since: "2026-12-01", match: /索引「[^」]+」(?:は、索引「[^」]+」と同じです|\([^)]*\) は、(?:一意制約|索引「)|は、(?:一意制約|主キー)と同じ列の並びです|は、一意の索引「[^」]+」と同じ列の並びです)/, howTo: "get_table で読み、indexes から要らない索引を消して update_table に渡す" },

  // ── 画面 ──
  { id: "screen-no-layout", name: "画面レイアウト (業務部品) が未作成", since: "2026-10-10", match: /画面レイアウト \(業務部品\) が未作成です/, howTo: "set_screen_layout で部品の木を作る (近い画面は get_screen_layout で読む)" },
  { id: "screen-unplaced-items", name: "画面に配置されていない項目", since: "2026-10-10", match: /画面に配置されていない項目が \d+ 件あります|画面項目「[^」]+」が画面に配置されていません|名前の無い画面項目 \(\d+ 番目\) が画面に配置されていません/, howTo: "set_screen_layout で項目を部品の木に置くか、要らない項目を消す" },
  { id: "screen-binding-table", name: "画面項目の結びつき先が無い", since: "2026-10-24", match: /結びつき先の(?:テーブル|カラム)「[^」]+」が/, howTo: "list_tables / get_table で正しい id を確かめ、画面項目の binding.ref を直す (get_design_part { kind: \"screen\" } で読み、patch_design で直す)" },
  { id: "screen-event-flow", name: "画面項目のイベントが無い処理を呼ぶ", since: "2026-10-24", match: /呼ぶ(?:処理フロー|アクション)「[^」]+」が/, howTo: "list_process_flows / get_process_flow で id を確かめ、イベントの handlerFlowId / handlerActionId を直す (set_screen_layout か patch_design)" },
  { id: "screen-item-duplicate-id", name: "画面項目の ID の重なり", since: "2026-12-01", match: /画面項目の ID「[^」]+」が \d+ 回使われています/, howTo: "rename_screen_item で片方の項目の ID を変える (指す処理フロー・レイアウトは find_references で確かめる)" },
  { id: "screen-behavior", name: "画面の結びと保存する処理の食い違い", since: "2026-12-24", match: /に結ばれていますが、この画面から呼ぶ処理は|と、処理「[^」]+」が書く列|は入力の項目ですが、(?:ビューの列|計算式|カタログ)に結ばれています|の終わったら \([^)]*\) は使われません|の画面遷移が重なっています|の道によって、移る画面が違います|は、押したときの処理 \(処理フロー/, howTo: "結びは宣言で、保存するのは押したときの処理 (docs/spec/screen-unified-editor.md 5.1)。get_screen_layout でイベントを確かめ、処理フロー (update_step) か画面 (set_screen_layout) の片方を直す。意図どおりなら人が理由つきで抑制する", bulk: BULK_SUPPRESS },
  { id: "screen-load-input", name: "画面を開いたときに読む処理の入力を渡せない", since: "2026-12-11", match: /画面を開いたときに読むアクション .* の必須の入力「[^」]+」を、この画面が渡せません/, howTo: "画面の経路 (path) に :名前 を足すか、問い合わせの入力 (binding.kind = queryParam) の画面項目を足す (set_screen_layout)。入力が要らないなら処理フローの inputs の required を外す" },

  // ── 業務フロー・帳票・権限・CRUD ──
  { id: "permission-missing", name: "更新の操作に権限が決まっていない", since: "2026-10-14", match: /更新を伴う操作「[^」]+」.*に、必要な権限が決まっていません/, howTo: "権限 (access) の設定で、その操作を実行できる役割を決める (人の判断。誰でもよいなら理由つきで抑制)", bulk: BULK_SUPPRESS },
  { id: "crud-gap", name: "CRUD の抜け (作る・読む・直す・消す処理が無い)", since: "2026-10-10", match: /^(?:登録 \(C\)|参照 \(R\)|更新 \(U\)|削除 \(D\)) する処理フローがありません/, howTo: "テーブルを使う処理フローを足すか、意図どおり (読むだけのマスタなど) なら理由つきで抑制する", bulk: BULK_SUPPRESS },
  { id: "unused-design", name: "どこからも使われていない設計", since: "2026-10-10", match: /^どの.+(?:からも|でも)(?:使われていません|必要とされていません|辿れません|呼ばれていません|参照されていません)|^どこからも(?:使われて|参照されて|呼ばれて)いません|カタログに定義されていますが、発行する処理フローがありません|は、どの業務フローの工程からも使われていません|は、どの画面・業務フローからも呼ばれていません/, howTo: "find_references で本当に使われていないかを確かめ、要らなければ消す (消す前の確かめは find_references)", bulk: "要らない設計は、find_references で確かめてから 1 件ずつ消す" },
  { id: "sql-duplicate", name: "同じ SQL が複数か所", since: "2026-10-20", match: /^同じ SQL が複数か所にあります/, howTo: "共通処理 (commonProcess) かビュー定義にまとめられないかを見る (設計の分析の「整理」>「SQL」)" },
  { id: "state-guard", name: "状態遷移の条件を確かめる所が無い", since: "2026-12-11", match: /遷移「[^」]+」.*の条件「[^」]+」を確かめる所がありません/, howTo: "状態遷移の定義に式 (guardExpression) を書くか、確かめる処理フローを結ぶ (save_design で汎用定義を直す)" },

  // ── ファイルの健全性・形 ──
  { id: "file-shape", name: "ファイルの中身・名前の食い違い", since: "2026-10-13", match: /ファイルの中身がオブジェクトではありません|ファイル名 \([^)]*\) と中の id \([^)]*\) が違います|^ファイルが大きすぎます|このままでは一覧・検査・設計書に含まれません|画面でワークスペースを開けなくなります/, howTo: "ファイルの中身を設計の形 (オブジェクト) に直すか、rename_entity で id とファイル名をそろえる (repair_registry で一覧も直せる)" },
  { id: "doc-shape", name: "形の違う項目 (読み飛ばしている所)", since: "2026-12-01", match: /^形の違う項目があります/, howTo: "get_business_flow / get_report で原本を読み、一覧であるはずの項目を一覧に直して save_business_flow / save_report で保存する" },
  { id: "layout-component-storage", name: "独自部品の保存の形", since: "2026-12-25", match: /^\[(?:both-forms|[a-z-]+)\] 独自部品|独自部品の(?:ファイル|保存)|中の独自部品は使えません|この独自部品は使えません|に components の一覧がありません|は独自部品 1 件の形|の独自部品の id「[^」]+」が、ファイル名と違います|に並び \(order の数\) がありません|^独自部品「[^」]+」(?:が .+ の 2 つにあります|と「[^」]+」は、大文字と小文字だけが違います|の中身が、)/, howTo: "独自部品を 1 件 1 ファイルの形 (layout-components/) にそろえる (docs/spec/layout-components.md。画面の「独自部品」から保存し直すと新しい形になる)" },
  { id: "scaffold", name: "開発コンテナの雛形の更新", since: "2026-10-31", match: /開発コンテナの雛形|scaffold\.json|^雛形 \(|DB の版 \(techStack|技術スタックの DB の版|DB のメジャー版が変わります|^組合せが決まりません/, howTo: "get_scaffold_update で、いまの雛形と比べて取り込み、record_scaffold で記録する" },

  // ── 画面の部品の木・行き先 ──
  { id: "layout-nesting", name: "部品の置き場所が違う (中に置けない部品)", since: "2026-10-10", match: /は.*の中に置けません/, howTo: "get_screen_layout で部品の木を読み、置けない部品を置ける親 (区画・行など) の下へ移して set_screen_layout で保存する" },
  { id: "layout-ref", name: "部品の木が無いものを指す", since: "2026-10-10", match: /が存在しません \((?:部品「[^」]*」|手書きの部品)|独自部品「[^」]+」の定義が見つかりません|に画面項目が割り当てられていません|に結んだ画面項目がありません|^遷移先の画面「[^」]+」が存在しません/, howTo: "get_screen_layout で読み、部品が指す画面項目 (itemRef)・独自部品・行き先の画面を、あるものに直すか、部品を消す (set_screen_layout)" },
  { id: "layout-duplicate-id", name: "部品・項目の ID の重なり", since: "2026-10-10", match: /^(?:項目|部品|部|工程) ID「[^」]+」が重複しています/, howTo: "重なった片方の ID を別の ID にする (画面の項目は rename_screen_item、帳票は save_report、業務フローは save_business_flow)" },
  { id: "screen-nav-params", name: "リンク・ボタンの行き先に渡す値", since: "2026-12-11", match: /の行き先「[^」]*」.*に渡す値がありません|の引数の名前「[^」]+」は使えません|の引数「[^」]+」の(?:値が空です| .* が、この画面の経路|画面項目「| .* は画面では使えません|値 .* は読めません)|の引数「[^」]+」が、一覧「[^」]+」で選んだ行|は、一覧の行のリンクでだけ使えます|に引数 \(params\) がありますが、行き先の画面|引数「[^」]+」に物 \(オブジェクト\) は渡せません|道の引数「[^」]+」に配列は渡せません/, howTo: "get_screen_layout で部品の props.params を読み、行き先の画面の経路 (:名前) に渡す値を書くか、この画面の経路に同じ名前を持たせる (set_screen_layout)", bulk: "行き先の画面の経路の名前を、渡す側と合わせると、同じ画面へのリンクの指摘がまとめて消える" },
  { id: "screen-nav", name: "行き先の画面・一覧の行の選び方", since: "2026-12-11", match: /の行き先の画面「[^」]+」がありません|の行のリンク(?:に、行き先の画面|にする列)|ではないので、行を(?:選べません|選べる|持てません)|ではないので、行のリンクを持てません|のイベントの .* (?:は(?:使えません|、ほかの画面)|の一覧「[^」]+」が、この画面にありません)|は、どの幅でも隠れます|と合わせると、どの幅でも隠れます|の幅で隠れますが、必須の入力|選んだ行/, howTo: "get_screen_layout で読み、行き先の画面 (screenRef)・一覧の行の選び方 (presentation.selection / rowLink)・幅ごとの出し分け (hideOn) を直す (set_screen_layout)" },
  { id: "screen-filter-input", name: "絞り込みの入力を読む処理が受け取らない", since: "2026-12-11", match: /^絞り込みの入力「[^」]+」.*を受け取る入力が/, howTo: "画面を開いたときに読むアクションの inputs に、絞り込みの入力と同じ名前の入力を足す (update_action)" },
  { id: "screen-stream", name: "画面の流し (読み直し・SSE)", since: "2026-12-10", match: /画面の流し|流しにつながっていない間の読み直しの間隔|つなぐ道 \([^)]*\) の「[^」]+」が、画面の経路|^出来事「[^」]+」(?:は、つなぐアクション|で、置き換える値|の置き換える先)|つながりの様子を渡す先|つなぎ直すまでの時間/, howTo: "set_screen_layout の stream・refreshIntervalSeconds と、つなぐ処理フローの経路 (httpRoute)・inputs をそろえる (docs/spec/screen-layout.md「画面の流し」)" },
  { id: "screen-flow-duplicate-edge", name: "画面フローの遷移の ID の重なり", since: "2026-12-25", match: /^画面の遷移の ID「[^」]+」が \d+ 本にあります/, howTo: "同じ遷移なら remove_edge で 1 本を消す。別の遷移なら片方を消して add_edge で足し直す (足し直すと別の ID になる)" },
  { id: "permission-undefined", name: "規約に無い権限", since: "2026-10-10", match: /^必要な権限「[^」]+」が規約に定義されていません/, howTo: "規約の権限 (get_conventions の permission) に足すか (update_convention_entries)、画面の必要な権限を、規約にある名前に直す" },

  // ── 処理フローの応答の流し・DB の関数・メッセージ ──
  { id: "flow-stream", name: "処理フローの応答の流し (SSE)", since: "2026-12-10", match: /の応答 [^ ]+(?: の定期的に読む源 \d+)?: |流しの応答の|中継する上流の外部システム/, howTo: "get_process_flow でアクションの responses の stream を読み、出来事のカタログ (context.catalogs.events)・定期的に読む源の表と列・contentType を直す (update_action)" },
  { id: "design-tokens", name: "見た目の決めごと (色の役割・明るさの比・押せる大きさ)", since: "2027-01-02", section: /^見た目の決めごと /, match: /見た目の決めごと|色の役割|明るさの比が|押せる部品の最小の大きさ|暗い配色 \(dark\)/, howTo: "汎用定義の design-tokens (save_design) を直す: 色は #rrggbb で明・暗の両方を書き、文字と地の明るさの比を 4.5 以上に、押せる大きさを 44px 以上にする。プロジェクトに 1 つだけ置く (docs/spec/generic-definition-layer.md §4.2.3)" },
  { id: "screen-semantics", name: "部品の意味の欄 (空のとき・読み込み中・長い文・大事さ) の書き方", since: "2027-01-02", section: /^画面 /, match: /の「[^」]+ \((?:emptyText|emptyAction|loading|loadingText|longText|maxLines|importance)\)」/, howTo: "get_screen_layout で読み、その部品の種類で使える欄だけを props に残す (空のとき = 一覧表・項目・独自部品、長い文 = 項目・文章・一覧表・見出し など)。set_screen_layout で保存する (docs/spec/screen-layout.md §6.5)" },
  { id: "db-function", name: "DB の関数の呼び出し・定義", since: "2026-12-12", match: /DB の関数「[^」]+」|トリガーの関数「[^」]+」を呼んでいます|同じ名前の DB の関数が|引数の名前「[^」]+」が重複しています \(PostgreSQL|^本体 \(body\) が空です/, section: /^(?:DB の関数|処理フロー|テーブル|ビュー定義)/, howTo: "汎用定義の db-function (save_design) の引数・本体と、呼ぶ側の SQL の引数の数をそろえる (docs/spec/generic-definition-layer.md)" },
  { id: "message-args", name: "メッセージの引数の食い違い", since: "2026-11-12", match: /メッセージの引数/, howTo: "規約のメッセージ (@conv.msg) の引数と、呼ぶ側 (工程の引数・画面) の名前と数をそろえる (update_convention_entries か update_step)" },
  { id: "convention-regex", name: "規約の正規表現が使えない", since: "2026-10-14", match: /^@conv\.regex\.[^ ]+ の正規表現が使えません/, howTo: "規約の正規表現を、指摘の理由に沿って書き直す (update_convention_entries)" },
  { id: "flow-type", name: "処理の種別の誤り", since: "2026-10-10", match: /^処理の種別は /, howTo: "update_process_flow で meta.kind (処理の種別) を screen か batch にする" },

  { id: "layout-component-def", name: "独自部品の定義", since: "2026-10-10", match: /^(?:独自部品|手書きの部品)「[^」]+」の(?:実装|置き場所|部品の名前|差し込み口)|^手書きの部品「[^」]+」に、置き場所|^独自部品 ID「[^」]+」(?:が重複しています|は小文字英数字)|^差し込み口 ID「[^」]+」が重複|^独自部品「[^」]+」が未定義の差し込み口/, howTo: "独自部品の定義 (layout-components/) を直す (save_layout_component。docs/spec/layout-components.md)" },
  { id: "layout-content", name: "部品の中身が空・置き換えの候補", since: "2026-10-10", match: /「[^」]+」が空です$|は業務部品への置き換え候補です/, section: /^画面 /, howTo: "get_screen_layout で読み、空の部品に中身を入れるか消す。古い自由 HTML は業務部品に置き換える (set_screen_layout)" },
  { id: "permission-def", name: "役割と権限の定義", since: "2026-10-14", match: /^継承元の役割「[^」]+」が定義されていません|はどの役割にも付与されていないため、誰も使えません|^付与する権限「[^」]+」が規約に定義されていません/, howTo: "規約の役割・権限 (get_conventions) を直す (update_convention_entries)。誰も使えない権限は、使う役割に付与する" },
  { id: "external-contract", name: "外部システムの定義との照合", since: "2026-10-24", match: /が相手の定義にありません|^パス .* が相手の定義にありません|この定義のファイルを読み込めていません|OpenAPI の定義ではありません|ワークスペースの外は読みません|JSON 形式の OpenAPI だけ読めます|^通常のファイルではありません/, howTo: "外部システムの定義 (OpenAPI) のファイルと、処理フローの外部システムの工程の operationId・パスを合わせる (update_step)" },

  // ── 業務フロー ──
  { id: "business-flow-structure", name: "業務フローの流れの切れ・開始と終了", since: "2026-10-10", match: /^(?:工程「[^」]+」(?:に次の工程がありません|の次の工程「[^」]+」が存在しません|は終了ですが、次の工程があります|は判断ですが、分岐が|の分岐に条件が書かれていない|は開始からたどり着けません)|終了の工程がありません|開始の工程がありません|レーン ID「[^」]+」が重複しています)/, howTo: "get_business_flow で読み、開始・終了の工程と次の工程 (next) をつなぎ直して save_business_flow で保存する" },
  { id: "business-flow-ref", name: "業務フローが無いものを指す", since: "2026-10-10", match: /^工程「[^」]+」の(?:レーン|画面|処理フロー|役割)「[^」]+」が存在しません|^レーン「[^」]+」の役割「[^」]+」が規約に定義されていません/, howTo: "list_screens / list_process_flows で id を確かめ、工程のレーン・画面・処理フロー・役割の参照を直す (save_business_flow)" },

  // ── 帳票 ──
  { id: "report-structure", name: "帳票の部と項目の抜け", since: "2026-10-10", match: /^明細部がありません|の項目「[^」]+」にデータの出どころがありません|にデータの出どころがありません|にグループ化する項目 \(groupBy\) がありません|に集計の種類がありません|は明細部の集計です|の項目の幅の合計が|^出力契機が書かれていません/, howTo: "get_report で読み、明細部・項目の出どころ (source) を足して save_report で保存する" },
  { id: "report-ref", name: "帳票が無いものを指す", since: "2026-10-10", match: /の出どころ「[^」]+」の(?:テーブル「[^」]+」が存在しません|列「[^」]+」がテーブル|出力条件が定義されていません)|^出力契機の(?:画面|処理フロー)「[^」]+」が存在しません/, howTo: "list_tables / list_screens / list_process_flows で id を確かめ、出どころ・出力契機の参照を直す (save_report)" },

  // ── 状態遷移・カンバン・ジョブ・初期データ・非機能要件 (汎用定義) ──
  { id: "state-machine", name: "状態遷移の形 (最初・終わり・重なり・行き止まり)", since: "2026-10-30", match: /^(?:最初の状態 \(initial\)|状態「[^」]+」(?:は、行き先の遷移がなく|は、最初の状態.*からたどり着けません|が重複しています|から契機「|から「[^」]+」への遷移が|は最初の状態なので)|終わりの状態「[^」]+」から、遷移が出ています|遷移「[^」]+」の(?:先|元)の状態「[^」]+」が、状態の一覧にありません)/, howTo: "汎用定義の state-machine を読み (get_design_part)、状態・遷移を直して save_design で保存する (docs/spec/generic-definition-layer.md「状態遷移」)" },
  { id: "state-machine-flow", name: "状態遷移と処理フロー・テーブルの食い違い", since: "2026-10-30", match: /^遷移「[^」]+」(?:のアクション「|にアクション「|に呼ぶ処理がありますが|の呼ぶ処理が、処理フロー)|^状態を入れる(?:カラム「|列が、テーブル)|は状態のカラムを変えますが|外への副作用 \([^)]*\) の前に、条件の式を先に確かめられません/, howTo: "遷移の processFlowId・アクションと、状態を入れるテーブルの列 (stateColumn) を、ある処理フロー・列に合わせる (save_design)" },
  { id: "state-guard-expr", name: "状態遷移の条件の式", since: "2026-12-11", match: /^遷移「[^」]+」.*の条件の式: /, howTo: "条件の式 (guardExpression) は @row.<物理名>・@setting・@identity・@inputs だけで書く。式を直して save_design で保存する" },
  { id: "kanban", name: "カンバンの設定", since: "2026-12-11", match: /^カンバン: |^kanban の設定は/, howTo: "ビュー定義の kanban (列と状態・人が起こせる遷移・カードのリンク) を直す (save_design。docs/spec/generic-definition-layer.md「カンバン」)" },
  { id: "job-definition", name: "ジョブの定義", since: "2026-10-30", match: /cron の式「|再実行の間隔の取り方|間隔「[^」]+」が、ISO \d+ の期間|同時に動かさない組|起動のときのジョブでは|流れを受けるジョブ|出来事を契機にするジョブ|出来事ごとの処理フロー \(events\)|^出来事「[^」]+」が、出来事ごとの処理フロー|は、流れを受けるジョブ \(stream\) でだけ使います/, howTo: "汎用定義の job の契機 (cron・間隔・出来事・流れ)・再実行・同時に動かさない組を直す (save_design。docs/spec/generic-definition-layer.md「ジョブ」)" },
  { id: "seed-data", name: "初期データの行", since: "2026-10-30", match: /^\d+ 行目(?:の|に|は)|\(初期データの行のキー\)|への初期データが \d+ つあります/, howTo: "汎用定義の seed-data の行を、テーブルの列 (必須・型・長さ・主キー) に合わせて直す (save_design)" },
  { id: "requirement-def", name: "非機能要件の定義", since: "2026-10-30", match: /^測るもの \(measure\.metric\) が空です/, howTo: "汎用定義の requirement の measure (測るもの・目標) を書く (save_design)" },
  { id: "test-scenario-ref", name: "試験シナリオの参照 (メッセージ・表の列)", since: "2026-12-18", match: /^試験シナリオ .* の then\[\d+\] \((?:errorMessage|dbRow)\): /, howTo: "試験シナリオの then の msgKey を規約のメッセージのキーに、dbRow.match のキーを表の列の物理名に直す (update_process_flow)", bulk: "同じ表・同じキーの誤りは、シナリオを search_design で探して、まとめて直す" },
];

/** どの種類にも当たらない指摘の種類 (試験の中では、これになる指摘を作った点検で落とす) */
export const UNCLASSIFIED_KIND: IssueKindDef = { id: "other", name: "そのほかの検査", since: BASE, match: /$^/, howTo: "指摘の文と位置 (detail・location) に従って直す" };

/** 点検の版 (いちばん新しい入った版) */
export const CHECKS_VERSION: string = ISSUE_KINDS.reduce((v, k) => (k.since > v ? k.since : v), BASE);

const KIND_BY_ID = new Map(ISSUE_KINDS.map((k) => [k.id, k]));
export const issueKindById = (id: string): IssueKindDef | undefined => (id === UNCLASSIFIED_KIND.id ? UNCLASSIFIED_KIND : KIND_BY_ID.get(id));

/** 指摘の種類 (当たらなければ UNCLASSIFIED_KIND) */
export function issueKindOf(issue: Pick<DocIssue, "message" | "detail" | "section">): IssueKindDef {
  const text = issue.detail ?? issue.message;
  for (const k of ISSUE_KINDS) if (k.match.test(text) && (!k.section || k.section.test(issue.section))) return k;
  return UNCLASSIFIED_KIND;
}

const envOf = (name: string): string | undefined => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[name];

/**
 * 指摘に種類を付ける (`issue.kind`)。試験の中 (HARMONY_STRICT_ISSUE_KINDS=1) では、種類の決まらない指摘で止める:
 * 新しい検査を足したら、ISSUE_KINDS に種類 (名前・入った版・直し方) を足す
 */
export function attachIssueKind<T extends DocIssue>(issue: T, strict = true): T {
  // 種類がすでに付いていれば、そのまま (backend の点検で付けたもの)
  if (issue.kind && issueKindById(issue.kind)) return issue;
  const k = issueKindOf(issue);
  issue.kind = k.id;
  // 調べるとき (HARMONY_ISSUE_KINDS_REPORT=<ファイル>): 種類の決まらない指摘を、そのファイルに 1 行ずつ足す (試験は止めない)
  const report = envOf("HARMONY_ISSUE_KINDS_REPORT");
  if (k === UNCLASSIFIED_KIND && report) {
    const fs = (globalThis as { process?: { getBuiltinModule?: (m: string) => { appendFileSync?: (f: string, s: string) => void } } }).process?.getBuiltinModule?.("fs");
    fs?.appendFileSync?.(report, `${issue.severity}\t${issue.section}\t${issue.detail ?? issue.message}\n`);
  }
  if (k === UNCLASSIFIED_KIND && strict && envOf("HARMONY_STRICT_ISSUE_KINDS") === "1") {
    throw new Error(`検査の種類が決まっていない指摘です: [${issue.section}] ${issue.detail ?? issue.message}\n→ shared/src/analysis/issueKinds.ts の ISSUE_KINDS に、この検査の種類 (id・名前・入った版 since・型 match・直し方 howTo) を足してください`);
  }
  return issue;
}

/**
 * 同じ指摘 (印 key が同じ = 重大度・対象・機械向けの文が同じ) を 1 件にまとめる。重なった数は `repeat` (2 以上のときだけ)。
 * 抑制は印で決まるので、まとめても前の抑制はそのまま効く
 */
export function dedupeIssues<T extends DocIssue>(issues: readonly T[]): T[] {
  const byKey = new Map<string, T>();
  const out: T[] = [];
  for (const i of issues) {
    const k = i.key;
    if (!k) { out.push(i); continue; }
    const seen = byKey.get(k);
    if (seen) { seen.repeat = (seen.repeat ?? 1) + 1; continue; }
    byKey.set(k, i);
    out.push(i);
  }
  return out;
}

const SEV_RANK = { error: 0, warning: 1, info: 2 } as const;

export interface IssueKindSummary {
  /** 種類の ID */
  kind: string;
  name: string;
  /** いちばん重い重大度 */
  severity: DocIssue["severity"];
  count: number;
  /** 重大度ごとの件数 (0 の重大度は書かない) */
  bySeverity: Partial<Record<DocIssue["severity"], number>>;
  /** 入った版 */
  since: string;
  /** 「増えた検査」に入るか (since の指定より後に入った種類。指定が無ければ、いちばん新しい点検の版の種類) */
  isNew: boolean;
  /** 代表の 1 件 (いちばん重い指摘の先頭) */
  example: DocIssue;
  /** 直し方 (種類の直し方) */
  howTo: string;
  /** 代表の 1 件の、その指摘の直し方の案内 (あれば) */
  hint?: string;
  /** まとめて直す・まとめて抑制する案内 (同じ種類が 10 件以上のときだけ) */
  bulk?: string;
}

/** 同じ種類が何件から「まとめて」の案内を出すか */
export const BULK_THRESHOLD = 10;

export interface IssueKindsResult {
  /** 点検の版 (いちばん新しい入った版) */
  checksVersion: string;
  /** 「増えた検査」を決めた日 (この日より後に入った種類。指定が無ければ、いちばん新しい点検の版の前の日 = その版の種類だけ) */
  newAfter: string;
  /** 種類ごとのまとめ。増えた種類を先に、その中で件数の多い順 */
  kinds: IssueKindSummary[];
  /** 増えた検査の数 (種類・件数) */
  newChecks: { kinds: number; issues: number };
}

/** YYYY-MM-DD の形か */
export const isCheckDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

/** 日付の前の日 (YYYY-MM-DD) */
function dayBefore(d: string): string {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() - 1);
  return t.toISOString().slice(0, 10);
}

/**
 * 種類ごとのまとめ。since (YYYY-MM-DD) を渡すと、その日より後に入った種類を「増えた検査」として先に分ける。
 * 渡さなければ、いちばん新しい点検の版に入った種類を先に分ける。何も覚えない (同じ設計・同じ版・同じ指定なら同じ返り)
 */
export function summarizeIssueKinds(issues: readonly DocIssue[], opts: { since?: string } = {}): IssueKindsResult {
  const newAfter = opts.since ?? dayBefore(CHECKS_VERSION);
  const groups = new Map<string, DocIssue[]>();
  for (const i of issues) {
    const id = i.kind ?? issueKindOf(i).id;
    const g = groups.get(id);
    if (g) g.push(i); else groups.set(id, [i]);
  }
  const kinds: IssueKindSummary[] = [];
  for (const [id, list] of groups) {
    const def = issueKindById(id) ?? UNCLASSIFIED_KIND;
    const sorted = [...list].sort((a, b) => SEV_RANK[a.severity] - SEV_RANK[b.severity]);
    const example = sorted[0];
    const bySeverity: IssueKindSummary["bySeverity"] = {};
    for (const i of list) bySeverity[i.severity] = (bySeverity[i.severity] ?? 0) + 1;
    const hint = issueHint(example);
    kinds.push({
      kind: def.id, name: def.name, severity: example.severity, count: list.length, bySeverity, since: def.since,
      isNew: def.since > newAfter, example, howTo: def.howTo, ...(hint ? { hint } : {}),
      ...(list.length >= BULK_THRESHOLD ? { bulk: def.bulk ?? BULK_SUPPRESS } : {}),
    });
  }
  kinds.sort((a, b) => Number(b.isNew) - Number(a.isNew) || b.count - a.count || SEV_RANK[a.severity] - SEV_RANK[b.severity] || a.kind.localeCompare(b.kind));
  const fresh = kinds.filter((k) => k.isNew);
  return { checksVersion: CHECKS_VERSION, newAfter, kinds, newChecks: { kinds: fresh.length, issues: fresh.reduce((n, k) => n + k.count, 0) } };
}
