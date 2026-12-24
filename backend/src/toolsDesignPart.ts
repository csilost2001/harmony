// 設計の一部だけを読む・直す MCP tool の定義 (#1800)。処理は handlers/designPart.ts。仕様: docs/spec/mcp-design-access.md「設計の一部だけを読む・直す」
const PART_KIND_ENUM = ["screen", "table", "processFlow", "businessFlow", "report", "view", "viewDefinition", "sequence", "pageLayout", "genericDefinition", "techStack", "layoutComponent", "erLayout"];

const PATH_HELP =
  "場所の書き方: \"/columns/[id=col-price]/name\" (配列の中を欄 id で指す。[physicalName=price] のように、ほかの欄でも指せる)・" +
  "\"/layout/nodes/**[id=btn-save]\" (入れ子のどの深さでも id で探す)・\"/columns/2\" (番号。0 から)・\"/columns/-\" (配列の最後。入れるときだけ)。" +
  "欄の名前の / は ~1、~ は ~0 と書く。当たるものが無い・2 つ以上当たるときは断る。並べ替えで別のものを指さないよう、番号より ID で指す";

const target = {
  kind: { type: "string", enum: PART_KIND_ENUM, description: "設計の種類。screen (画面項目 items・部品の木 layout)・table (列 columns・制約 constraints・インデックス indexes)・layoutComponent (独自部品)・techStack・erLayout (ER 図の配置。positions・logicalRelations) は id が要らない・genericDefinition (definitionKind と、id に名前)" },
  id: { type: "string", description: "設計の ID (genericDefinition は名前。techStack・erLayout は省く)" },
  definitionKind: { type: "string", description: "genericDefinition のときの種類 (message / domain-type など)" },
};

export const designPartTools = [
  {
    name: "designer__get_design_part",
    description:
      "大きい設計の一部だけを読む (種類・ID・場所)。直すために全体を読まなくてよい。返りの version を、designer__patch_design の baseVersion に渡す。" +
      "outline: true で、値の代わりに形 (配列は 1 つずつの id・名前、物は欄ごとの型) を返す (どこに何があるかを見渡すとき)。値が大きすぎるときも形を返す。" +
      `場所は原本の JSON の道。${PATH_HELP}。`,
    inputSchema: {
      type: "object" as const,
      properties: {
        ...target,
        path: { type: "string", description: "読む場所 (省略・\"\" は全体。大きい設計は outline: true と一緒に)" },
        outline: { type: "boolean", description: "true で、値でなく形だけを返す" },
      },
      required: ["kind"],
    },
  },
  {
    name: "designer__patch_design",
    description:
      "設計の一部だけを直す (全体を送り直さない)。ops は操作の並び: insert (入れる)・replace (替える)・remove (消す)・move (動かす。from から path へ)。1 回の ops は、全部できるか全部しないか。" +
      "既定は予行 (apply: true で保存)。予行の返りの applyWith は、そのまま保存に渡せる引数。返りは、変わった所 (changed) と、この変更で増えたスキーマ違反 (addedSchemaErrors)・要確認 (addedCheckIssues。参照切れなど)・id の重なりだけで、全体は返さない。" +
      "保存には baseVersion (designer__get_design_part などの返りの version) が要る。いまの版と違っても、直す場所と、場所を指す手がかり (指した ID の要素・その並び・親) がその間に変わっていなければ、いまの中身に当てる (ほかの変更と両方が残る。返りに merged: true と、読んだあとに変わっていた場所 changedSinceRead)。変わっていれば、書かずに断る。配列の中を番号だけで指した操作は、版が違えば必ず断る。" +
      "ID (設計の id・画面項目や列の id・uuid) を変える操作は断る (改名は designer__rename_entity・designer__rename_screen_item。参照もまとめて直る)。" +
      "対象: 画面 (items・layout・refreshIntervalSeconds・stream)・テーブル・処理フロー・業務フロー・帳票・ビュー・ビュー定義・シーケンス・ページレイアウト・汎用定義・技術スタック・独自部品・ER 図の配置。" +
      `${PATH_HELP}。insert / move の先を番号か [id=…] で指したときは、その前に入る (後ろは where: "after")。` +
      "例: 列を 1 つ足す { op: \"insert\", path: \"/columns/[id=col-name]\", where: \"after\", value: { id, physicalName, name, dataType } }・" +
      "項目を 1 つ直す { op: \"replace\", path: \"/items/[id=userName]/label\", value: \"氏名\" }・" +
      "部品を 1 つ動かす { op: \"move\", from: \"/layout/nodes/**[id=btn-save]\", path: \"/layout/nodes/**[id=btn-cancel]\", where: \"after\" }。",
    inputSchema: {
      type: "object" as const,
      properties: {
        ...target,
        ops: {
          type: "array",
          description: "操作の並び (100 個まで)。前から順に当てる (前の操作のあとの中身で、次の場所を探す)",
          items: {
            type: "object",
            properties: {
              op: { type: "string", enum: ["insert", "replace", "remove", "move"] },
              path: { type: "string", description: "直す場所 (move は動かす先)" },
              value: { description: "insert / replace の値" },
              from: { type: "string", description: "move の元の場所" },
              where: { type: "string", enum: ["before", "after"], description: "insert / move の先を、配列の 1 つで指したとき、その前 (既定) か後ろか" },
            },
            required: ["op", "path"],
          },
        },
        baseVersion: { type: "string", description: "読んだときの版 (designer__get_design_part・その種類の読む道具の返りの version / _version)。保存には要る" },
        apply: { type: "boolean", description: "true で保存。省略時は予行 (何も書かない)" },
        overwrite: { type: "boolean", description: "true で、版を確かめずに、いまの中身に当てて保存する (ほかの変更を消してよいと決めたときだけ)" },
      },
      required: ["kind", "ops"],
    },
  },
];
