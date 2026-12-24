// 拡張ポイント の MCP tool の定義。tools.ts が大きいので、分野ごとに分けた (#1611)。tools.ts が、もとの順序のまま `...extensionTools,` で展開する。処理は handlers/ の同じ分野のファイル
export const extensionTools = [
  // ── 拡張ポイント 専用ツール (#445) ──

  {
    name: "designer__add_step_extension",
    description: "ワークスペースの extensions/steps.json にステップの拡張を追加します。",
    inputSchema: {
      type: "object" as const,
      properties: {
        namespace: { type: "string", description: "名前空間 (空文字列可)" },
        key: { type: "string", description: "ステップキー (例: BatchStep)" },
        schema: { type: "object", description: "ステップの詳細の入力欄の形 (JSON Schema の一部)" },
        label: { type: "string" },
        icon: { type: "string" },
        description: { type: "string" },
      },
      required: ["namespace", "key", "schema"],
    },
  },

  {
    name: "designer__add_field_type_extension",
    description: "ワークスペースの extensions/field-types.json に項目の型の拡張を追加します。同じ kind があれば上書きします。",
    inputSchema: {
      type: "object" as const,
      properties: {
        namespace: { type: "string", description: "名前空間" },
        kind: { type: "string", description: "項目の型の kind の値" },
        label: { type: "string" },
      },
      required: ["namespace", "kind", "label"],
    },
  },

  {
    name: "designer__add_trigger_extension",
    description: "ワークスペースの extensions/triggers.json にきっかけ (trigger) の拡張を追加します。",
    inputSchema: {
      type: "object" as const,
      properties: {
        namespace: { type: "string", description: "名前空間" },
        value: { type: "string", description: "きっかけの値 (例: webhook, mq)" },
        label: { type: "string", description: "UI 表示ラベル (日本語可)" },
      },
      required: ["namespace", "value", "label"],
    },
  },

  {
    name: "designer__add_db_operation_extension",
    description: "ワークスペースの extensions/db-operations.json に DB 操作の拡張を追加します。",
    inputSchema: {
      type: "object" as const,
      properties: {
        namespace: { type: "string", description: "名前空間" },
        value: { type: "string", description: "DB 操作の値 (例: TRUNCATE, MERGE)" },
        label: { type: "string", description: "UI 表示ラベル (日本語可)" },
      },
      required: ["namespace", "value", "label"],
    },
  },

  {
    name: "designer__remove_extension",
    description: "拡張を 1 件削除します。type のファイル (ワークスペースの extensions/) の 1 件を、steps・responseTypes は key (名前空間つきなら namespace も)、fieldTypes・triggers・dbOperations は value で指します。" +
      " 例: { type: \"steps\", namespace: \"retail\", key: \"OrderConfirm\" } / { type: \"fieldTypes\", value: \"postalCode\" } (項目の型の kind) / { type: \"triggers\", value: \"webhook\" } / { type: \"dbOperations\", value: \"MERGE\" }。",
    inputSchema: {
      type: "object" as const,
      properties: {
        type: {
          type: "string",
          enum: ["steps", "fieldTypes", "triggers", "dbOperations", "responseTypes"],
          description: "拡張種別",
        },
        namespace: { type: "string", description: "名前空間" },
        key: { type: "string", description: "steps / responseTypes で使う: キー" },
        value: { type: "string", description: "fieldTypes (kind の値) / triggers / dbOperations で使う: 値" },
      },
      required: ["type"], // namespace は、steps / responseTypes で名前空間つきの拡張を消すときだけ使う (ほかの種類は読まない)
    },
  },

  {
    name: "designer__list_extensions",
    description: "ワークスペースの extensions/ の全拡張 (steps / fieldTypes / triggers / dbOperations / responseTypes) を一括取得します。",
    inputSchema: { type: "object" as const, properties: {}, required: [] },
  },
];
