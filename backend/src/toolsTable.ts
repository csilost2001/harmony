// テーブル設計 の MCP tool の定義。tools.ts が大きいので、分野ごとに分けた (#1611)。tools.ts が、もとの順序のまま `...tableTools,` で展開する。処理は handlers/ の同じ分野のファイル
export const tableTools = [
  // ── テーブル設計書ツール ──

  {
    name: "designer__list_tables",
    description:
      "プロジェクトに定義されたテーブル設計書の一覧を取得します。各テーブルのID・物理名・表示名 (論理名)・カテゴリ・カラム数を返します。",
    inputSchema: {
      type: "object" as const,
      properties: {},
      required: [],
    },
  },
  {
    name: "designer__get_table",
    description:
      "指定テーブルの完全な定義（カラム・インデックス含む）を取得します。",
    inputSchema: {
      type: "object" as const,
      properties: {
        tableId: {
          type: "string",
          description: "取得するテーブルのID（list_tables で取得）",
        },
      },
      required: ["tableId"],
    },
  },
  {
    name: "designer__add_table",
    description:
      "新しいテーブル定義を追加します (カラムは空。あとから designer__update_table で足す)。physicalName (物理名) と name (表示名。論理名はここに書く) が必須です。id を渡すと、その ID で作ります。返りの 2 つ目の欄の version は、続けて designer__patch_design で列を足すときの baseVersion に使えます。",
    inputSchema: {
      type: "object" as const,
      properties: {
        id: { type: "string", description: "設計の ID (kebab-case の英小文字・数字・-。例: customers)。ファイル名・URL・参照に使われる。省略すると仮の ID で作り、返りに仮の ID であることと、変える道具 (designer__rename_entity) を出す。同じ ID がすでにある・形が違うときは、何も作らずに断る" },
        physicalName: {
          type: "string",
          description: "物理名 (DB のテーブル名)。英小文字で始まる snake_case、63 文字まで。例: customers",
        },
        name: {
          type: "string",
          description: "表示名 (論理名。例: 顧客マスタ)",
        },
        description: {
          type: "string",
          description: "テーブルの説明",
        },
        category: {
          type: "string",
          description: "カテゴリ（マスタ, トランザクション 等）。省略可。",
        },
      },
      required: ["physicalName", "name"],
    },
  },
  {
    name: "designer__update_table",
    description:
      "テーブル定義を更新します。カラムやインデックスを含む完全な定義を渡します。",
    inputSchema: {
      type: "object" as const,
      properties: {
        tableId: {
          type: "string",
          description: "更新対象のテーブルID",
        },
        definition: {
          type: "object",
          description: "テーブル定義の完全なJSON（TableDefinition型）",
        },
      },
      required: ["tableId", "definition"],
    },
  },
  {
    name: "designer__remove_table",
    description:
      "テーブル定義を削除します。",
    inputSchema: {
      type: "object" as const,
      properties: {
        tableId: {
          type: "string",
          description: "削除するテーブルID",
        },
      },
      required: ["tableId"],
    },
  },
  {
    name: "designer__list_page_layouts",
    description: "プロジェクトに定義された PageLayout の一覧を取得します。",
    inputSchema: {
      type: "object" as const,
      properties: {},
      required: [],
    },
  },
  {
    name: "designer__add_page_layout",
    description: "新しい PageLayout を追加します。id を渡すと、その ID で作ります (返りの 2 つ目の欄に id・version)。",
    inputSchema: {
      type: "object" as const,
      properties: {
        id: { type: "string", description: "設計の ID (kebab-case の英小文字・数字・-。例: main-layout)。ファイル名・URL・参照に使われる。省略すると仮の ID で作り、返りに仮の ID であることと、変える道具 (designer__rename_entity) を出す。同じ ID がすでにある・形が違うときは、何も作らずに断る" },
        name: {
          type: "string",
          description: "PageLayout の表示名（例: Main Layout）",
        },
        description: {
          type: "string",
          description: "用途説明（省略可）",
        },
      },
      required: ["name"],
    },
  },
  {
    name: "designer__update_page_layout",
    description: "PageLayout を更新します。",
    inputSchema: {
      type: "object" as const,
      properties: {
        pageLayoutId: {
          type: "string",
          description: "更新対象の PageLayout ID",
        },
        definition: {
          type: "object",
          description: "PageLayout の完全な定義",
        },
      },
      required: ["pageLayoutId", "definition"],
    },
  },
  {
    name: "designer__remove_page_layout",
    description: "ページレイアウトを削除します。",
    inputSchema: {
      type: "object" as const,
      properties: {
        pageLayoutId: {
          type: "string",
          description: "削除する PageLayout ID",
        },
      },
      required: ["pageLayoutId"],
    },
  },
  {
    // RFC #1021 pl-6 (Codex D-2): get / save MCP tools 追加 (ISSUE #1023 受け入れ基準 6 種完備)
    name: "designer__get_page_layout",
    description: "PageLayout の完全な定義を ID で取得します。",
    inputSchema: {
      type: "object" as const,
      properties: {
        pageLayoutId: { type: "string", description: "取得対象の PageLayout ID" },
      },
      required: ["pageLayoutId"],
    },
  },
  {
    name: "designer__save_page_layout",
    description: "PageLayout の完全な定義を保存します (update_page_layout より柔軟、AI 連携用)。",
    inputSchema: {
      type: "object" as const,
      properties: {
        pageLayoutId: { type: "string", description: "保存対象の PageLayout ID" },
        data: { type: "object", description: "PageLayout の完全な JSON 定義" },
      },
      required: ["pageLayoutId", "data"],
    },
  },
  {
    name: "designer__generate_ddl",
    description:
      "指定テーブルのDDL（CREATE TABLE文）を生成します。テーブル名・カラム名・索引・外部キーは物理名（physicalName）で出します（name は表示名）。DB の種類 (dialect) は、省略すると技術スタック (techStack.database.type) に合わせます。全テーブルのときは、外部キーを全部の CREATE TABLE のあとにまとめて出します (上から順に流せます)。出力の 1 行目に、使った DB の種類を書きます。",
    inputSchema: {
      type: "object" as const,
      properties: {
        tableId: {
          type: "string",
          description: "DDLを生成するテーブルID。省略で全テーブル。",
        },
        dialect: {
          type: "string",
          enum: ["mysql", "postgresql", "oracle", "sqlserver", "sqlite", "standard"],
          description: "SQLダイアレクト。省略時は技術スタックの database.type (無ければ standard)",
        },
      },
      required: [],
    },
  },
];
