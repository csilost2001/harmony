// タブ管理・保存の操作 の MCP tool の定義。tools.ts が大きいので、分野ごとに分けた (#1611)。tools.ts が、もとの順序のまま `...tabTools,` で展開する。処理は handlers/ の同じ分野のファイル
export const tabTools = [
  // ── タブ管理・保存操作ツール ──

  {
    name: "designer__open_tab",
    description:
      "指定した画面またはテーブルをブラウザのタブで開きます。既に開いている場合はそのタブに切り替えます。",
    inputSchema: {
      type: "object" as const,
      properties: {
        screenId: {
          type: "string",
          description: "開く画面のID（designer__list_screens で取得）",
        },
        tableId: {
          type: "string",
          description: "開くテーブルのID（designer__list_tables で取得）",
        },
      },
      required: [],
    },
  },
  {
    name: "designer__close_tab",
    description: "指定したタブを閉じます。未保存の変更がある場合は force: true で強制閉じできます。",
    inputSchema: {
      type: "object" as const,
      properties: {
        tabId: {
          type: "string",
          description: "閉じるタブのID（designer__list_tabs で取得）",
        },
        force: {
          type: "boolean",
          description: "未保存の変更があっても強制的に閉じる（デフォルト: false）",
        },
      },
      required: ["tabId"],
    },
  },
  {
    name: "designer__list_tabs",
    description:
      "現在ブラウザで開いているタブの一覧と各タブの未保存状態を取得します。",
    inputSchema: {
      type: "object" as const,
      properties: {},
      required: [],
    },
  },
  {
    name: "designer__switch_tab",
    description: "指定したタブをアクティブにします。",
    inputSchema: {
      type: "object" as const,
      properties: {
        tabId: {
          type: "string",
          description: "アクティブにするタブのID（designer__list_tabs で取得）",
        },
      },
      required: ["tabId"],
    },
  },
  {
    name: "designer__save_screen",
    description:
      "ブラウザで開いている画面の未保存の編集を保存します。画面項目の編集セッションを保存し、タブの未保存の印を消します。ブラウザが無ければ未保存の編集は無いと答えます (人の編集セッションの作業コピーは、その人が画面で保存する。AI の書き込みは、その場でファイルに保存される)。",
    inputSchema: {
      type: "object" as const,
      properties: {
        screenId: {
          type: "string",
          description: "保存する画面のID",
        },
      },
      required: ["screenId"],
    },
  },
  {
    name: "designer__save_all",
    description:
      "未保存の印がある画面のタブを、まとめて保存します (save_screen と同じ)。ブラウザが無ければ未保存の編集は無いと答えます (人の編集セッションの作業コピーは、その人が画面で保存する。AI の書き込みは、その場でファイルに保存される)。",
    inputSchema: {
      type: "object" as const,
      properties: {},
      required: [],
    },
  },
];
