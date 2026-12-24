// 画面フロー図 (画面・遷移) の操作 の MCP tool の定義。tools.ts が大きいので、分野ごとに分けた (#1611)。tools.ts が、もとの順序のまま `...flowDiagramTools,` で展開する。処理は handlers/ の同じ分野のファイル
export const flowDiagramTools = [
  // ── フロー図操作ツール ──

  {
    name: "designer__list_screens",
    description:
      "プロジェクトに登録されている画面 (Screen) の一覧を取得します (ブラウザ不要)。purpose で page (画面遷移図対象) / gadget (PageLayout 部品) を絞り込めます (RFC #1021)。",
    inputSchema: {
      type: "object" as const,
      properties: {
        // RFC #1021 pl-6 (Codex D-6): purpose filter 追加
        purpose: {
          type: "string",
          enum: ["page", "gadget"],
          description: "省略時は全件返却。'page' = 通常画面のみ、'gadget' = PageLayout 部品のみ",
        },
      },
      required: [],
    },
  },
  {
    name: "designer__add_screen",
    description:
      "フロー図に新しい画面ノードを追加します。ブラウザが開いていれば即時反映され、開いていなくてもファイルに直接書きます (フロー図の位置は、既存の画面と重ならない所へ自動配置)。" +
      " 新しい画面は、画面名の見出しだけを置いた業務部品レイアウト (layout) を持ちます。画面の中身は designer__set_screen_layout で設定してください。",
    inputSchema: {
      type: "object" as const,
      properties: {
        id: { type: "string", description: "画面 ID (kebab-case の英単語。例: customer-list)。省略時は仮の ID (scr-<8桁>) で作り、返りに仮の ID であることと、変える道具 (designer__rename_entity) を出す。すでにある ID・形の違う ID は断る。" },
        name: {
          type: "string",
          description: "画面名（例: 顧客一覧）",
        },
        type: {
          type: "string",
          enum: ["login","dashboard","list","detail","form","search","confirm","complete","error","modal","wizard","other"],
          description: "画面種別。省略時は other",
        },
        path: {
          type: "string",
          description: "想定URL（例: /customers）。省略可。",
        },
        position: {
          type: "object",
          properties: {
            x: { type: "number" },
            y: { type: "number" },
          },
          description: "フロー図上の配置座標。省略時は自動配置。",
        },
        purpose: {
          type: "string",
          enum: ["page", "gadget"],
          description: "Screen 用途種別 (RFC #1021)。'page'（デフォルト）= 通常画面、'gadget' = PageLayout の region に割り当てる自律部品。",
        },
      },
      required: ["name"],
    },
  },
  {
    name: "designer__update_screen",
    description:
      "既存画面のメタ情報 (名前・種別・説明・想定URL・purpose・pageLayoutId) を更新します。ブラウザが無くてもファイルに直接書きます。",
    inputSchema: {
      type: "object" as const,
      properties: {
        screenId: {
          type: "string",
          description: "更新対象の画面ID（list_screens で取得）",
        },
        name: { type: "string", description: "新しい画面名" },
        type: {
          type: "string",
          enum: ["login","dashboard","list","detail","form","search","confirm","complete","error","modal","wizard","other"],
          description: "新しい画面種別",
        },
        description: { type: "string", description: "新しい説明" },
        path: { type: "string", description: "新しい想定URL (purpose=gadget の場合は省略可)" },
        purpose: {
          type: "string",
          enum: ["page", "gadget"],
          description: "Screen 用途種別 (RFC #1021)。'page'=通常画面 / 'gadget'=PageLayout の region に配置する自律部品",
        },
        pageLayoutId: {
          type: "string",
          description: "本 Screen が使用する PageLayout の ID (purpose=page のみ意味、空文字または null で解除)",
        },
      },
      required: ["screenId"],
    },
  },
  {
    name: "designer__remove_screen",
    description:
      "画面をフロー図から削除します。関連する遷移エッジとデザインデータも削除されます。ブラウザが無くても動きます。",
    inputSchema: {
      type: "object" as const,
      properties: {
        screenId: {
          type: "string",
          description: "削除する画面ID",
        },
      },
      required: ["screenId"],
    },
  },
  {
    name: "designer__add_edge",
    description:
      "2つの画面間に遷移エッジを追加します。ブラウザが無くても動きます。遷移の id は <遷移元>--<遷移先> (同じ組の 2 つ目から --2 …)。",
    inputSchema: {
      type: "object" as const,
      properties: {
        source: {
          type: "string",
          description: "遷移元の画面ID",
        },
        target: {
          type: "string",
          description: "遷移先の画面ID",
        },
        label: {
          type: "string",
          description: "遷移ラベル（例: 詳細ボタン）。省略可。",
        },
        trigger: {
          type: "string",
          enum: ["click","submit","select","cancel","auto","back","other"],
          description: "遷移トリガー。省略時は click",
        },
      },
      required: ["source", "target"],
    },
  },
  {
    name: "designer__remove_edge",
    description:
      "遷移エッジを削除します。ブラウザが無くても動きます。",
    inputSchema: {
      type: "object" as const,
      properties: {
        edgeId: {
          type: "string",
          description: "削除するエッジID（get_flow で取得）",
        },
      },
      required: ["edgeId"],
    },
  },
  {
    name: "designer__get_flow",
    description:
      "フロー図全体のデータ（全画面・全遷移エッジ）をJSON形式で取得します。プロジェクトの全体像を把握する際に使います。ブラウザが無くても動きます。",
    inputSchema: {
      type: "object" as const,
      properties: {},
      required: [],
    },
  },
  {
    name: "designer__navigate_screen",
    description:
      "ブラウザを指定画面のデザイナーへ遷移させます。画面のデザインを編集する前に呼びます。",
    inputSchema: {
      type: "object" as const,
      properties: {
        screenId: {
          type: "string",
          description: "遷移先の画面ID",
        },
      },
      required: ["screenId"],
    },
  },
];
