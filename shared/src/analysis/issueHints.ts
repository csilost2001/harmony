/**
 * 要確認の指摘に添える「どう直すか」(機械的な案内)。designer__check_design の応答の `hint`。
 * 指摘の機械向けの文 (`detail`) の型から決める (指摘の元の検査は、機械向けの文を変えるとここが外れる — 試験 shared/src/analysis/integrity.test.ts が、規則ごとに実際の文言を通して、hint が付くことを見張る)。
 * 案内だけで、設計は書き換えない。AI は案内に従って直し、もう一度 check_design で確かめる。
 */
export interface HintableIssue { severity?: string; section?: string; message: string; detail?: string }

/** 設計の種類 (指摘の対象 section の頭の言葉) → 書き直す道具 */
function writeToolFor(section: string): string {
  if (/^テーブル /.test(section)) return "get_table で定義を読み、直した完全な定義を update_table に渡す形";
  if (/^画面 /.test(section)) return "画面項目・部品は get_design_part { kind: \"screen\" } で読み、patch_design (または set_screen_layout) ";
  if (/^処理フロー /.test(section)) return "工程なら update_step の patch、処理フロー全体なら update_process_flow ";
  if (/^業務フロー /.test(section)) return "get_business_flow で読み、save_business_flow ";
  if (/^帳票 /.test(section)) return "get_report で読み、save_report ";
  return "get_design_part で読み、patch_design (または save_design) ";
}

type HintMatch = RegExpExecArray & { section: string };

