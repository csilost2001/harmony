// 業務フロー・設計の読み書き・点検・分析・書き出し の MCP tool の定義。tools.ts が大きいので、分野ごとに分けた (#1611)。tools.ts が、もとの順序のまま `...designTools,` で展開する。処理は handlers/ の同じ分野のファイル
export const designTools = [
  // ── 業務フロー (スイムレーン) ──

  {
    name: "designer__list_designs",
    description: "シーケンス図 (sequence)・DB ビュー (view)・ビュー定義 (viewDefinition)・汎用定義 (genericDefinition。メッセージ・ドメイン型・状態遷移・初期データ・見た目の決めごとなど 23 種) の一覧。kind で種類を選ぶ。genericDefinition は definitionKind で絞れる (省略すると全種)。",
    inputSchema: {
      type: "object" as const,
      properties: {
        kind: { type: "string", enum: ["sequence", "view", "viewDefinition", "genericDefinition"], description: "設計の種類" },
        definitionKind: { type: "string", description: "genericDefinition のときの種類 (message / domain-type / constants / options など)" },
        limit: { type: "number", description: "件数の上限 (既定 200、最大 1000)" },
        offset: { type: "number", description: "読み飛ばす件数 (既定 0)" },
      },
      required: ["kind"],
    },
  },
  {
    name: "designer__get_design",
    description: "シーケンス図・DB ビュー・ビュー定義・汎用定義の 1 件の原本を読む。sequence / view / viewDefinition は id、genericDefinition は definitionKind + name。",
    inputSchema: {
      type: "object" as const,
      properties: {
        kind: { type: "string", enum: ["sequence", "view", "viewDefinition", "genericDefinition"] },
        id: { type: "string", description: "sequence / view / viewDefinition の id" },
        definitionKind: { type: "string", description: "genericDefinition の種類" },
        name: { type: "string", description: "genericDefinition の名前" },
      },
      required: ["kind"],
    },
  },
  {
    name: "designer__save_design",
    description: "シーケンス図・DB ビュー・ビュー定義・汎用定義を保存する (なければ作り、あれば置き換える)。途中でも保存できる。保存後は designer__check_design で確かめる。形は schemas/v3 (harmony://schema/sequence など) と docs/spec/generic-definition-layer.md。",
    inputSchema: {
      type: "object" as const,
      properties: {
        kind: { type: "string", enum: ["sequence", "view", "viewDefinition", "genericDefinition"] },
        id: { type: "string", description: "sequence / view / viewDefinition の id" },
        definitionKind: { type: "string", description: "genericDefinition の種類" },
        name: { type: "string", description: "genericDefinition の名前 (省略時は design.name)" },
        design: { type: "object", description: "設計の本体 (JSON)" },
      },
      required: ["kind", "design"],
    },
  },
  {
    name: "designer__delete_design",
    description: "シーケンス図・DB ビュー・ビュー定義・汎用定義を削除する。",
    inputSchema: {
      type: "object" as const,
      properties: {
        kind: { type: "string", enum: ["sequence", "view", "viewDefinition", "genericDefinition"] },
        id: { type: "string" },
        definitionKind: { type: "string" },
        name: { type: "string" },
      },
      required: ["kind"],
    },
  },
  {
    name: "designer__get_conventions",
    description: "規約 (conventions.json: ロール・権限・上限値・正規表現・DB 規約・メッセージなど) を読む。引数なしは全体 (大きいとき (4 万文字超) は区分ごとの件数だけ)。category・keyPrefix・query・keysOnly・limit・offset を付けると、1 件ずつの一覧 ({ category, key, value }) を区切って返す。既存のメッセージを探して使い回すときは query (文の一部)。",
    inputSchema: {
      type: "object" as const,
      properties: {
        category: { type: "string", description: "区分 (msg / regex / limit / scope / currency / tax / auth / role / permission / db / numbering / tx / externalOutcomeDefaults / fieldKeys、と拡張の区分)" },
        keyPrefix: { type: "string", description: "キーの前方一致 (例: flow-1c80aa60-)" },
        query: { type: "string", description: "キーか値の文の一部 (大文字小文字は区別しない。空白で区切ると AND)。例: 在庫 不足" },
        keysOnly: { type: "boolean", description: "true で値を省き、区分とキーだけを返す (既定の件数 500)" },
        limit: { type: "number", description: "件数の上限 (既定 100。keysOnly のとき 500。最大 1000)" },
        offset: { type: "number", description: "開始位置 (既定 0)。続きは hasMore を見て offset を進める" },
        full: { type: "boolean", description: "引数なしで大きいときも全体を返す (AI クライアントの結果の上限を超えることがある)" },
      },
      required: [],
    },
  },
  {
    name: "designer__update_convention_entries",
    description: "規約を 1 件ずつ追加・変更 (op: set。値は全体置換) ・削除 (op: remove) する。まとめて渡せる (500 件まで)。値は区分ごとに規約のスキーマで検査し、1 件でも違反か消すものが無いと、何も書かない。既定は予行 (変わる所と前後の値を返す)。apply: true で書く。全体の置き換え (save_conventions) を使わずに直せる。",
    inputSchema: {
      type: "object" as const,
      properties: {
        entries: {
          type: "array",
          description: "変更の一覧。順に当てる (同じキーを 2 度指定すると、あとのものが勝つ)",
          items: {
            type: "object",
            properties: {
              op: { type: "string", enum: ["set", "remove"], description: "set (追加・変更。既定) か remove (削除)" },
              category: { type: "string", description: "区分 (msg / regex / limit など。拡張の区分は規約にすでにあるものだけ)" },
              key: { type: "string", description: "キー (例: stockShortage)" },
              value: { description: "値 (set のとき必須)。例: msg なら { template: \"{name} の在庫が不足しています\", params: [\"name\"] }。形は harmony://schema/conventions" },
            },
            required: ["category", "key"],
          },
        },
        apply: { type: "boolean", description: "true で書く。既定は予行 (何も書かない)" },
      },
      required: ["entries"],
    },
  },
  {
    name: "designer__save_conventions",
    description: "規約 (conventions.json) を全体として置き換える。先に designer__get_conventions で読み、直した全体を渡す。形は harmony://schema/conventions。",
    inputSchema: { type: "object" as const, properties: { conventions: { type: "object", description: "規約の全体 (JSON)" } }, required: ["conventions"] },
  },
  {
    name: "designer__import_ddl",
    description: "DDL (CREATE TABLE。pg_dump -s / mysqldump --no-data の出力でもよい) から、テーブル定義を作る。既定は予行 (何が作られるか・読み飛ばしたもの・注意を返す)。apply: true で保存。同じ id のテーブルは overwrite: true のときだけ置き換える。",
    inputSchema: {
      type: "object" as const,
      properties: { sql: { type: "string", description: "512 KiB まで" }, apply: { type: "boolean", description: "true で保存 (既定は予行)" }, overwrite: { type: "boolean", description: "同じ id のテーブルを丸ごと置き換える" }, ids: { type: ["array", "string"], items: { type: "string" }, description: "取り込むテーブルの id (省略時は全部。500 件を超えるときに絞る)" } },
      required: ["sql"],
    },
  },
  {
    name: "designer__import_openapi",
    description: "OpenAPI (3.x / swagger 2) の文書から、処理フローの雛形 (操作ごとに 1 本。HTTP の経路・入力・出力・応答だけ。工程は空) を作る。既定は予行。apply: true で保存。同じ id は overwrite: true のときだけ置き換える。",
    inputSchema: {
      type: "object" as const,
      properties: { spec: { type: "object", description: "OpenAPI 文書 (JSON)" }, apply: { type: "boolean" }, overwrite: { type: "boolean", description: "同じ id の処理フローを丸ごと置き換える" }, ids: { type: ["array", "string"], items: { type: "string" }, description: "取り込む処理フローの id (省略時は全部)" } },
      required: ["spec"],
    },
  },
  {
    name: "designer__get_tech_stack",
    description: "技術スタック (harmony.json の techStack: 画面デザイナ・backend・データベースなど。コード生成の指針) を読む。",
    inputSchema: { type: "object" as const, properties: {}, required: [] },
  },
  {
    name: "designer__save_tech_stack",
    description: "技術スタック (harmony.json の techStack) を全体として置き換える。先に designer__get_tech_stack で読み、直した全体を渡す。",
    inputSchema: { type: "object" as const, properties: { techStack: { type: "object", description: "技術スタックの全体 (JSON)" } }, required: ["techStack"] },
  },
  {
    name: "designer__search_design",
    description: "設計全体の本文検索 (説明・項目・SQL・条件・メッセージなど。画面の検索と同じ)。名前・id で探すのは list_* 。query は 2 文字以上、空白で AND。規約 (@conv のメッセージ・正規表現など) は対象外で、designer__get_conventions の query で探す。",
    inputSchema: {
      type: "object" as const,
      properties: { query: { type: "string" }, limit: { type: "number", description: "件数の上限 (既定 30、最大 100)" } },
      required: ["query"],
    },
  },
  {
    name: "designer__list_steps",
    description: "処理フローの工程の一覧 (番号・id・種類・要点・対象・備考)。丸ごと読まずに構造をつかむ。actionId で 1 アクションに絞る。中身は designer__get_step。",
    inputSchema: {
      type: "object" as const,
      properties: { processFlowId: { type: "string" }, actionId: { type: "string" }, limit: { type: "number", description: "アクションごとの行数の上限 (既定 300、最大 1000)" }, offset: { type: "number" } },
      required: ["processFlowId"],
    },
  },
  {
    name: "designer__get_step",
    description: "処理フローの 1 工程の原本 (入れ子の中も)。親の経路 (どの分岐の道・繰り返しの中か) と、実行条件 (runIf) の言葉つき。stepId は designer__list_steps で。",
    inputSchema: {
      type: "object" as const,
      properties: { processFlowId: { type: "string" }, stepId: { type: "string" }, actionId: { type: "string" } },
      required: ["processFlowId", "stepId"],
    },
  },
  {
    name: "designer__get_flow_story",
    description: "処理フローを「流れ」の文章 (Markdown) で返す。条件は言葉 (『顧客がいない のとき』)、工程は番号つきの入れ子。画面の「流れ」表示・設計書と同じ読み方。人に説明する・全体を短くつかむときに使う。",
    inputSchema: {
      type: "object" as const,
      properties: { processFlowId: { type: "string" }, actionId: { type: "string" } },
      required: ["processFlowId"],
    },
  },
  {
    name: "designer__analyze_branches",
    description: "処理フローの分岐の判定表 (条件 × 道の ○ × －) と指摘 (隠れる道・同時に成り立つ道・どの道にも入らない組み合わせ)。分岐は上から順に、最初に成り立った道だけを実行する。stepId で 1 つの分岐に絞る。",
    inputSchema: {
      type: "object" as const,
      properties: { processFlowId: { type: "string" }, actionId: { type: "string" }, stepId: { type: "string", description: "分岐の工程の id" } },
      required: ["processFlowId"],
    },
  },
  {
    name: "designer__validate_design",
    description: "保存せずに、JSON がスキーマ・検証に合うかを確かめる (processFlow / screen / table はスキーマ、report / businessFlow は検証)。作ってから保存する前の確認に使う。",
    inputSchema: {
      type: "object" as const,
      properties: { kind: { type: "string", enum: ["processFlow", "screen", "table", "report", "businessFlow"] }, design: { type: "object", description: "確かめたい設計 (JSON)" } },
      required: ["kind", "design"],
    },
  },
  {
    name: "designer__get_changes_since",
    description: "ある時刻より後に変わった設計ファイルの一覧 (種類・id・更新時刻)。人が画面で直した分を知るときに使う。since は ISO の日時 (省略すると直近 24 時間)。",
    inputSchema: { type: "object" as const, properties: { since: { type: "string", description: "例: 2026-10-24T09:00:00+09:00" } }, required: [] },
  },
  {
    name: "designer__edit_steps",
    description: "処理フローの工程を、複数まとめて編集する (追加・更新・削除・移動・入れ子の移動)。edits を先頭から順に適用し、全部成功するか、何も保存しないかのどちらか。既定は予行 (apply: true で保存)。保存済みのファイルだけが対象 (画面で開いている処理フローは断る。その場合は add_step / update_step など)。1 回 100 件まで。",
    inputSchema: {
      type: "object" as const,
      properties: {
        processFlowId: { type: "string" },
        edits: {
          type: "array",
          description: "編集の並び。op = add { actionId, kind, description?, detail?, id?, position?, parentStepId? } / update { stepId, patch } / remove { stepId } / move { stepId, newIndex } / nest { stepId, direction: indent|outdent }。update・remove・move・nest は actionId を任意で受ける (工程の id が複数のアクションで重複しているときは必須)。add の id を指定すると、後ろの編集がその工程を指せる",
          items: { type: "object", properties: { op: { type: "string", enum: ["add", "update", "remove", "move", "nest"] } }, required: ["op"] },
        },
        apply: { type: "boolean", description: "true で保存 (既定は予行)" },
      },
      required: ["processFlowId", "edits"],
    },
  },
  {
    name: "designer__get_tool_guide",
    description: "tool 1 つの詳細 (完全な説明・引数・注釈・入っているプロファイル) を返す。name を省略すると tool の名前の一覧。接続の URL に ?detail=brief を付けると、tools/list の説明が短くなるので、詳しく知りたい tool だけここで引く。",
    inputSchema: { type: "object" as const, properties: { name: { type: "string", description: "tool の名前 (designer__ は省略できる)" } }, required: [] },
  },
  {
    name: "designer__walk_flow",
    description: "処理フローを、開始から順に机上で辿る (条件は評価しない)。分岐・繰り返しで、人 (AI) が選ぶ道を choices に並べて渡すと、通る工程と、そこまでに定義された変数を返す。choices が足りなければ、そこで止まり、選べる道 (awaiting.choices) を返す。選び方は、番号 (1 始まり)・選択肢の id (b0 / else / enter / skip / again / exit)・ラベルの先頭 (A)。処理が意図どおりに進むかを、書いた直後に確かめる。",
    inputSchema: {
      type: "object" as const,
      properties: {
        processFlowId: { type: "string" },
        actionId: { type: "string", description: "アクションが複数あるときは必須" },
        choices: { type: "array", items: { type: ["string", "number"] }, description: "分岐・繰り返しで選ぶ道を、通る順に (500 件まで)" },
      },
      required: ["processFlowId"],
    },
  },
  {
    name: "designer__report_confusion",
    description: "資料・スキーマ・tool の説明で詰まった点を残す (次の改善に使う)。作業を止めずに、短く書く。例: topic「edit_steps の add の detail の書き方が分からない」tool「edit_steps」。ワークスペースの .harmony-ops/ai-feedback.json に残り、git には載らない。利用者は npm run ai:feedback で集計する。秘密 (トークン・パスワード・顧客の個人情報) は書かない。",
    inputSchema: {
      type: "object" as const,
      properties: {
        topic: { type: "string", description: "何で詰まったか (200 文字まで)" },
        detail: { type: "string", description: "どう詰まったか・試したこと (2000 文字まで)" },
        tool: { type: "string", description: "関係する tool の名前" },
        doc: { type: "string", description: "関係する資料 (harmony://… か、ファイルのパス)" },
        expected: { type: "string", description: "本当はどうなっていてほしかったか" },
      },
      required: ["topic"],
    },
  },
  {
    name: "designer__get_design_document",
    description: "設計書 (画面の「設計書」と同じ内容) の目次と、章ごとの本文。chapter を省略すると目次と要確認の件数、chapter に目次の id を渡すと、その章を読みやすい文章 (format: text) か HTML で返す。設計全体をまとめて読むより、必要な章だけ読む。",
    inputSchema: {
      type: "object" as const,
      properties: { chapter: { type: "string", description: "目次の id (例: screens / screen-cart)" }, format: { type: "string", enum: ["text", "html"], description: "既定は text" } },
      required: [],
    },
  },
  {
    name: "designer__get_generation_brief",
    description: "コードを生成する前に集める情報を、1 つの文書 (Markdown) にまとめる。処理フロー (processFlowId) なら: 何を作るか・技術スタック・処理の流れ (言葉)・使うテーブル (カラム)・規約の参照 (@conv.*)・呼び出す画面の項目・テスト観点・記録の呼び方。画面 (screenId) なら: 項目の制約・呼ぶ処理フロー・遷移・テスト観点。生成の手順は Prompt generate-code。",
    inputSchema: {
      type: "object" as const,
      properties: { processFlowId: { type: "string" }, screenId: { type: "string" } },
      required: [],
    },
  },
  {
    name: "designer__check_test_coverage",
    description: "生成したテストが、テスト観点表 (designer__get_test_viewpoints) の何 % を覆うかを数える。record_generation で記録された生成物のうち、パスに test / spec を含むものの本文に、観点の ID が書かれているかで見る。観点ごとの覆い方・覆っていない観点を返す。screenIds / flowIds で対象を絞れる (一方だけ指定したら、もう一方は対象にしない)。",
    inputSchema: {
      type: "object" as const,
      properties: { screenIds: { type: ["array", "string"], items: { type: "string" } }, flowIds: { type: ["array", "string"], items: { type: "string" } } },
      required: [],
    },
  },
  {
    name: "designer__compare_workspaces",
    description: "いまのワークスペースと、登録済みの別のワークスペース (id またはパス。designer__workspace_list) を、種類ごとに id で比べる (片方だけにあるもの・両方にあるものの数)。",
    inputSchema: { type: "object" as const, properties: { other: { type: "string", description: "比べる相手のワークスペースの id またはパス" } }, required: ["other"] },
  },
  {
    name: "designer__get_project_context",
    description:
      "いま開いているワークスペースの設計全体の要約を返します。接続して最初に 1 回呼ぶと、種類ごとの一覧 tool を何度も呼ばずに全体をつかめます: ワークスペースの名前・技術スタック・各設計 (画面 / 処理フロー / テーブル / 業務フロー / 帳票) の id と名前と件数・規約の数・未解決のマーカー (人から AI への指示・質問)・設計の点検の件数 (check。error / warning が 0 でなければ check_design で直す)・直近 24 時間に変わった設計 (recentChanges)・次に使う tool と資料。" +
      "中身 (工程・カラム) は載せません。読むには get_process_flow / get_table などを使ってください。資料は Resources (harmony://docs/ai-index) にあります。",
    inputSchema: {
      type: "object" as const,
      properties: { limit: { type: "number", description: "種類ごとに載せる設計の数の上限 (既定 60、最大 500)。超えた分は total で件数だけ分かる" } },
      required: [],
    },
  },
  {
    name: "designer__check_design",
    description:
      "設計全体の要確認事項 (抜け・矛盾・スキーマ違反) を検査します (画面の「設計の分析」・`npm run check:design` と同じ)。設計を直したら、報告の前に呼び、ok: true (error / warning 0 件) まで直してください。" +
      "返り: summary・ok (合計)、howToOpen (1 件ずつ見る引数)、kinds (検査の種類ごと: 件数・深刻さ・入った版 since・代表・直し方 howTo・まとめて直す bulk。増えた検査を先に、多い順)。" +
      "1 件ずつの issues は kind / designId で絞ったとき・all: true・20 件以下のときだけ (エラーは errors に先頭 5 件を必ず)。指摘は message (人向け)・detail (機械向け)・location (欄の道・位置・ID)・kind・hint・repeat (重なった数) を持つ。仕様: docs/spec/design-check.md",
    inputSchema: {
      type: "object" as const,
      properties: {
        includeInfo: { type: "boolean", description: "情報 (info) の項目も含める (既定は含めない)" },
        kind: { type: ["array", "string"], items: { type: "string" }, description: "種類で絞って 1 件ずつ返す (kinds[].kind。1 つなら文字列でもよい)" },
        designId: { type: ["array", "string"], items: { type: "string" }, description: "設計の id (指摘の ref.id) で絞って 1 件ずつ返す" },
        since: { type: "string", description: "YYYY-MM-DD。この日より後に入った種類を「増えた検査」として先に分ける (版を上げる前の日を渡す。省くと、いちばん新しい版の種類)" },
        all: { type: "boolean", description: "1 件ずつを全部返す (大きくなる)" },
      },
      required: [],
    },
  },
  {
    name: "designer__record_generation",
    description:
      "コードを生成したあとに、「どの設計から、どのファイルを作ったか」を記録します。以後、設計が変わると「再生成が必要」、生成物が書き換えられると「生成物が変わった」と検出できます (designer__check_generation_drift)。" +
      "path は、base (既定はワークスペース。/generate-code の既定の出力先 .tmp/generated-code/ なら generated-code) からの相対パス (その中のファイルだけ)。sources は、元にした設計 (kind: screen / table / processFlow / businessFlow / report / sequence / view / viewDefinition と id)。" +
      "コードを生成・再生成したら、必ずこの tool で記録してください。同じ生成物の記録は、その場で置き換えます (中身が前と同じなら、記録した時刻も変えず、書きません)。仕様: docs/spec/integration-ops.md",
    inputSchema: {
      type: "object" as const,
      properties: {
        outputs: {
          type: "array",
          description: "生成したファイルの一覧 (500 まで)",
          items: {
            type: "object",
            properties: {
              path: { type: "string", description: "base からの相対パス (例: orders/order.service.ts)" },
              base: { type: "string", enum: ["workspace", "generated-code"], description: "path の基準。workspace = ワークスペース (既定)、generated-code = 本体の .tmp/generated-code/ (/generate-code の既定の出力先)" },
              sources: { type: "array", items: { type: "object", properties: { kind: { type: "string" }, id: { type: "string" } }, required: ["kind", "id"] }, description: "元にした設計" },
              generator: { type: "string", description: "生成の道具・skill (例: generate-code)" },
              note: { type: "string" },
            },
            required: ["path", "sources"],
          },
        },
      },
      required: ["outputs"],
    },
  },
  {
    name: "designer__check_generation_drift",
    description:
      "記録した生成物 (designer__record_generation) と、いまの設計・ファイルを突き合わせます。state: current (最新) / design-changed (設計が変わった: 再生成が必要) / output-changed (生成物が書き換えられた) / both-changed (両方が変わった: どちらを正とするか確認) / output-missing (生成物がない)。",
    inputSchema: { type: "object" as const, properties: {}, required: [] },
  },
  {
    name: "designer__get_regeneration_diff",
    description:
      "記録した生成のときの設計と、いまの設計の差 (変更・追加・削除された項目の場所と前後の値) を返します。設計が変わったファイルだけ、変わった箇所に絞って再生成するときに使います。",
    inputSchema: { type: "object" as const, properties: { path: { type: "string", description: "生成物のパス。省略すると、設計が変わったすべての生成物" } }, required: [] },
  },
  {
    name: "designer__add_review_findings",
    description:
      "設計のレビューで見つけた指摘を、設計の箇所に紐づくレビューコメントとして残します (人はレビューコメントの画面・各設計で見て、解決済みにします)。" +
      "kind / id は設計の種類と id、path は設計の中の箇所 (例: `columns[2]` `actions[0].steps`)。severity: error / warning / info。同じ内容の未解決の指摘が既にあれば、重ねません。",
    inputSchema: {
      type: "object" as const,
      properties: {
        findings: {
          type: "array",
          description: "指摘の一覧 (50 まで)",
          items: {
            type: "object",
            properties: { kind: { type: "string" }, id: { type: "string" }, path: { type: "string" }, message: { type: "string" }, severity: { type: "string", enum: ["error", "warning", "info"] } },
            required: ["kind", "id", "message"],
          },
        },
      },
      required: ["findings"],
    },
  },
  {
    name: "designer__list_review_comments",
    description: "レビューコメントのスレッドの一覧を返します (未解決のものが既定)。AI が指摘に対応するとき、対象の設計と箇所・内容を確認するのに使います。",
    inputSchema: {
      type: "object" as const,
      properties: { status: { type: "string", enum: ["open", "resolved", "all"], description: "既定は open" }, kind: { type: "string" }, id: { type: "string" } },
      required: [],
    },
  },
  {
    name: "designer__list_versions",
    description:
      "設計 1 件の保存前の版の一覧 (新しい順、最大 20 件) を返します。保存・AI の書き込みのたびに上書き直前の内容が、設計を消すたびに消す直前の内容が (deleted: true)、自動で残ります。" +
      "誤って消した・壊した設計を戻す前の確認に使います。返りの exists は、その設計がいまあるか。" +
      "対応: table / process-flow / view / view-definition / sequence / business-flow / report / page-layout / screen (画面) / generic-definition (汎用定義) / convention (規約) / tech-stack (技術スタック) / layout-component (独自部品) / screen-flow (画面フローの位置) / er-layout (ER 図の配置) / extension (拡張)。" +
      "消す道具と戻す道具の一覧: harmony://docs/spec/mcp-design-access の「設計を消す道具と戻す道具」。仕様: docs/spec/file-backup.md",
    inputSchema: {
      type: "object" as const,
      properties: {
        resourceType: { type: "string", enum: ["table", "process-flow", "view", "view-definition", "sequence", "business-flow", "report", "page-layout", "screen", "generic-definition", "convention", "tech-stack", "layout-component", "screen-flow", "er-layout", "extension"], description: "設計の種類" },
        id: { type: "string", description: "設計の ID。generic-definition は「種類/名前」(例: message/stock-shortage)、extension は拡張の種別 (steps / fieldTypes / triggers / dbOperations / responseTypes)、layout-component は部品の id。convention は省くと規約の全体、「区分/キー」(例: msg/stockShortage) で規約 1 件。tech-stack・screen-flow は 1 つしかないので省ける" },
      },
      required: ["resourceType"],
    },
  },
  {
    name: "designer__restore_version",
    description:
      "designer__list_versions の版を、設計に書き戻します。消した設計は、消す直前の内容に戻り、一覧の登録と並び (画面は遷移と画面フローの位置も) が元に戻ります。" +
      "戻し先がいまもあるときは、いまの内容を置き換えるので、確かめてから overwrite: true を付けます (無いと書かずに、違う所を挙げて断る)。いまの内容も版として残るので、取り消せます (もう一度この tool で戻す)。" +
      "拡張は entry で、消した 1 件だけを、いまのファイルへ戻せます (消したあとのほかの変更を残す)。" +
      "ほかの人・AI が編集中の設計には書き戻せません。戻したあとは designer__check_design で参照の食い違いを確かめます。",
    inputSchema: {
      type: "object" as const,
      properties: {
        resourceType: { type: "string", enum: ["table", "process-flow", "view", "view-definition", "sequence", "business-flow", "report", "page-layout", "screen", "generic-definition", "convention", "tech-stack", "layout-component", "screen-flow", "er-layout", "extension"], description: "設計の種類" },
        id: { type: "string", description: "設計の ID。generic-definition は「種類/名前」(例: message/stock-shortage)、extension は拡張の種別 (steps / fieldTypes / triggers / dbOperations / responseTypes)、layout-component は部品の id。convention は省くと規約の全体、「区分/キー」(例: msg/stockShortage) で規約 1 件。tech-stack・screen-flow は 1 つしかないので省ける" },
        versionId: { type: "string", description: "designer__list_versions の versions[].id" },
        overwrite: { type: "boolean", description: "true で、いまもある設計を版の内容で置き換える (いまの内容と版を確かめてから)" },
        entry: { type: "string", description: "extension のとき: 消した 1 件だけを、いまのファイルへ戻す (工程・応答の型はキー、項目の型は kind、きっかけ・DB 操作は value)。消したあとの返りの restore.args に入る。省くとファイル全体を版に戻す (overwrite: true が要る)" },
      },
      required: ["resourceType", "versionId"],
    },
  },
  {
    name: "designer__repair_registry",
    description:
      "ワークスペースの目次 (harmony.json) とファイルの食い違いを直します: ファイルはあるが一覧に載っていない設計を一覧に足し、一覧にあるがファイルが無い項目を外し、harmony.json の最上位にある旧形式の項目 (tables / updatedAt など。v3 のスキーマに無く、画面がワークスペースを開けなくなる) を取り除きます。一覧にあるテーブルの要約 (名前・物理名・カテゴリ・カラム数) が、テーブルのファイルと食い違っていれば、ファイルに合わせて直します。" +
      "既定は予行 (書かずに、足す・外す・直す設計だけを返す)。実行するには apply: true を付けます。",
    inputSchema: {
      type: "object" as const,
      properties: { apply: { type: "boolean", description: "true で実際に書く (既定は予行)" } },
      required: [],
    },
  },
  {
    name: "designer__persist_uuids",
    description:
      "uuid がファイルに保存されていない設計に、読み出しで補っている値 (種類と id から決めた値) を書いて固定します。" +
      "既定は予行 (書かずに、対象のファイルだけを返す)。実行するには apply: true を付けます。",
    inputSchema: {
      type: "object" as const,
      properties: { apply: { type: "boolean", description: "true で実際に書く (既定は予行)" } },
      required: [],
    },
  },
  {
    name: "designer__migrate_schema",
    description:
      "設計データを、最新のスキーマの版へ移行します (スキーマの版が上がったあとに使う)。既定は予行 (書かずに、書き換わるファイルと変わる項目を返す)。実行するには apply: true を付けます。" +
      "書き換える前の内容は世代として残ります。編集中のセッションがあるときは実行できません。移行が不要なら、その旨を返します。",
    inputSchema: {
      type: "object" as const,
      properties: { apply: { type: "boolean", description: "true で実際に書く (既定は予行)" } },
      required: [],
    },
  },
  {
    name: "designer__format_design_files",
    description:
      "いまの設計のファイル (harmony.json とデータフォルダの JSON) を、共通の書き方 (欄はスキーマの並び・字下げ 2・最後に改行) に 1 回でそろえます。既定は予行 (書かずに、そろえるファイルの数と名前を返す)。書くには apply: true を付けます。" +
      "そろえるのは欄の並びと書き方だけで、配列の並び・名前が自由な表の並び・文字列と数の値は変えません。読んで書き直すと意味が変わるファイル (重なった欄・1.0 のように書き方が変わる数) は書かずに理由を返します。" +
      "ふだんの保存は中身を直したファイルだけをそろえるので、並びの差分を中身の差分と分けてコミットしたいときに使います。書き換える前の内容は世代として残ります。編集中のセッションがあるときは apply できません。",
    inputSchema: {
      type: "object" as const,
      properties: { apply: { type: "boolean", description: "true で実際に書く (既定は予行)" } },
      required: [],
    },
  },
  {
    name: "designer__fix_order_overlaps",
    description:
      "1 件 1 ファイルの形 (規約・設計の一覧・独自部品・画面の遷移・図の配置・運用の記録など) で、同じ範囲の中の並びの番号 (order) の重なりだけを直します (枝を合わせると、別々に足した 2 件が同じ order になることがある)。" +
      "既定は予行 (書かずに、重なった件と、直す order の前後を返す)。書くには apply: true を付けます。直すのは重なった件の order の値だけで (前後の order の間の空きに振る)、いまの読み方での並びの前後は変わらず、ほかのファイルは 1 バイトも変えません。前後のどちらにも空きが無いときだけ、後ろの件も空くまでずらし、その件を返りの fixes に shifted: true で示します (予行で確かめられます)。" +
      "ふだんの保存は重なりを直さないので、重なりの直しを、ほかの変更と分けてコミットしたいときに使います。重なりは設計の点検 (designer__check_design) が警告で知らせます。編集中のセッションがあるときは apply できません。",
    inputSchema: {
      type: "object" as const,
      properties: { apply: { type: "boolean", description: "true で実際に書く (既定は予行)" } },
      required: [],
    },
  },
  {
    name: "designer__migrate_storage",
    description:
      "ワークスペースの保存の形 (設計のファイルの分け方) を、種類を選んでまとめて移します。既定は予行 (書かずに、書く・作るファイル、一覧とファイルで違う値、移せない理由を返す)。実行するには apply: true を付けます。" +
      "種類: entity-lists (harmony.json に設計の一覧を持たず、各設計のファイルの order で並べる形。枝を分けて別々の設計を足す・直す・消す・並べ替えても harmony.json がぶつからない)・layout-components (独自部品を 1 件 1 ファイル)・conventions (規約を 1 件 1 ファイル conventions/<区分>/<キー>.json。別々の規約を足す・直しても catalog.json がぶつからない。@conv の参照は変わらない)・" +
      "screen-transitions (画面の遷移を 1 本 1 ファイル screen-transitions/<遷移の id>.json)・screen-flow-positions (画面フローの配置を 1 つ 1 ファイル screen-flow-positions/positions/・transitions/)・er-layout (ER 図の配置を 1 つ 1 ファイル er-layout/positions/・logical-relations/。別々の箱を動かす・遷移を足しても 1 つのファイルでぶつからない)・" +
      "approvals・review-comments・generation (運用の記録の承認・レビューのコメント・生成の記録を 1 件 1 ファイル。まとめの名前 ops-records)・design-check (点検の抑制・独自ルールを 1 件 1 ファイル design-check/suppressions/・rules/)・" +
      "extension-steps・extension-field-types・extension-triggers・extension-db-operations・extension-response-types (拡張を 1 件 1 ファイル extension-entries/<種類>/<名前>.json。まとめの名前 extensions)。" +
      "only を省くと全部の種類を移す (to: \"single\" で省くと、もう新しい形の独自部品なども前の形に戻る。1 つだけなら only: [\"conventions\"] のように選ぶ)。" +
      "返りは種類ごとの件数・番号が変わる数・違う値・移せない理由と、ファイルの名前は先頭の数件だけ (数は fileCounts)。全部の名前は listFiles: true。" +
      "to: \"split\" で新しい形へ、to: \"single\" で前の形へ戻します (前の版の Harmony と並べて使う間など)。行って戻すと中身は同じです。どこで止まっても設計を失いません。" +
      "移すあいだ、同じワークスペースへのほかの書き込みは、移し終わるまで待ちます。編集中のセッションがあるときは apply できません。仕様: docs/spec/entity-lists-from-files.md・docs/spec/conventions-storage.md・docs/spec/diagram-layout-storage.md・docs/spec/records-storage.md",
    inputSchema: {
      type: "object" as const,
      properties: {
        to: { type: "string", enum: ["split", "single"], description: "移す先の形。split = 新しい形 / single = 前の形" },
        only: {
          type: "array",
          items: {
            type: "string",
            enum: [
              "entity-lists", "layout-components", "conventions", "screen-transitions", "screen-flow-positions", "er-layout",
              "approvals", "review-comments", "generation", "design-check",
              "extension-steps", "extension-field-types", "extension-triggers", "extension-db-operations", "extension-response-types",
              "ops-records", "extensions",
            ],
          },
          description: "移す種類 (省略すると全部)。ops-records・extensions はまとめの名前",
        },
        apply: { type: "boolean", description: "true で実際に書く (既定は予行)" },
        listFiles: { type: "boolean", description: "true で、書く・作る・消すファイルの名前を全部返す (既定は種類ごとに先頭の数件と数だけ)" },
      },
      required: ["to"],
    },
  },
  {
    name: "designer__find_references",
    description:
      "ある設計 (画面・テーブル・処理フロー・シーケンス・ビュー・ビュー定義・ページレイアウト) を参照している設計の一覧 (参照元) を返します。" +
      "ID の改名・削除の前の影響確認や、「これは誰が使っているか」を辿るときに使います。業務フロー・帳票・画面フロー (遷移) からの参照も含みます。",
    inputSchema: {
      type: "object" as const,
      properties: {
        entityType: { type: "string", enum: ["screen", "table", "processFlow", "sequence", "view", "viewDefinition", "pageLayout"], description: "調べる設計の種類" },
        id: { type: "string", description: "調べる設計の ID (kebab-case)" },
      },
      required: ["entityType", "id"],
    },
  },
  {
    name: "designer__rename_entity",
    description:
      "設計の ID を改名します (画面・テーブル・処理フロー・シーケンス・ビュー・ビュー定義・ページレイアウト・業務フロー・帳票・汎用定義)。ファイル名と、業務フロー・帳票・画面フロー・他の設計からの参照を、まとめて書き換えます。" +
      "汎用定義は名前を変え、式の参照 (@const.<名前> など) と道の参照 (generic-definitions/<種類>/<名前>) も付け替えます (definitionKind と名前、または oldId を「種類/名前」で指定。DB の関数 db-function は変えません)。名前と同じ文字列が式でも道でもない欄にあるときは、書き換えずに予行の unconfirmedRefs に出します (includeExactMatches: true で一緒に替える)。" +
      "既定は予行 (apply を付けない) で、影響するファイル・参照元と、止める理由 (ID の重複・編集中のセッション等) を返します。内容を確かめてから apply: true で実行してください。実行結果の operation.operationId で、一定時間は designer__undo_rename で戻せます。",
    inputSchema: {
      type: "object" as const,
      properties: {
        entityType: { type: "string", enum: ["screen", "table", "processFlow", "sequence", "view", "viewDefinition", "pageLayout", "businessFlow", "report", "genericDefinition"], description: "改名する設計の種類" },
        oldId: { type: "string", description: "いまの ID (汎用定義は名前か「種類/名前」)" },
        newId: { type: "string", description: "新しい ID (kebab-case。汎用定義は新しい名前)" },
        definitionKind: { type: "string", description: "汎用定義のときの種類 (constants / message など。oldId を「種類/名前」で書くなら省ける)" },
        includeExactMatches: { type: "boolean", description: "汎用定義のときだけ: 名前と同じ文字列が式でも道でもない欄にある所 (予行の unconfirmedRefs) も替える" },
        apply: { type: "boolean", description: "true で実行。省略時は予行だけ" },
      },
      required: ["entityType", "oldId", "newId"],
    },
  },
  {
    name: "designer__undo_rename",
    description: "designer__rename_entity で実行した改名を元に戻します (実行結果の operation.operationId を指定。時間が経つと戻せません)。",
    inputSchema: {
      type: "object" as const,
      properties: { operationId: { type: "string", description: "designer__rename_entity の実行結果にある operation.operationId" } },
      required: ["operationId"],
    },
  },
  {
    name: "designer__replace_references",
    description:
      "ある設計 (A) を参照している設計のうち、選んだものの参照を、別の設計 (B) へ付け替えます (改名とは別: A は残ります)。" +
      "参照元の設計ごとに、その中の A への参照がすべて B になります (業務フロー・帳票は対象外で、予行の warnings に出ます)。" +
      "既定は予行 (apply を付けない) で、付け替わる参照元と数を返します。referrers で参照元を選び (省略時は予行ではすべて)、apply: true で実行します。" +
      "実行結果の operationId で、5 分以内なら designer__undo_replace_references で戻せます。",
    inputSchema: {
      type: "object" as const,
      properties: {
        entityType: { type: "string", enum: ["screen", "table", "processFlow", "sequence", "view", "viewDefinition", "pageLayout"], description: "付け替える設計の種類 (A と B は同じ種類)" },
        fromId: { type: "string", description: "いま参照している設計 (A) の ID" },
        toId: { type: "string", description: "付け替え先の設計 (B) の ID" },
        referrers: { type: ["array", "string"], items: { type: "string" }, description: "付け替える参照元 (1 つなら文字だけでもよい)。予行の files[].filePath (例: process-flows/order-create.json)。apply: true のときは必須" },
        apply: { type: "boolean", description: "true で実行。省略時は予行だけ" },
      },
      required: ["entityType", "fromId", "toId"],
    },
  },
  {
    name: "designer__undo_replace_references",
    description: "designer__replace_references で実行した付け替えを元に戻します (実行結果の operationId を指定。5 分を過ぎた・付け替えのあとに編集された設計は戻せません)。",
    inputSchema: {
      type: "object" as const,
      properties: { operationId: { type: "string", description: "designer__replace_references の実行結果にある operationId" } },
      required: ["operationId"],
    },
  },
  {
    name: "designer__get_test_viewpoints",
    description:
      "テスト観点表を返します。画面入力 (必須・桁数・範囲・形式の正常 / 異常 / 境界値) と処理 (分岐と終了) を、決まった ID つきで導出します。" +
      "テストコード (Playwright 等) を書くときの入力にします。同じ設計からは同じ ID が出ます。仕様: docs/spec/test-viewpoints.md",
    inputSchema: {
      type: "object" as const,
      properties: {
        screenIds: { type: ["array", "string"], items: { type: "string" }, description: "この画面だけに絞る (省略時は全画面)" },
        flowIds: { type: ["array", "string"], items: { type: "string" }, description: "この処理フローだけに絞る (省略時は全処理)" },
        since: { type: "string", description: "ISO の日時。この時刻より後に変わった画面・処理フローだけに絞る (変更の影響を受ける観点だけを作り直す。screenIds / flowIds と一緒なら積。規約の変更で変わる観点は拾わない)" },
        format: { type: "string", enum: ["json", "csv"], description: "既定は json (入力値つき)" },
        scaffold: { type: "string", enum: ["vitest", "jest", "playwright"], description: "指定すると、観点からテストの雛形 (題名・入力・期待結果を持つ未実装のテスト) のファイル一覧を返す" },
      },
      required: [],
    },
  },
  {
    name: "designer__analyze_design",
    description:
      "設計の分析を返します (読み取りのみ)。kind: impact (影響分析: 変えると連鎖して影響する設計。entityType と id が要る。テーブルは column で列に絞れる) / traceability (業務フロー→画面→処理→テーブル→テスト観点の対応表と欠け) / " +
      "unused (未使用のテーブル・メッセージ・画面・処理ほか) / terms (用語の揺れ) / column-map (画面項目とカラムの対応) / messages (メッセージの使用箇所・重複) / sql (処理フローの SQL の一覧と、同じ SQL の重複) / operations (役割×画面×操作の権限) / " +
      "sla (性能の目標の宣言) / jobs (バッチ・定期処理と依存) / external (外部システムの呼び出しと相手の OpenAPI の突き合わせ) / progress (成熟度の集計と推移) / suppressions (抑制中・期限切れの要確認)。仕様: docs/spec/design-analysis.md",
    inputSchema: {
      type: "object" as const,
      properties: {
        kind: { type: "string", enum: ["impact", "traceability", "unused", "terms", "column-map", "messages", "sql", "operations", "sla", "jobs", "external", "progress", "suppressions"] },
        entityType: { type: "string", enum: ["screen", "processFlow", "table", "businessFlow", "report", "component", "message", "regex", "limit", "genericDefinition"], description: "impact の対象の種類" },
        id: { type: "string", description: "impact の対象の ID" },
        column: { type: "string", description: "impact (table) で絞る列 (Column.id か物理名)" },
        format: { type: "string", enum: ["json", "csv"], description: "traceability / column-map / sql / operations / sla は csv にできる (既定は json)" },
      },
      required: ["kind"],
    },
  },
  {
    name: "designer__export_openapi",
    description: "処理フローのアクションが持つ HTTP の契約 (メソッド・パス・入力・応答・認証) から、OpenAPI 3.0.3 の文書 (JSON) を作って返します。書き込みはしません。",
    inputSchema: { type: "object" as const, properties: { title: { type: "string" }, version: { type: "string" } }, required: [] },
  },
  {
    name: "designer__generate_test_data",
    description:
      "テーブルの定義 (型・長さ・NOT NULL・主キー・一意・外部キー・単純な CHECK) に沿ったテストデータを生成して返します。同じ seed・件数なら同じデータ。書き込みはしません。外部キーの親は先に作ります。",
    inputSchema: {
      type: "object" as const,
      properties: {
        tableIds: { type: ["array", "string"], items: { type: "string" }, description: "対象のテーブル (省略時は全テーブル)" },
        rowsPerTable: { type: "number", description: "1 テーブルの行数 (既定 10、上限 1000)" },
        seed: { type: "number" },
        nulls: { type: "boolean", description: "NULL を許す列に、ときどき NULL を入れる" },
        format: { type: "string", enum: ["json", "sql", "csv"], description: "既定は json。csv は tableIds で 1 つに絞ったときだけ" },
        dialect: { type: "string", enum: ["standard", "mysql", "sqlserver"], description: "sql の識別子の引用の形式" },
      },
      required: [],
    },
  },
  {
    name: "designer__list_business_flows",
    description: "業務フロー (business-flows/) の一覧を取得します。各業務フローの ID・名前・レーン数・工程数・要確認の件数を返します。仕様: docs/spec/business-flow.md",
    inputSchema: { type: "object" as const, properties: {}, required: [] },
  },
  {
    name: "designer__get_business_flow",
    description: "業務フロー 1 件の原本 (レーン・工程・つながり) と検証結果を取得します。",
    inputSchema: {
      type: "object" as const,
      properties: { flowId: { type: "string", description: "業務フロー ID (kebab-case)" } },
      required: ["flowId"],
    },
  },
  {
    name: "designer__save_business_flow",
    description:
      "業務フロー 1 件を保存します (新規作成または置換)。誰が (lanes) 何をするか (steps) とそのつながり (steps[].next) を表します。" +
      "図の座標は持ちません (自動配置)。構造 (lanes / steps が配列) 以外の問題は保存を妨げず、検証結果として返します。",
    inputSchema: {
      type: "object" as const,
      properties: {
        flowId: { type: "string", description: "業務フロー ID (kebab-case)。ファイル名になる" },
        flow: {
          type: "object",
          description: "{ name, description?, maturity?, lanes: [{id,name,kind?(person|system|external),roleRef?}], steps: [{id,lane,kind(start|task|decision|end),name,description?,screenRef?,processFlowRef?,next?:[{to,label?}]}] }",
        },
      },
      required: ["flowId", "flow"],
    },
  },
  {
    name: "designer__delete_business_flow",
    description: "業務フローを 1 件削除します。",
    inputSchema: {
      type: "object" as const,
      properties: { flowId: { type: "string", description: "業務フロー ID" } },
      required: ["flowId"],
    },
  },
];
