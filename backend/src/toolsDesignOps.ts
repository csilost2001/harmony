// #1804 で足した MCP tool の定義 (設計を写す・細かい直し・書き出し)。処理は handlers/designCopy.ts・handlers/designOps.ts。
// 仕様: docs/spec/mcp-design-access.md「設計を写す」「細かい直しの道具」「書き出す道具の書き先」
const COPY_KIND_ENUM = ["screen", "table", "processFlow", "businessFlow", "report", "view", "viewDefinition", "sequence", "pageLayout", "genericDefinition", "layoutComponent"];

export const designOpsTools = [
  {
    name: "designer__copy_design",
    description:
      "設計 1 件を、新しい ID で写します (画面・テーブル・処理フロー・業務フロー・帳票・DB のビュー・ビュー定義・シーケンス・ページレイアウト・汎用定義・独自部品)。" +
      "uuid は入れ子の中までふり直し、名前は「<元の名前> のコピー」(name で変えられる)。テーブルは物理名も変える (physicalName。省略は <元の物理名>_copy)。" +
      "ほかの設計への参照は元のまま残します (参照先は写しません)。元の設計自身を指す参照 (写した画面の「自分に戻る」など) は selfReferences で選びます: copy (既定。写した設計を指す) / original (元を指したまま)。" +
      "保存前の版・承認・変更の記録・レビューのコメント・マーカー・(画面の) 遷移は写しません (返りの notCopied)。" +
      "既定は予行 (何も書かずに、付け替える自己参照の場所と件数・元のまま残すほかの設計への参照の件数・増えるスキーマ違反と、保存にそのまま渡せる applyWith を返す)。apply: true で書きます。" +
      "書き込みは、その種類の作る道具と同じ (同じ ID があれば断る・一覧の登録・画面への知らせ)。返りの version は、続けて designer__patch_design で直すときの baseVersion。",
    inputSchema: {
      type: "object" as const,
      properties: {
        kind: { type: "string", enum: COPY_KIND_ENUM, description: "設計の種類" },
        id: { type: "string", description: "元の設計の ID (汎用定義は名前)" },
        definitionKind: { type: "string", description: "汎用定義のときの種類 (message / constants など)" },
        newId: { type: "string", description: "写した設計の ID (kebab-case。汎用定義は新しい名前)。同じ ID がすでにあれば断る" },
        name: { type: "string", description: "写した設計の名前 (省略は「<元の名前> のコピー」)" },
        physicalName: { type: "string", description: "テーブルのときだけ: 写したテーブルの物理名 (省略は <元の物理名>_copy)" },
        selfReferences: { type: "string", enum: ["original", "copy"], description: "元の設計自身を指す参照 (自己参照) を、写した設計へ替える (copy。既定) か、元のまま残す (original) か" },
        apply: { type: "boolean", description: "true で書く。省略時は予行 (何も書かない)" },
      },
      required: ["kind", "id", "newId"],
    },
  },
  {
    name: "designer__get_er_layout",
    description:
      "ER 図の配置 (テーブルの位置 positions と、外部キーの無い論理リレーション logicalRelations) を返します。返りの _version を、designer__save_er_layout・designer__patch_design (kind: \"erLayout\") の baseVersion に渡します。",
    inputSchema: { type: "object" as const, properties: {}, required: [] },
  },
  {
    name: "designer__save_er_layout",
    description:
      "ER 図の配置を丸ごと置き換えます (layout は designer__get_er_layout の返りの形。positions のキーはテーブルの id)。テーブル 1 つの位置や論理リレーション 1 本だけを直すなら designer__patch_design (kind: \"erLayout\"。例: { op: \"replace\", path: \"/positions/orders\", value: { x: 100, y: 200 } })。",
    inputSchema: {
      type: "object" as const,
      properties: { layout: { type: "object", description: "ER 図の配置 { positions: { <テーブルの id>: { x, y } }, logicalRelations: [{ id, sourceTableId, targetTableId, cardinality, label? }] }" } },
      required: ["layout"],
    },
  },
  {
    name: "designer__update_edge",
    description:
      "画面フローの遷移 1 本を直します (遷移元 source・遷移先 target・ラベル label・きっかけ trigger のうち、渡した欄だけ)。遷移の id と画面フローの線の形はそのまま (消して足し直さなくてよい)。label は null か空文字で消します。ブラウザが無くても動きます。",
    inputSchema: {
      type: "object" as const,
      properties: {
        edgeId: { type: "string", description: "直す遷移の id (designer__get_flow で取得)" },
        source: { type: "string", description: "遷移元の画面 ID" },
        target: { type: "string", description: "遷移先の画面 ID" },
        label: { type: ["string", "null"], description: "遷移のラベル (null か空文字で消す)" },
        trigger: { type: "string", enum: ["click", "submit", "select", "cancel", "auto", "back", "other"], description: "遷移のきっかけ" },
      },
      required: ["edgeId"],
    },
  },
  {
    name: "designer__move_action",
    description:
      "処理フローのアクションの並びを変えます。動かす先は before (このアクションの前へ)・after (このアクションの後ろへ)・toIndex (0 から数えた位置) のどれか 1 つ。" +
      "中では designer__patch_design の move を当てるので、既定は予行 (apply: true で保存)、保存には baseVersion (designer__get_process_flow の _version か、予行の返りの version) が要ります。返りも designer__patch_design と同じ形です。",
    inputSchema: {
      type: "object" as const,
      properties: {
        processFlowId: { type: "string", description: "処理フローの ID" },
        actionId: { type: "string", description: "動かすアクションの id" },
        before: { type: "string", description: "このアクションの前へ動かす (アクションの id)" },
        after: { type: "string", description: "このアクションの後ろへ動かす (アクションの id)" },
        toIndex: { type: "number", description: "0 から数えた、動かす先の位置" },
        baseVersion: { type: "string", description: "読んだときの版 (保存には要る)" },
        apply: { type: "boolean", description: "true で保存。省略時は予行" },
        overwrite: { type: "boolean", description: "true で、版を確かめずに、いまの中身に当てて保存する" },
      },
      required: ["processFlowId", "actionId"],
    },
  },
  {
    name: "designer__resolve_review_comments",
    description:
      "レビューのコメント (指摘のスレッド) を、解決済みにします (resolved: false で未解決に戻す)。reply を渡すと、直した内容などの返事を添えてから解決済みにします。" +
      "threadIds は designer__list_review_comments の threads[].id。記録は「AI」の操作として残ります。",
    inputSchema: {
      type: "object" as const,
      properties: {
        threadIds: { type: ["array", "string"], items: { type: "string" }, description: "スレッドの id (1 つなら文字だけでもよい。50 件まで)" },
        resolved: { type: "boolean", description: "true で解決済み (既定)、false で未解決に戻す" },
        reply: { type: "string", description: "添える返事 (省略可)" },
      },
      required: ["threadIds"],
    },
  },
  {
    name: "designer__export_design_document",
    description:
      "設計書 (画面の「設計書」と同じ内容) を、Word (docx)・Excel (xlsx)・HTML のファイルに書き出します。書き先は作業先のワークスペースの .harmony-exports/ だけです (git には載りません。ほかの場所は選べません)。" +
      "返りに、書いたファイルの道 (path・absolutePath) と大きさ・章の数・要確認の件数。図と画面の紙面の見本は Word・Excel には入りません (HTML には入ります)。中身を読むだけなら designer__get_design_document。",
    inputSchema: {
      type: "object" as const,
      properties: {
        format: { type: "string", enum: ["docx", "xlsx", "html"], description: "書き出す形 (既定は docx)" },
        fileName: { type: "string", description: "ファイル名だけ (フォルダは含めない。拡張子は省ける。省略は <ワークスペースの id>-design-document)" },
        version: { type: "string", description: "表紙に載せる版 (省略は -)" },
        includeContent: { type: "boolean", description: "true で、小さいファイル (1 MB まで) は返りでも中身を渡す (3 つ目の resource の blob。base64)。ファイルを読める所に居ない AI (コンテナの外など) のため。大きいときは場所だけ" },
      },
      required: [],
    },
  },
  {
    name: "designer__get_approval_status",
    description:
      "設計の承認の状態を読みます (読み取りだけ)。status: none (未申請) / draft (下書き) / review (承認待ち) / approved (承認済み) / rejected (差し戻し) / stale (承認後に変更)。" +
      "最後の操作 (誰が・いつ・理由)、差し戻しの理由、前の承認の控えがあるか (hasSnapshot) を返します。kind と id を省くと、承認の記録のある設計をすべて返します。" +
      "承認と差し戻しは人だけの操作で、AI の道具はありません。承認を頼むのは designer__request_approval。",
    inputSchema: {
      type: "object" as const,
      properties: {
        kind: { type: "string", enum: ["screen", "table", "processFlow", "businessFlow", "report", "sequence", "view", "viewDefinition"], description: "設計の種類 (id と一緒に指定。省略ですべて)" },
        id: { type: "string", description: "設計の id" },
      },
      required: [],
    },
  },
  {
    name: "designer__request_approval",
    description:
      "設計の承認を、理由をつけて人に頼みます (状態を「承認待ち」にする)。人のホームの「今日やること」に理由つきで出て、人は変わった所を見て承認か差し戻しをします。" +
      "頼めるのは 下書き・差し戻し・承認後に変更 の設計です (すでに承認待ち・承認済みで変わっていないものは断ります)。" +
      "AI ができるのは頼むことだけで、承認・差し戻しはできません (その道具はありません)。reason には、何をなぜ変えたかを人が読める言葉で書きます (1000 字まで)。",
    inputSchema: {
      type: "object" as const,
      properties: {
        kind: { type: "string", enum: ["screen", "table", "processFlow", "businessFlow", "report", "sequence", "view", "viewDefinition"], description: "設計の種類" },
        id: { type: "string", description: "設計の id" },
        reason: { type: "string", description: "承認を頼む理由 (例: 在庫の少ない商品だけに絞れるよう、絞り込みを足しました)" },
      },
      required: ["kind", "id", "reason"],
    },
  },
];
