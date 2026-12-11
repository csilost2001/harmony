# カンバンの見本 (kanban-react。#1636)

harbor のボード (S2) を縮めた設計 ([design.json](design.json)) から、`npm run export:kanban` が書き出す React の部品と設定の見本。

| ファイル | 中身 |
|---|---|
| [design.json](design.json) | 設計 (テーブル card・状態遷移 CardState・処理フロー card-transition (共通の口) と card-complete (遷移の処理)・画面 card-detail (カードのリンク先)・ビュー定義 board-kanban) |
| [generated/Kanban.tsx](generated/Kanban.tsx) / [generated/kanban-model.ts](generated/kanban-model.ts) | 部品 (雛形 `templates/frontend/react-tailwind-next/kanban/` の写し) |
| [generated/board-kanban.kanban.ts](generated/board-kanban.kanban.ts) | 設定 (列 7 つ・カードのリンク `/cards/:cardId`・読むだけの条件 (担当 `claimedBy` が真)・携帯の幅は縦に積む (既定)。「人の手が要る」= 判断待ち + 止まった、「レビュー」= レビュー待ち + レビュー中。人が起こせる遷移 (`manual`) だけが動き) |

- 見本の照合: `backend/src/kanbanGen.golden.test.ts` (設定は `generateKanbanConfig` と同じ・部品は雛形と同じ・書き出しの道具も同じものを書く)。道具を意図して変えたら `UPDATE_GOLDEN=1 npm --prefix backend test -- kanbanGen` で書き直し、部品は雛形から写し直す
- 動かす試験: `frontend/src/utils/generatedKanban.test.tsx` (列のまとめ・行ける列だけに落とせる・呼び出しの形・409 で元に戻して読み直す・「移す先」・携帯の幅で縦 / 横に送る / タブで切り替える・カードのリンクの href と encode・読むだけのカード・44px・見た目の CSS 変数と描く関数と印 (#1691)・カードごとの操作 (リンクの外・押してもリンクもドラッグも動かない・Tab の順。#1696)・axe)
- 型の試験: `backend/src/kanbanGen.golden.test.ts` が、部品と設定と、描く関数・印・`tabs`・カードごとの操作 (`renderCardActions`。#1696) を使う画面の例を、生成先の厳しい型検査 (`strict` + `exactOptionalPropertyTypes`) で通す (#1691)
- 材料と点検の試験: `shared/src/kanbanGen.test.ts`
- 部品は `next/link` を使う。frontend は Next.js を持たないので、試験と型検査は `frontend/src/test/stubs/next-link.tsx` (vitest の alias と `tsconfig.test.json` の paths) で代える
