// 画面レイアウト (業務部品の木) と独自部品 の MCP tool の定義。tools.ts が大きいので、分野ごとに分けた (#1611)。tools.ts が、もとの順序のまま `...screenLayoutTools,` で展開する。処理は handlers/ の同じ分野のファイル
export const screenLayoutTools = [
  // ── 画面レイアウト (業務部品の木) と独自部品 ──

  {
    name: "designer__get_screen_layout",
    description:
      "画面の業務部品の木 (layout)・画面項目 (items)・検証結果 (issues) を取得します。" +
      "layout は section / form / search-panel / table / field / button 等の部品の入れ子で、field / table / button は itemRef で items を参照します。" +
      "type=component の部品は独自部品 (このワークスペース専用の部品) の参照 (componentRef + args) です。仕様: docs/spec/screen-layout.md",
    inputSchema: {
      type: "object" as const,
      properties: { screenId: { type: "string", description: "画面 ID (kebab-case)" } },
      required: ["screenId"],
    },
  },
  {
    name: "designer__set_screen_layout",
    description:
      "画面の layout (業務部品の木) を保存します。items を渡すと画面項目も置き換え、省略すると既存の items を保持します。" +
      "検証結果 (重複 ID・存在しない項目・置けない位置・未設定の差し込み口など) は保存を妨げず、counts と issues で返します。",
    inputSchema: {
      type: "object" as const,
      properties: {
        screenId: { type: "string", description: "画面 ID (kebab-case)" },
        layout: { type: "object", description: "{ version: 1, nodes: LayoutNode[] }。link / button の props.params (行き先の道の :名前 に入れる値: 定数・@route.<名前>・@item.<画面項目>)・どの部品にも props.hideOn (narrow / medium / wide。その幅では出さない)・部品の意味の欄 (#1859。色・px は書かない): props.emptyText / emptyAction { label, screenRef? } (table・field・component)・loading (skeleton / spinner)・loadingText (table・field・section・form・component)・longText (wrap / clamp)・maxLines (1–20) (field・text・table・heading)・importance (high / normal / low)。見た目の値はプロジェクトの汎用定義 design-tokens (definitionKind: \"design-tokens\")" },
        items: { type: "array", description: "画面項目 (省略時は既存を保持)。一覧の presentation.selection (single で行を選べる。ボタンのイベントの argumentMapping は @screen.<画面>.item.<一覧>.selectedRow.<道> でその行の値を渡す)・presentation.rowLink { screenRef, params?: 名前 → @row.<道> など, column? }・絞り込みの入力は binding { kind: \"queryParam\", path: 読むアクションの入力の名前 }", items: { type: "object" } },
        refreshIntervalSeconds: { type: ["integer", "null"], minimum: 1, description: "画面を開いている間、表示する値を読み直す間隔 (秒、1 以上)。null で取り除く。省略時は既存を保持" },
        stream: { type: ["object", "null"], description: "画面の流し (SSE) と出来事ごとの描き直し { processFlowId, actionId, on: [{ event, set?: [{ target, from }], reload? }], query?: { 名前: 定数 | @route.<名前> | @item.<画面項目> }, liveTarget?: つながっているかを渡す先, fallback?: { useRefreshInterval?, retryAfterSeconds? } }。null で取り除く。省略時は既存を保持" },
      },
      required: ["screenId", "layout"],
    },
  },
  {
    name: "designer__list_layout_components",
    description:
      "独自部品の定義一覧を、使用箇所 (画面・他の独自部品) と定義の検証結果つきで取得します。" +
      "保存の形は 2 つ (1 つのファイル layout-components.json か、1 件 1 ファイル layout-components/<id>.json)。どちらでも同じ一覧が返り、返りの storage.mode で形が分かります。" +
      "独自部品は部品の木の断片に名前と差し込み口 (params: text / item / screen) を付けたもので、テンプレート内の {{paramId}} が画面側の args で置き換わります。" +
      "仕様: docs/spec/layout-components.md",
    inputSchema: { type: "object" as const, properties: {}, required: [] },
  },
  {
    name: "designer__save_layout_component",
    description:
      "独自部品を 1 件追加または置換します (id で照合、他の部品には触れません)。" +
      "定義にエラー (ID 不正・未定義の差し込み口の使用・循環など) があると保存しません。",
    inputSchema: {
      type: "object" as const,
      properties: {
        component: { type: "object", description: "{ id (kebab-case), label, description?, category?, params: [{id,label,kind,default?}], nodes: LayoutNode[], implementation? }。" +
            "implementation: { kind: \"handwritten\", module: 生成するアプリの根からの相対の道, export?: 部品の名前 } を付けると手書きの部品 (生成しない。nodes は画面デザイナでの見た目で、空でもよい)" },
      },
      required: ["component"],
    },
  },
  {
    name: "designer__delete_layout_component",
    description: "独自部品を削除します。",
    inputSchema: {
      type: "object" as const,
      properties: {
        componentId: { type: "string", description: "独自部品の ID" },
        force: { type: "boolean", description: "true で、使用中でも削除する (使っている画面・部品は「定義が見つかりません」になる)" },
      },
      required: ["componentId"],
    },
  },
  {
    name: "designer__migrate_layout_components",
    description:
      "独自部品の保存の形を移します。to: \"split\" で 1 件 1 ファイル (layout-components/<id>.json。並び順は各ファイルの order。枝を分けて別々の部品を直しても git の取り込みがぶつからない)、" +
      "to: \"single\" で 1 つのファイル (layout-components.json。前の形) に戻します。既定は予行 (書かずに、書くファイル・消すファイルを返す)。実行するには apply: true を付けます。" +
      "部品の中身と並びは変わりません。消すファイルの直前の内容は保存前の版に残ります。両方の形がある (移しかけ) ときも、これで片付けます (同じ id は新しい形の中身を残す)。" +
      "種類をまとめて移す designer__migrate_storage の only: [\"layout-components\"] と同じです。仕様: docs/spec/layout-components.md「保存の形」",
    inputSchema: {
      type: "object" as const,
      properties: {
        to: { type: "string", enum: ["split", "single"], description: "移す先の形。split = 1 件 1 ファイル / single = 1 つのファイル" },
        apply: { type: "boolean", description: "true で実際に書く (既定は予行)" },
      },
      required: ["to"],
    },
  },
];
