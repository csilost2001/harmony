// 処理フロー定義 の MCP tool の定義。tools.ts が大きいので、分野ごとに分けた (#1611)。tools.ts が、もとの順序のまま `...processFlowTools,` で展開する。処理は handlers/ の同じ分野のファイル
export const processFlowTools = [
  // ── 処理フロー定義ツール ──

  {
    name: "designer__list_process_flows",
    description:
      "処理フロー定義（処理フロー）の一覧を取得します。画面・バッチ・共通処理等のタイプ別に管理されます。",
    inputSchema: {
      type: "object" as const,
      properties: {},
      required: [],
    },
  },
  {
    name: "designer__get_process_flow",
    description:
      "指定した処理フロー定義の詳細（アクション・ステップ含む）を取得します。",
    inputSchema: {
      type: "object" as const,
      properties: {
        processFlowId: {
          type: "string",
          description: "取得する処理フローのID",
        },
      },
      required: ["processFlowId"],
    },
  },
  {
    name: "designer__add_process_flow",
    description:
      "新しい処理フロー定義（処理フロー）を作成します。id を渡すと、その ID で作ります (kebab-case の EntityId。例: user-login-flow / monthly-batch。省略すると仮の ID)。返りの 2 つ目の欄に id・version。不変識別子は別フィールド meta.uuid (UUID v4) に保持されます (RFC #1284 / #1332)。v3 schema (#1141) に従って meta/context/actions/authoring の 4 並列構造で保存されます。#1263 Phase X1: kind 引数は flowType に rename。",
    inputSchema: {
      type: "object" as const,
      properties: {
        id: { type: "string", description: "設計の ID (kebab-case の英小文字・数字・-。例: user-login-flow)。ファイル名・URL・参照に使われる。省略すると仮の ID で作り、返りに仮の ID であることと、変える道具 (designer__rename_entity) を出す。同じ ID がすでにある・形が違うときは、何も作らずに断る" },
        name: {
          type: "string",
          description: "処理フロー名（例: ログイン画面、月次集計バッチ）",
        },
        flowType: {
          type: "string",
          enum: ["screen", "batch", "scheduled", "system", "common", "other"],
          description: "ProcessFlowKind 種別。v3 discriminator (#8 / #1141 / #1263 Phase X1: meta.kind → meta.flowType): screen=画面、batch=バッチ、scheduled=スケジュール起動、system=システム間、common=共通処理、other=その他。",
        },
        screenId: {
          type: "string",
          description: "紐付く Screen の EntityId (kebab-case、例: 'order-entry-screen')。flowType='screen' の場合に推奨。省略可。RFC #1284 / #1332 で UUID から EntityId 形式に変更。",
        },
        description: {
          type: "string",
          description: "処理フローの説明。省略可。",
        },
      },
      required: ["name", "flowType"],
    },
  },
  {
    name: "designer__update_process_flow",
    description:
      "処理フロー定義を更新します。アクション・ステップを含む完全な定義を渡します。",
    inputSchema: {
      type: "object" as const,
      properties: {
        processFlowId: {
          type: "string",
          description: "更新対象の処理フローID",
        },
        definition: {
          type: "object",
          description: "処理フロー定義の完全なJSON（ProcessFlow型）",
        },
      },
      required: ["processFlowId", "definition"],
    },
  },
  {
    name: "designer__delete_process_flow",
    description:
      "処理フロー定義を削除します。",
    inputSchema: {
      type: "object" as const,
      properties: {
        processFlowId: {
          type: "string",
          description: "削除する処理フローID",
        },
      },
      required: ["processFlowId"],
    },
  },
  {
    name: "designer__add_action",
    description:
      "処理フローにアクション（ボタンクリック等のイベント）を追加します。生成される action ID は LocalId (kebab-case、例: 'act-001' / 'act-002')。#1332 Codex 9 巡目 M3 で UUID v4 採番から LocalId 採番に修正 (schema Action.id は LocalId 規範)。",
    inputSchema: {
      type: "object" as const,
      properties: {
        processFlowId: {
          type: "string",
          description: "対象の処理フローの EntityId (kebab-case、例: 'user-login-flow')。",
        },
        name: {
          type: "string",
          description: "アクション名（例: 登録ボタン、検索ボタン）",
        },
        trigger: {
          type: "string",
          enum: ["click", "submit", "select", "change", "load", "timer", "auto", "other"],
          description: "トリガー種別 (auto = 画面ロード時に自動実行)",
        },
      },
      required: ["processFlowId", "name", "trigger"],
    },
  },
  {
    name: "designer__add_step",
    description:
      "アクションにステップ（処理手順）を追加します。生成される step ID は LocalId (kebab-case の短い識別子、例: 'step-01' / 'step-13b-a-01')。v3 schema (#1141) では discriminator は `kind` (旧 `type`) に統一されました。",
    inputSchema: {
      type: "object" as const,
      properties: {
        processFlowId: {
          type: "string",
          description: "対象の処理フローの EntityId (kebab-case、例: 'user-login-flow')。RFC #1284 / #1332 で UUID から EntityId 形式に変更。",
        },
        actionId: {
          type: "string",
          description: "対象のアクションの LocalId (kebab-case の短い識別子、例: 'act-001')",
        },
        kind: {
          type: "string",
          enum: ["validation", "dbAccess", "externalSystem", "commonProcess", "componentCall", "screenTransition", "displayUpdate", "branch", "loop", "loopBreak", "loopContinue", "jump", "compute", "return", "aiCall", "aiAgent", "transactionScope", "workflow", "eventPublish", "eventSubscribe", "log", "audit", "closing", "cdc"],
          description: "v3 ステップ discriminator (#8 / #1141 / #1187)。組み込み 24 variant に完全一致。拡張参照は `namespace:StepName` パターン (例: retail:OrderConfirm) を直接渡す (本 enum は組み込みのみ列挙、拡張は MCP 上は free string で受容)。",
        },
        description: {
          type: "string",
          description: "ステップの処理概要 (v3 schema 上多くの variant で必須)",
        },
        detail: {
          type: "object",
          description: "ステップ種別固有の詳細（tableId, operation, sql 等）。省略可。長い sql・naturalQuery・compute の expression は、文字列 1 つか、行の配列 (1 要素 1 行。\"\\n\" でつないだ 1 つの文字列と同じ意味。git の衝突と差分が読みやすい) で書ける。",
        },
        position: {
          type: "number",
          description: "挿入位置 (0-based index)。省略時は末尾。parentStepId を指定したときは、その親の subSteps の中での位置。",
        },
        parentStepId: {
          type: "string",
          description: "指定すると、その工程の配下 (subSteps、入れ子) に追加する。親の本体の処理のあと、配列順に実行される (docs/spec/process-flow-substeps.md)。省略時はアクション直下。",
        },
      },
      required: ["processFlowId", "actionId", "kind"], // description は、無ければ空で足す (handler は省略を受け付けている)
    },
  },
  {
    name: "designer__update_step",
    description:
      "既存ステップの任意フィールドをパッチ更新します。patch にマージされます。sql・naturalQuery・compute の expression は、文字列か行の配列 (1 要素 1 行) で渡せる (書かれた形が保たれる)。",
    inputSchema: {
      type: "object" as const,
      properties: {
        processFlowId: { type: "string" },
        stepId: { type: "string", description: "更新対象の step id (全アクションのネストも走査)" }, actionId: { type: "string", description: "工程のアクション。工程の id が複数のアクションで重複しているときは必須 (無いと断る)" },
        patch: { type: "object", description: "マージするオブジェクト。空オブジェクトは no-op。" },
      },
      required: ["processFlowId", "stepId", "patch"],
    },
  },
  {
    name: "designer__remove_step",
    description: "ステップを削除します。ネスト (branch/loop/subSteps/outcomes.sideEffects) も走査。",
    inputSchema: {
      type: "object" as const,
      properties: {
        processFlowId: { type: "string" },
        stepId: { type: "string" }, actionId: { type: "string", description: "工程のアクション。工程の id が複数のアクションで重複しているときは必須 (無いと断る)" },
      },
      required: ["processFlowId", "stepId"],
    },
  },
  {
    name: "designer__nest_step",
    description:
      "ステップの入れ子 (subSteps) を動かします。indent = 直前のステップの配下へ入れる (親の本体の処理のあと、配列順に実行される。親の runIf・失敗の扱いが及ぶ)、outdent = 親の次の位置へ出す (後ろにいた兄弟は、出したステップの配下へ引き継ぎ、実行順を変えない)。最初のステップは indent できない。ブラウザで開いている処理フローは、動かせなかったとき (先頭・入れ子の外) も成功を返すことがあるので、結果は処理フローを読んで確認すること。docs/spec/process-flow-substeps.md",
    inputSchema: {
      type: "object" as const,
      properties: {
        processFlowId: { type: "string", description: "対象の処理フローの EntityId (kebab-case)" },
        stepId: { type: "string", description: "動かすステップの LocalId (入れ子の中のステップも指定できる)" }, actionId: { type: "string", description: "工程のアクション。工程の id が複数のアクションで重複しているときは必須 (無いと断る)" },
        direction: { type: "string", enum: ["indent", "outdent"], description: "indent = 直前のステップの配下へ / outdent = 親の次の位置へ" },
      },
      required: ["processFlowId", "stepId", "direction"],
    },
  },
  {
    name: "designer__move_step",
    description: "ステップを同一配列内で並び替えます。異なる親への移動は未対応。",
    inputSchema: {
      type: "object" as const,
      properties: {
        processFlowId: { type: "string" },
        stepId: { type: "string" }, actionId: { type: "string", description: "工程のアクション。工程の id が複数のアクションで重複しているときは必須 (無いと断る)" },
        newIndex: { type: "number" },
      },
      required: ["processFlowId", "stepId", "newIndex"],
    },
  },
  {
    name: "designer__set_maturity",
    description: "ステップ / アクション / 処理フローの maturity を更新します。",
    inputSchema: {
      type: "object" as const,
      properties: {
        processFlowId: { type: "string" },
        target: { type: "string", enum: ["group", "action", "step"], description: "設定対象" },
        targetId: { type: "string", description: "target=action/step のとき必須" },
        maturity: { type: "string", enum: ["draft", "provisional", "committed"] },
      },
      required: ["processFlowId", "target", "maturity"],
    },
  },
  {
    name: "designer__add_step_note",
    description: "ステップに付箋 (StepNote) を追加します。",
    inputSchema: {
      type: "object" as const,
      properties: {
        processFlowId: { type: "string" },
        stepId: { type: "string" },
        kind: { type: "string", enum: ["assumption", "prerequisite", "todo", "deferred", "question"], description: "Note 種別 (common.v3 Note.kind と同名・同値)" },
        body: { type: "string" },
      },
      required: ["processFlowId", "stepId", "kind", "body"],
    },
  },
  {
    name: "designer__list_response_type_extensions",
    description: "response-types.json に登録されているレスポンス型拡張を一覧します。",
    inputSchema: { type: "object" as const, properties: {}, required: [] },
  },
  {
    name: "designer__get_response_type_extension",
    description: "response-types.json のレスポンス型拡張を 1 件取得します。",
    inputSchema: {
      type: "object" as const,
      properties: { key: { type: "string" } },
      required: ["key"],
    },
  },
  {
    name: "designer__add_response_type_extension",
    description: "response-types.json にレスポンス型拡張を追加します。",
    inputSchema: {
      type: "object" as const,
      properties: {
        namespace: { type: "string" },
        key: { type: "string" },
        schema: { type: "object" },
        description: { type: "string" },
      },
      required: ["key", "schema"],
    },
  },
  {
    name: "designer__update_response_type_extension",
    description: "response-types.json のレスポンス型拡張を更新します。",
    inputSchema: {
      type: "object" as const,
      properties: {
        key: { type: "string" },
        schema: { type: "object" },
        description: { type: "string" },
      },
      required: ["key"],
    },
  },
  {
    name: "designer__delete_response_type_extension",
    description: "response-types.json からレスポンス型拡張を削除します。",
    inputSchema: {
      type: "object" as const,
      properties: { key: { type: "string" } },
      required: ["key"],
    },
  },
  {
    name: "designer__list_extension_packages",
    description: "data/extensions/*.json の拡張パッケージ一覧を取得します。",
    inputSchema: { type: "object" as const, properties: {}, required: [] },
  },
  {
    name: "designer__get_extension_package",
    description: "指定した拡張パッケージを取得します。",
    inputSchema: {
      type: "object" as const,
      properties: {
        packageName: {
          type: "string",
          enum: ["steps", "fieldTypes", "triggers", "dbOperations", "responseTypes"],
        },
      },
      required: ["packageName"],
    },
  },
  {
    name: "designer__add_catalog_entry",
    description: "カタログに 1 件を追加・更新します (値は全体置換)。processFlowId を指定すると処理フローの context.catalogs.<catalog> に、省くとプロジェクト共通のカタログ (catalogs/external.json。処理フローに同じキーがあればそちらが優先) に書きます。値はスキーマ ($defs/Catalogs) で検査し、違反なら書きません。処理フローを丸ごと送り直さずに関数・エラー・秘密情報などを 1 件ずつ足すときに使います。",
    inputSchema: {
      type: "object" as const,
      properties: {
        processFlowId: { type: "string", description: "処理フローの id。省くとプロジェクト共通のカタログ" },
        catalog: {
          type: "string",
          enum: ["errors", "externalSystems", "secrets", "envVars", "domains", "functions", "events", "modelEndpoints"],
          description: "カタログの種類。プロジェクト共通に置けるのは modelEndpoints / secrets / envVars / events / functions / externalSystems。古い名前 errorCatalog / secretsCatalog / externalSystemCatalog も受けます",
        },
        key: { type: "string", description: "エントリのキー (例: STOCK_SHORTAGE / stripeApiKey / formatCurrency / STRIPE_API_BASE)" },
        value: { type: "object", description: "エントリの値。全体置換。形は schemas/v3/process-flow.v3.schema.json の $defs (FunctionEntry: signature・returnType・description・examples など)" },
      },
      required: ["catalog", "key", "value"],
    },
  },
  {
    name: "designer__remove_catalog_entry",
    description: "カタログから 1 件を削除します。processFlowId を指定すると処理フローの context.catalogs から、省くとプロジェクト共通のカタログ (catalogs/external.json) から消します。",
    inputSchema: {
      type: "object" as const,
      properties: {
        processFlowId: { type: "string", description: "処理フローの id。省くとプロジェクト共通のカタログ" },
        catalog: { type: "string", enum: ["errors", "externalSystems", "secrets", "envVars", "domains", "functions", "events", "modelEndpoints"] },
        key: { type: "string" },
      },
      required: ["catalog", "key"],
    },
  },
  {
    name: "designer__list_markers",
    description: "設計 (処理フロー・画面・テーブル・ビュー・ビュー定義・シーケンス・ページレイアウト) の人間→AI マーカー (指示・質問・TODO・チャット) を取得します。マーカーは authoring.markers (位置は anchor)。/designer-work の最初に呼ぶ想定。処理フロー以外では、anchor.fieldPath に設計の中の位置 ($.columns[<カラム id>] / $.items[<項目 id>] / $.layout.nodes[<部品 id>] など) が入る。",
    inputSchema: {
      type: "object" as const,
      properties: {
        entityType: { type: "string", enum: ["processFlow", "screen", "table", "view", "viewDefinition", "sequence", "pageLayout"], description: "対象の設計の種類 (省略時は processFlow)" },
        entityId: { type: "string", description: "対象の設計の ID (processFlow のときは processFlowId でもよい)" },
        processFlowId: { type: "string", description: "処理フローの ID (entityType=processFlow の別名)" },
        unresolvedOnly: { type: "boolean", description: "true で未解決のみ (既定 true)" },
        stepId: { type: "string", description: "特定 step の marker のみ取得 (処理フロー)" },
        fieldPathPrefix: { type: "string", description: "anchor.fieldPath がこの文字で始まる marker のみ (例: $.columns[)" },
      },
    },
  },
  {
    name: "designer__find_all_markers",
    description: "全設計を横断して未解決マーカーを取得します。/designer-work で「今対応すべき人間指示をまず一望する」ために使用。各マーカーに entityType / entityId / entityName が付く (処理フローには processFlowId / processFlowName も付く)。",
    inputSchema: {
      type: "object" as const,
      properties: {
        entityType: { type: "string", enum: ["processFlow", "screen", "table", "view", "viewDefinition", "sequence", "pageLayout"], description: "特定の種類の設計だけ (省略時は全種類)" },
        unresolvedOnly: { type: "boolean", description: "true で未解決のみ (既定 true)" },
        kind: {
          type: "string",
          enum: ["chat", "attention", "todo", "question"],
          description: "特定 kind のみ抽出 (省略時は全 kind)",
        },
      },
    },
  },
  {
    name: "designer__add_marker",
    description: "設計にマーカーを追加します。AI 側からの質問・返信・報告等を人間に届ける用途。位置は stepId (処理フロー) または fieldPath ($.columns[<カラム id>] など) で指す。",
    inputSchema: {
      type: "object" as const,
      properties: {
        entityType: { type: "string", enum: ["processFlow", "screen", "table", "view", "viewDefinition", "sequence", "pageLayout"], description: "対象の設計の種類 (省略時は processFlow)" },
        entityId: { type: "string", description: "対象の設計の ID (processFlow のときは processFlowId でもよい)" },
        processFlowId: { type: "string", description: "処理フローの ID (entityType=processFlow の別名)" },
        kind: { type: "string", enum: ["chat", "attention", "todo", "question"], description: "Marker 種別 (schema の \"validator\" は意図的に除外 — validator marker は validator runtime のみが追加可能、AI 手動付与は想定外)" },
        body: { type: "string" },
        stepId: { type: "string", description: "紐付ける step id (処理フロー。省略時は設計全体宛)" },
        fieldPath: { type: "string", description: "設計の中の位置 (例: $.columns[col-02] / $.items[email] / $.layout.nodes[form-1])" },
        author: { type: "string", enum: ["human", "ai"], description: "既定 \"ai\"" },
      },
      required: ["kind", "body"],
    },
  },
  {
    name: "designer__resolve_marker",
    description: "マーカーを解決済みにします。resolution コメントを付与して人間に応答内容を伝える。",
    inputSchema: {
      type: "object" as const,
      properties: {
        entityType: { type: "string", enum: ["processFlow", "screen", "table", "view", "viewDefinition", "sequence", "pageLayout"], description: "対象の設計の種類 (省略時は processFlow)" },
        entityId: { type: "string", description: "対象の設計の ID (processFlow のときは processFlowId でもよい)" },
        processFlowId: { type: "string", description: "処理フローの ID (entityType=processFlow の別名)" },
        markerId: { type: "string" },
        resolution: { type: "string", description: "AI 側の対応メモ (例: \"sql を修正しました\")" },
      },
      required: ["markerId"],
    },
  },
];
