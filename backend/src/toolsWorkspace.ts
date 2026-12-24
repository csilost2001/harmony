// ワークスペース管理の MCP tool の定義 (#671)。tools.ts が大きくなったので分けた (順序は tools.ts の同じ位置に展開する)。
// 版の確認 (designer__check_harmony_update) もここ: この Harmony 自身の情報で、設計のデータとは別 (#1577)。
import { scaffoldTools } from "./toolsScaffold.js";

export const workspaceTools = [
  {
    name: "designer__workspace_list",
    description: "最近使ったワークスペースの一覧と、いま開いているものを返します。lockdown は固定モード (起動時に DESIGNER_DATA_DIR で決めた) か。",
    inputSchema: { type: "object" as const, properties: {}, required: [] },
  },
  {
    name: "designer__workspace_status",
    description: "いま開いているワークスペースの絶対パス・名前・固定モードか (lockdown) と、この Harmony の版 (harmony: version・commit・branch・dirty・builtAt・source) を返します。配布 image がどのブランチ・commit から作られたかが分かります。ネットワークは使いません。",
    inputSchema: { type: "object" as const, properties: {}, required: [] },
  },
  {
    name: "designer__check_harmony_update",
    description:
      "この Harmony が、GitHub の最新の main より古くないかを確かめます (画面「連携と運用 → 版と更新」の「更新を確認する」と同じ。GitHub へ読み取りの問い合わせをします)。" +
      "status: current (最新) / behind (main より behindBy commit 古い) / unknown (確かめられない)。配布 image は、作ったときの commit (build-info.json) と main を比べます。",
    inputSchema: { type: "object" as const, properties: {}, required: [] },
  },
  {
    name: "designer__workspace_open",
    description: "path か id で指したワークスペースを開き、最近使った一覧に載せます (あれば更新)。init=true なら、path のフォルダを作り harmony.json を初期化してから開きます。固定モード (lockdown) では断ります。",
    inputSchema: {
      type: "object" as const,
      properties: {
        path: { type: "string", description: "ワークスペースの絶対パス。id とどちらか一方が必須。" },
        id: { type: "string", description: "最近使った一覧のワークスペースの id。path とどちらか一方。" },
        init: { type: "boolean", description: "true なら、path のフォルダを作り harmony.json を初期化してから開きます (path 必須)。" },
        dataDir: { type: "string", description: "init=true 時のデータディレクトリ名 (省略時: 'harmony')。harmony.json の dataDir フィールドに設定されます。" },
      },
      required: [],
    },
  },
  {
    name: "designer__workspace_inspect",
    description: "path のフォルダを開けるかを調べます (書きません)。status: 'ready' (harmony.json がスキーマに合う) / 'needsInit' (harmony.json が無い) / 'notFound' (フォルダが無い) / 'invalid' (harmony.json が壊れている・スキーマに合わない)。",
    inputSchema: {
      type: "object" as const,
      properties: {
        path: { type: "string", description: "判定対象の絶対パス" },
      },
      required: ["path"],
    },
  },
  {
    name: "designer__workspace_close",
    description: "いま開いているワークスペースを閉じます (開いているものが無い状態にする)。固定モード (lockdown) では断ります。",
    inputSchema: { type: "object" as const, properties: {}, required: [] },
  },
  {
    name: "designer__workspace_remove",
    description: "最近使った一覧からワークスペースを外します (フォルダとファイルは消しません)。固定モード (lockdown) では断ります。",
    inputSchema: {
      type: "object" as const,
      properties: {
        id: { type: "string", description: "最近使った一覧のワークスペースの id" },
      },
      required: ["id"],
    },
  },
  // 開発コンテナの雛形の更新 (record_scaffold / get_scaffold_update。定義は toolsScaffold.ts)
  ...scaffoldTools,
];
