// 画面項目 ID の改名 の MCP tool の定義。tools.ts が大きいので、分野ごとに分けた (#1611)。tools.ts が、もとの順序のまま `...screenItemTools,` で展開する。処理は handlers/ の同じ分野のファイル
export const screenItemTools = [
  // ── 画面項目 ID リネーム ──

  {
    name: "designer__get_rename_context",
    description:
      "指定画面の未命名の画面項目 (自動で振った ID) と、命名の手がかりを返します。" +
      "手がかりは label・placeholder (古い形の画面は周辺の HTML と見出しも) で、保存したファイルから作ります。" +
      "これを基に {oldId: newId} を考え、designer__apply_rename_mapping で適用します。",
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
      "画面項目の ID を変更し、参照を付け替えます。" +
      "付け替える所: 画面項目・業務部品の木 (itemRef と独自部品の差し込み値)・同じ画面のイベントの参照 (渡す値・効果の対象)・全処理フローの screenItemRef。",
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
      "指定した処理フロー群を zip ファイルにまとめます (ほかのワークスペースへ配る・共有するため)。書き先は作業先のワークスペースの .harmony-exports/ だけです (git には載りません)。" +
      "取り込むときは、そのワークスペースの .harmony-exports/ に置き、designer__solution_unpack に inputPath (ファイル名) を渡します。",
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
          description: "発行元の頭 (ID の重なりを防ぐ。例: myapp)",
        },
        version: {
          type: "string",
          description: "バージョン文字列 (例: 1.0.0)",
        },
        fileName: {
          type: "string",
          description: "zip のファイル名だけ (フォルダは含めない。.zip は省ける。省略は <publisherPrefix>-<version>.zip)",
        },
        outputPath: {
          type: "string",
          description: "fileName と同じ (前の呼び方。ファイル名だけを受ける。フォルダを含む道は断る)",
        },
        includeContent: { type: "boolean", description: "true で、小さい zip (1 MB まで) は返りでも中身を渡す (3 つ目の resource の blob。base64)。大きいときは場所だけ" },
      },
      required: ["processFlowIds", "publisherPrefix", "version"],
    },
  },

  {
    name: "designer__solution_unpack",
    description:
      "designer__solution_pack で作った zip の処理フローを、このワークスペースに取り込みます (process-flows/ に作り、一覧にも登録する)。" +
      "既定は予行 (何も書かずに、zip の処理フローごとに、新しく作る・上書き・別の id・取り込まないのどれになるかを返す)。apply: true で取り込みます。" +
      "書き込みは designer__update_process_flow と同じ (一覧の登録・画面への知らせ・増えたスキーマ違反の返り)。",
    inputSchema: {
      type: "object" as const,
      properties: {
        inputPath: {
          type: "string",
          description: "取り込む zip。作業先の .harmony-exports/ に置いたファイル名 (例: flows.zip) か、ワークスペースの中の道 (ワークスペースの根からの相対・絶対)",
        },
        conflictResolution: {
          type: "string",
          enum: ["skip", "overwrite", "rename"],
          description: "同じ id の処理フローがあるときの扱い。skip: いまのものを残す (既定) / overwrite: 上書き / rename: 頭を付けた別の id で作る (uuid もふり直す)",
        },
        publisherPrefix: {
          type: "string",
          description: "conflictResolution=rename 時に ID の先頭に付ける頭 (kebab-case。例: myapp → myapp-<元の id>)。省略時は \"imported\"",
        },
        apply: { type: "boolean", description: "true で取り込む。省略時は予行 (何も書かない)" },
      },
      required: ["inputPath"],
    },
  },
];