/** [指摘の文言, 直し方, (あれば) 指摘の対象 (section) が合うこと] */
const RULES: Array<[RegExp, (m: HintMatch) => string, RegExp?]> = [
  // スキーマの参照の宣言 (x-ref-kind) による一般の指摘: 「/場所: テーブル「x」がありません (項目名)」
  [/^\/[^:]*: (テーブル|画面|処理フロー)「([^」]+)」がありません \((\w+)\)(?: — ほか \d+ か所)?$/, (m) => `designer__${m[1] === "テーブル" ? "list_tables" : m[1] === "画面" ? "list_screens" : "list_process_flows"} で正しい id を確かめ、指摘の場所 (先頭の /… は、その設計の中の位置) の「${m[3]}」を直す。${m[1]}「${m[2]}」が本当に要るなら、先にそれを作る`],
  [/呼び先の処理フロー「([^」]+)」の入力に、引数「([^」]+)」がありません/, (m) => `designer__get_process_flow で呼び先「${m[1]}」の actions[].inputs を確かめ、update_step の patch で argumentMapping のキーを入力の名前に直す (入力の側を足すなら update_process_flow)`],
  [/呼び先の処理フロー「([^」]+)」の必須の入力「([^」]+)」に、引数が渡されていません/, (m) => `update_step の patch で argumentMapping に「${m[2]}」の引数式を足す。呼び先「${m[1]}」でその入力が要らないなら、呼び先の inputs の required を外す`],
  [/変数「([^」]+)」は一覧 \(shape: list\) と宣言されていますが/, (m) => `designer__list_steps で「${m[1]}」を作る工程を探し、結果が 1 件なら update_step の patch で outputBinding.shape を "one" にする。一覧のままなら、読む側の式を添字 (@${m[1]}[0].項目) か繰り返しに直す`],
  [/変数「([^」]+)」は 1 件 \(shape: one\) と宣言されていますが/, (m) => `designer__list_steps で「${m[1]}」を作る工程を探し、結果が一覧なら update_step の patch で outputBinding.shape を "list" にする。1 件のままなら、読む側の式から添字・一覧の関数を外す`],
  [/テーブル「([^」]+)」がありません \(tableId\)/, (m) => `designer__list_tables で正しいテーブルの id を確かめ、update_step の patch に { "tableId": "<id>" } を入れて直す。テーブル「${m[1]}」を作るつもりなら add_table か import_ddl`],
  [/呼び出す画面「([^」]+)」がありません/, () => "designer__list_screens で画面の id を確かめ、get_process_flow で定義を読み、meta.screenId を直した完全な定義を update_process_flow の definition に渡す (呼び出す画面がないなら meta.screenId を消す)"],
  [/遷移先の画面「([^」]+)」がありません/, () => "designer__list_screens で画面の id を確かめ、update_step の patch で targetScreenId を直す"],
  [/結びつき先のテーブル「([^」]+)」がありません/, () => "designer__list_tables で正しいテーブルの id を確かめ、画面項目の binding.ref.tableId を直す。画面項目は designer__get_design_part { kind: \"screen\", id: \"<画面の id>\", path: \"/items/[id=<項目の id>]/binding\" } で読み、designer__patch_design で直す (返りの version を baseVersion に。apply: true で保存)"],
  [/結びつき先のカラム「([^」]+)」が、テーブル/, () => "designer__get_table でカラムの id・physicalName を確かめ、画面項目の binding.ref.columnId を直す (画面項目は designer__get_design_part { kind: \"screen\" } で読み、designer__patch_design で直す)"],
  [/外部キーの参照先のテーブル「([^」]+)」がありません/, () => "designer__list_tables で正しいテーブルの id を確かめ、get_table で定義を読み、constraints の referencedTableId を直した完全な定義を update_table の definition に渡す。参照先をまだ作らないなら、その制約に noConstraint: true"],
  [/外部キーの参照先のカラム「([^」]+)」が/, () => "designer__get_table で参照先のカラムの id を確かめ、get_table で定義を読み、referencedColumnIds を直した完全な定義を update_table の definition に渡す"],
  [/規約の[^「]+「(@conv\.[^」]+)」が、規約に定義されていません/, (m) => `designer__get_conventions (category・query で絞れる) で定義を確かめ、足すなら designer__update_convention_entries (1 件ずつ。既定は予行)。参照の綴りの誤りなら、式の ${m[1]} を直す`],
  [/工程の id「([^」]+)」が \d+ 回使われています/, (m) => `designer__list_steps で「${m[1]}」の工程を探し、update_step の patch で片方の id を別の id にする。jumpTo などでその工程を指している箇所があれば、合わせて直す`],
  [/道「[^」]*」の条件が空です/, () => "designer__get_step で分岐を確かめ、update_step で道の condition を書く。「上記以外」の道には条件は要らない (elseBranch に書く)。designer__analyze_branches で道の重なり・抜けも確かめる"],
  [/NG のときのレスポンス「([^」]+)」が|レスポンス「([^」]+)」が、このアクションの responses にありません/, () => "designer__get_process_flow でアクションの responses を確かめ、返したい応答を responses に足すか、responseId / ngResponseId を直す"],
  [/呼ぶ処理フロー「([^」]+)」がありません/, () => "designer__list_process_flows で処理フローの id を確かめ、画面項目のイベントの handlerFlowId を直す"],
  [/呼ぶアクション「([^」]+)」が、処理フロー/, () => "designer__get_process_flow でアクションの id を確かめ、イベントの handlerActionId を直す"],
  // スキーマの必須の項目: 設計の種類 (対象 section の頭) で、使う道具を変える (テーブルに update_step を案内しない。#1805)
  [/スキーマ: (?:「[^」]*」|全体)に、必須の項目「([^」]+)」がありません/, (m) => `${writeToolFor(m.section)}で「${m[1]}」を足す。保存前の確認は validate_design。形の正本は Resource harmony://schema/<種類>${/^処理フロー /.test(m.section) ? "。工程の種類ごとの必須の項目は docs/spec/process-flow-step-kinds.md" : ""}`],
  [/スキーマ: .*(決められた値と違います|決められた選択肢にありません|型が違います|定義にない項目)/, (m) => `選べる値・項目は Resource harmony://schema/<種類> と docs/spec/schema-index.json で確かめ、${writeToolFor(m.section)}で直す (validate_design で保存前に確かめられる)。スキーマに表せない業務なら、既存の項目か拡張 (extensions/) で表す (業務の設計のためにスキーマは変えない)`],
  [/JSON として読めません/, () => "designer__list_versions で保存前の版を探して designer__restore_version で戻すか、ファイルの JSON の誤りを直す", /(?:tables|process-flows|screens|sequences|views|view-definitions|business-flows|reports|page-layouts)\//],
  [/一覧 \(harmony\.json\) にありますが、ファイル/, () => "designer__repair_registry (一覧の食い違いを直す) を使う。ファイルが必要なら designer__restore_version で戻す"],
  [/カラム「([^」]+)」の (?:DECIMAL|NUMERIC) に(?:桁数|小数の桁数 \(scale\))がありません/, (m) => `designer__get_table で定義を読み、カラム「${m[1]}」に length (全体の桁数) と scale (小数の桁数) を足した完全な定義を update_table に渡す (率なら小数 4〜6 桁、金額なら通貨の小数の桁数)`],
  [/外部キーの列「([^」]+)」.*(?:型|長さ)が違います/, (m) => `designer__get_table で両方のテーブルを読み、外部キーの列「${m[1]}」の dataType・length・scale を参照先の列に合わせた完全な定義を update_table に渡す (参照先の側が誤りなら、参照先を直す)`],
  [/索引「([^」]+)」は、索引「[^」]+」と同じです/, (m) => `designer__get_table で定義を読み、indexes から「${m[1]}」を消した完全な定義を update_table に渡す`],
  [/の名前「([^」]+)」が \d+ 件にあります/, () => "かっこの中の id の設計を読み、役目の違いが分かる名前に変える (画面は update_screen、処理フローは update_process_flow の meta.name、テーブルは update_table の name)。同じものが 2 つあるなら、designer__find_references で使われ方を確かめて片方を消す"],
  [/(?:テーブル|カラム)の物理名「([^」]+)」が \d+ (?:件にあります|回使われています)/, () => "designer__get_table で定義を読み、physicalName を重ならない名前に変えた完全な定義を update_table に渡す (SQL でその名前を使っている処理フローは designer__search_design で探して合わせる)"],
  [/仮の (?:ID|物理名)「/, (m) => {
    const id = /仮の ID「([^」]+)」/.exec(m.input)?.[1];
    return [
      id ? `designer__rename_entity (既定は予行。確かめてから apply: true) で、仮の ID「${id}」を、名前の意味が分かる英語の ID に変える (参照も一緒に付け替わる)` : "",
      /仮の物理名「/.test(m.input) ? "designer__get_table で定義を読み、physicalName を英語の snake_case に変えた完全な定義を update_table に渡す" : "",
    ].filter(Boolean).join("。");
  }],
  [/画面項目の ID「([^」]+)」が \d+ 回使われています/, (m) => `片方の項目の ID を designer__rename_screen_item (screenId: "<画面の id>", oldId: "${m[1]}", newId: "<新しい ID>") で別の ID にする (同じ ID が 2 つあるときは、どちらを変えるかを designer__get_design_part { kind: "screen", path: "/items" } で確かめる)。その ID を指す処理フロー・レイアウトは designer__find_references で確かめる`],
  [/式に、式の言語にない関数「([^」(]+)\(」があります/, (m) => `designer__get_step で式を確かめ、update_step の patch で直す。SQL の関数なら DB アクセスの SQL の側で計算する (COALESCE(a, b) は SQL に書くか、式の側では、括弧で囲んで (@a != null ? @a : b) と書く)。業務の関数 (「${m[1]}」) を呼びたいなら、処理フローの context.catalogs.functions に宣言して @fn.${m[1]}(…) と書く。使える書き方は docs/spec/process-flow-expression-language.md`],
  [/式に、式の言語で書けない書き方「([^」]+)」があります/, (m) => `designer__get_step で式を確かめ、update_step の patch で、式の仕様 §5 (docs/spec/process-flow-expression-language.md) の中の書き方に直す。「${m[1]}」の直し方は、警告の文に書いてある (例: === は ==、スプレッドは項目を名前で並べたオブジェクト、new Date() は @fn.now() で、関数のカタログ context.catalogs.functions に now を宣言する)`],
  [/Claude に送られない推論パラメータ/, () => "AI の工程の parameters (か、使う modelEndpoints の defaults。プロジェクト共通は catalogs/external.json) から temperature / topP / topK を消す。考える量は effort (短い仕事は \"low\")、答えの長さは maxTokens (既定 16000。考える分も含む) で決める。工程は update_step で直す"],
  [/SQL の中に JavaScript の式/, () => "SQL の前に計算の工程 (compute) を足して値を作り (例: @inputs.items.map(i => i.accountId) を outputBinding で accountIds に)、SQL ではその変数を渡す (IN (@accountIds))。update_step / edit_steps で直す"],
  [/の入力「[^」]+」は、どの工程からも読まれていません/, () => "designer__get_process_flow でアクションの inputs を確かめ、要らない入力を消した完全な定義を update_process_flow に渡す。使うつもりの入力なら、工程の式・SQL で @inputs.<名前> として読む"],
  [/取引の中でだけ呼べる処理フロー「([^」]+)」\(transaction: "mandatory"\) を、取引の外から呼んでいます/, (m) => `designer__get_step で呼ぶ工程を確かめ、取引に入れたい工程なら transactionScope の steps の中へ移す (designer__edit_steps)。呼び元のアクション自体が呼び先「${m[1]}」と同じ取引の中でだけ呼ばれるなら、update_action の patch で transaction: "mandatory" を付ける。「${m[1]}」が単独でも呼べる処理なら、呼び先の transaction を外す`],
  [/取引の中で呼ぶ処理フロー「([^」]+)」が、外部システムを呼んでいます/, (m) => `designer__get_process_flow で「${m[1]}」の外部システムの工程を確かめ、取引の外 (transactionScope の onCommit の中) に出すか、応答を待たない外部呼び出し (fireAndForget: true) にする。取引の中で外部を呼ぶ意図があるなら、設計に補償 (onRollback) を書き、check_design の抑制 (理由つき) で人が確かめる`],
  [/応答の伏せ字|伏せる型|見る欄「|決まった型の組|伏せる範囲「/, () => "designer__get_step で外部システムの工程の responseRedaction (流しなら get_process_flow で応答の stream.relay.redaction) を確かめて直す (preset: \"secretLike\" か patterns に 1 つ以上の正規表現。scope は省くと行ごと、\"match\" なら値と鍵の形に当たった所だけを置き換える。fireAndForget の工程なら responseRedaction を消す)。形と意味は docs/spec/process-flow-external-system.md「応答の伏せ字」"],
  [/画面レイアウト \(業務部品\) が未作成です/, () => "designer__set_screen_layout で部品の木を作る (近い画面は designer__get_screen_layout で読む)"],
  // 画面の動きと結び (#1768。shared/src/analysis/screenBehavior.ts)
  [/に結ばれていますが、この画面から呼ぶ処理は、テーブル「([^」]+)」に書いていません/, (m) => `結びは宣言で、保存するのは押したときの処理 (docs/spec/screen-unified-editor.md 5.1)。designer__get_screen_layout で画面のイベントを確かめ、テーブル「${m[1]}」に追加・更新する処理フローのアクションを、保存のボタンのイベント (handlerFlowId・handlerActionId・argumentMapping) で呼ぶ。保存しない項目なら、結びを外すか、入出力 (direction) を表示にする`],
  [/の結び \([^)]*\) と、処理「([^」]+)」が書く列 \([^)]*\) が違います/, (m) => `処理フローの工程が正 (実際に書くのは工程)。designer__get_process_flow で「${m[1]}」の DB アクセスの SQL を確かめ、書く列が正しければ画面項目の binding.ref.columnId を直す (designer__set_screen_layout)。結びが正しければ、SQL の列を直す (update_step)`],
  [/は入力の項目ですが、(?:ビューの列|計算式|カタログ)に結ばれています/, () => "入力の値の出所と保存先にならない結び。保存する列があれば binding を tableColumn (テーブルの列) に、処理フローに渡すだけなら flowVariable か結びなしにする。表示だけの項目なら direction を out にする (designer__set_screen_layout)"],
  [/ボタン「[^」]+」の終わったら \([^)]*\) は使われません/, () => "処理フローの画面遷移が先に効く。designer__get_process_flow で最上位の画面遷移の工程を確かめ、行き先をボタンで決めるなら工程を消す (update_process_flow / edit_steps)。処理フローで決めるなら、ボタンの props.screenRef を外す (designer__set_screen_layout)"],
  [/の画面遷移が重なっています \(どちらも画面「|の道によって、移る画面が違います \(画面「/, () => "動きは壊れていない (処理フローの遷移を通った道ではそちら、通らなかった道ではボタンの終わったら)。意図どおりなら、design-check.json で理由つきで抑制する。行き先を 1 か所にしたいなら、ボタンの props.screenRef か処理フローの画面遷移の工程のどちらかを外す"],
  [/は、押したときの処理 \(処理フロー「[^」]*」\) と行き先の画面「[^」]*」の両方を持ちます/, () => "いまは「処理が成功して終わったあとに移る」と読む (docs/spec/screen-unified-editor.md 2.3.3)。そのままでよければ design-check.json で理由つきで抑制する。押す前に移したいなら、ボタンの項目のイベントを外す (designer__set_screen_layout)"],
];

/** 指摘の直し方 (なければ null) */
export function issueHint(issue: HintableIssue): string | null {
  for (const [re, f, sectionRe] of RULES) {
    // 機械向けの文 (detail) から引く。人向けの文を直しても、案内は外れない (#1785)
    const m = re.exec(issue.detail ?? issue.message);
    if (m && (!sectionRe || sectionRe.test(issue.section ?? ""))) return f(Object.assign(m, { section: issue.section ?? "" }));
  }
  return null;
}
