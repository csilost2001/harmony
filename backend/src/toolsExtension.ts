// 拡張ポイント の MCP tool の定義。tools.ts が大きいので、分野ごとに分けた (#1611)。tools.ts が、もとの順序のまま `...extensionTools,` で展開する。処理は handlers/ の同じ分野のファイル
export const extensionTools = [
  // ── 拡張ポイント 専用ツール (#445) ──

  {
    name: "designer__add_step_extension",
    description: "data/extensions/steps.json にステップ拡張を追加します。",
    inputSchema: {
      type: "object" as const,
      properties: {
        namespace: { type: "string", description: "名前空間 (空文字列可)" },
        key: { type: "string", description: "ステップキー (例: BatchStep)" },
        schema: { type: "object", description: "動的フォーム生成スコープのサブセット" },
        label: { type: "string" },
        icon: { type: "string" },
        description: { type: "string" },
      },
      required: ["namespace", "key", "schema"],
    },
  },

  {
    name: "designer__add_field_type_extension",
    description: "data/extensions/field-types.json にフィールド型拡張を追加します。既存 kind は上書きします。",
    inputSchema: {
      type: "object" as const,
      properties: {
        namespace: { type: "string", description: "名前空間" },
        kind: { type: "string", description: "FieldType の kind 値" },
        label: { type: "string" },
      },
      required: ["namespace", "kind", "label"],
    },
  },

  {
    name: "designer__add_trigger_extension",
    description: "data/extensions/triggers.json にトリガー拡張を追加します。",
    inputSchema: {
      type: "object" as const,
      properties: {
        namespace: { type: "string", description: "名前空間" },
        value: { type: "string", description: "ActionTrigger の enum 値 (例: webhook, mq)" },
        label: { type: "string", description: "UI 表示ラベル (日本語可)" },
      },
      required: ["namespace", "value", "label"],
    },
  },

  {
    name: "designer__add_db_operation_extension",
    description: "data/extensions/db-operations.json に DB 操作拡張を追加します。",
    inputSchema: {
      type: "object" as const,
      properties: {
        namespace: { type: "string", description: "名前空間" },
        value: { type: "string", description: "DbOperation の enum 値 (例: TRUNCATE, MERGE)" },
        label: { type: "string", description: "UI 表示ラベル (日本語可)" },
      },
      required: ["namespace", "value", "label"],
    },
  },

  {
    name: "designer__remove_extension",
    description: "拡張エントリを 1 件削除します。type に応じたファイルから該当エントリを取り除きます。",
    inputSchema: {
      type: "object" as const,
      properties: {
        type: {
          type: "string",
          enum: ["steps", "fieldTypes", "triggers", "dbOperations", "responseTypes"],
          description: "拡張種別",
        },
        namespace: { type: "string", description: "名前空間" },
        key: { type: "string", description: "steps / responseTypes 用キー" },
        value: { type: "string", description: "fieldTypes:kind / triggers:value / dbOperations:value" },
      },
      required: ["type"], // namespace は、steps / responseTypes で名前空間つきの拡張を消すときだけ使う (ほかの種類は読まない)
    },
  },

  {
    name: "designer__list_extensions",
    description: "data/extensions/ の全拡張 (steps / fieldTypes / triggers / dbOperations / responseTypes) を一括取得します。",
    inputSchema: { type: "object" as const, properties: {}, required: [] },
  },
];
