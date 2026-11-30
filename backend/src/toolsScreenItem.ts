// 画面項目 ID の改名 の MCP tool の定義。tools.ts が大きいので、分野ごとに分けた (#1611)。tools.ts が、もとの順序のまま `...screenItemTools,` で展開する。処理は handlers/ の同じ分野のファイル
export const screenItemTools = [
  // ── 画面項目 ID リネーム ──

  {
    name: "designer__get_rename_context",
    description:
      "指定画面の未命名画面項目 (自動生成 ID のもの) と周辺 HTML コンテキストを返します。" +
      "呼び出し元 (Claude) がこの情報を基に {oldId: newId} マッピングを推論し、" +
      "designer__apply_rename_mapping で適用します。命名済み項目は含まれません。",
    inputSchema: {
      type: "object" as const,
      properties: {
        screenId: { type: "string", description: "対象の画面 ID" },
      },
      required: ["screenId"],
    },
  },

  {
    name: "designer__apply_rename_mapping",
    description:
      "画面項目 ID を一括リネームします。mapping の各エントリに対して rename_screen_item を順次実行し、" +
      "処理フローの screenItemRef も自動追従します。1 件の失敗は後続エントリの処理を止めません。",
    inputSchema: {
      type: "object" as const,
      properties: {
        screenId: { type: "string", description: "対象の画面 ID" },
        mapping: {
          type: "object",
          description: "{oldId: newId} 形式のマッピング。newId は camelCase の有効な JS 識別子 (30 字以内)。",
          additionalProperties: { type: "string" },
        },
      },
      required: ["screenId", "mapping"],
    },
  },

  {
    name: "designer__rename_screen_item",
    description:
      "画面項目の ID を変更し、参照する全処理フローの screenItemRef を自動追従させます。" +
      "oldId → newId のリネームが画面 HTML の name/id 属性と screen-items JSON にも反映されます。",
    inputSchema: {
      type: "object" as const,
      properties: {
        screenId: { type: "string", description: "対象の画面ID" },
        oldId:    { type: "string", description: "変更前の業務識別子" },
        newId:    { type: "string", description: "変更後の業務識別子 (有効な JS 識別子)" },
      },
      required: ["screenId", "oldId", "newId"],
    },
  },

  {
    name: "designer__check_screen_item_refs",
    description:
      "画面項目 ID を変更したときに影響を受ける処理フローの一覧と件数を返します。" +
      "rename_screen_item の実行前に呼び出して影響範囲を確認するために使います。",
    inputSchema: {
      type: "object" as const,
      properties: {
        screenId: { type: "string", description: "対象の画面ID" },
        itemId:   { type: "string", description: "確認する業務識別子" },
      },
      required: ["screenId", "itemId"],
    },
  },

  {
    name: "designer__remove_marker",
    description: "マーカーを完全削除します (resolve とは別、履歴から消す)。",
    inputSchema: {
      type: "object" as const,
      properties: {
        entityType: { type: "string", enum: ["processFlow", "screen", "table", "view", "viewDefinition", "sequence", "pageLayout"], description: "対象の設計の種類 (省略時は processFlow)" },
        entityId: { type: "string", description: "対象の設計の ID (processFlow のときは processFlowId でもよい)" },
        processFlowId: { type: "string", description: "処理フローの ID (entityType=processFlow の別名)" },
        markerId: { type: "string" },
      },
      required: ["markerId"],
    },
  },

  {
    name: "designer__export_arazzo",
    description:
      "ProcessFlow 内の ExternalSystemStep を Arazzo 1.0 YAML / JSON として出力します。" +
      "フロー中の外部 API 呼び出しを Arazzo ワークフロー形式にエクスポートし、OpenAPI ツールとの連携に利用できます。",
    inputSchema: {
      type: "object" as const,
      properties: {
        processFlowId: {
          type: "string",
          description: "対象フロー ID",
        },
        outputFormat: {
          type: "string",
          enum: ["yaml", "json"],
          description: "出力形式。デフォルト: yaml",
        },
      },
      required: ["processFlowId"],
    },
  },

  {
    name: "designer__solution_pack",
    description:
      "指定した処理フロー群を solution ZIP ファイルにパッケージングします。" +
      "プロジェクト間でフロー定義を配布・共有するための pack 機能 (Power Platform Solution 相当)。",
    inputSchema: {
      type: "object" as const,
      properties: {
        processFlowIds: {
          type: "array",
          items: { type: "string" },
          description: "ZIP に同梱するフロー ID の配列",
        },
        publisherPrefix: {
          type: "string",
          description: "プロジェクト識別子 (ID 衝突防止プレフィックス, 例: myapp)",
        },
        version: {
          type: "string",
          description: "バージョン文字列 (例: 1.0.0)",
        },
        outputPath: {
          type: "string",
          description: "出力先 .zip パス (絶対パスまたは data/ からの相対パス)",
        },
      },
      required: ["processFlowIds", "publisherPrefix", "version", "outputPath"],
    },
  },

  {
    name: "designer__solution_unpack",
    description:
      "solution ZIP ファイルを展開し、フロー定義を data/actions/ に取り込みます。" +
      "solution_pack で作成した ZIP を別プロジェクトで展開する unpack 機能。",
    inputSchema: {
      type: "object" as const,
      properties: {
        inputPath: {
          type: "string",
          description: "展開する .zip パス (絶対パスまたは data/ からの相対パス)",
        },
        conflictResolution: {
          type: "string",
          enum: ["skip", "overwrite", "rename"],
          description: "ID 衝突時の解決方針。skip: 既存を維持 / overwrite: 上書き / rename: プレフィックス付きで保存。デフォルト: skip",
        },
        publisherPrefix: {
          type: "string",
          description: "conflictResolution=rename 時に ID の先頭に付与するプレフィックス (例: myapp)。省略時は \"imported\"",
        },
      },
      required: ["inputPath"],
    },
  },
];
