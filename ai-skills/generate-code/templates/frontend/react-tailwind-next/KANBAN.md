# React + Tailwind CSS + Next.js — カンバン (ビュー定義 kind = kanban) の生成ルール (#1636)

ビュー定義の `kind: "kanban"` に `kanban` (状態遷移・列・鍵・版・共通の口) があるとき、カードを引いて動かすカンバンを作る。
仕様: [docs/spec/view-definition.md「カンバン」](../../../../../docs/spec/view-definition.md)。見本: [golden-examples/kanban-react](../../../golden-examples/kanban-react/)。

**部品と設定は書き写さず、書き出す** (AI が列や遷移を読み違えないように):

```bash
npm run export:kanban -- <workspace-dir> --out <web>/components/kanban   # 部品 2 つと、カンバンごとの設定
npm run export:kanban -- <workspace-dir> --plan                          # 材料 (JSON) だけを見る
```

| 書き出すファイル | 中身 | 直してよいか |
|---|---|---|
| `Kanban.tsx` | 部品 (`'use client'`)。列・カード・引いて落とす・「移す先」の選択・失敗の知らせ・カードのリンク・読むだけのカード・携帯の幅の並べ方 | 直さない (雛形 [kanban/Kanban.tsx](kanban/Kanban.tsx) の写し) |
| `kanban-model.ts` | 判定 (列のまとめ・落とせる列・呼び出しの組み立て・読むだけか・カードのリンクの href) | 直さない (雛形 [kanban/kanban-model.ts](kanban/kanban-model.ts) の写し) |
| `<ビュー定義の id>.kanban.ts` | 設定 `export const <camelCase の id>Config: KanbanConfig` (列・状態の呼び名・人が引いて動かせる動きと呼び先・携帯の幅の並べ方・カードのリンク・読むだけの条件) | 直さない (設計を直して書き出し直す) |

終了コード 1 (点検の error がある) のとき、呼び先の決まらない動きは設定に入らない (その動きは落とせない)。error の内容を生成の報告に書く。

## 前提 (next/link)

部品は `next/link` の `Link` を使う (Next.js のアプリへ置く前提。ほかのルーターなら、`Kanban.tsx` の import を差し替える)。型検査 (`tsc`) で `next` の型が無い環境では、検査のときだけ `declare module 'next/link'` の型を用意する (Harmony 本体は試験用の代わり `frontend/src/test/stubs/next-link.tsx` を、vitest の alias と `tsconfig.test.json` の `paths` で向けている)。

## 画面への組み込み

カンバンを出す画面 (ページ) は、一覧の問い合わせ (ビュー定義の行を返す処理フローのアクション。`presentation.viewDefinitionId` で結んだ項目の `binding`) を読み、`Kanban` に渡す。
行は設定の `cardColumns`・`groupBy`・`keyColumn`・`versionColumn` の列を持つこと (ビュー定義の `columns[].name` の名前で)。

```tsx
'use client';
import { useCallback, useEffect, useState } from 'react';
import { Kanban } from '../components/kanban/Kanban';
import { boardKanbanConfig } from '../components/kanban/board-kanban.kanban';

export function BoardScreen() {
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const load = useCallback(async () => {
    const res = await fetch('/api/board'); // 一覧の問い合わせ (処理フローの httpRoute)
    if (res.ok) setRows((await res.json()).cards);
  }, []);
  useEffect(() => { void load(); }, [load]);
  return <Kanban config={boardKanbanConfig} rows={rows} reload={load} />;
}
```

- 認証の見出し (トークンなど) が要る口なら、`fetcher` に、見出しを付けて `fetch` を呼ぶ関数を渡す (部品は直さない)
- 行には、カードのリンクの引数の列 (`cardLink.args[].column`) と読むだけの条件の列 (`readOnlyWhen.column`) も入れる (ビュー定義の `columns[].name` の名前で)。無いと、リンクにならない (省けない引数の値が空) / 読むだけにならない
- 並び順は一覧の問い合わせの順 (ビュー定義の `sortDefaults` は問い合わせの `ORDER BY` に写す)

## 振る舞い (部品が持つ。生成のコードに書き足さない)

| 場面 | 振る舞い |
|---|---|
| 列 | 設定の `lanes` の順。1 列は `section` (見出し `h3` で名付け) で、その下の `role="list"` の直下は `listitem` だけ (`aria-required-children`)。ドラッグの受け口 (`dragover` / `drop`) は `section`。1 列に複数の状態をまとめたときは、カードに状態の呼び名を出す。どの列にも無い状態のカードは出さない |
| 引いて落とす | 落とせるのは、いまの状態からその列へ、人が起こせる遷移 (`manual`) があるときだけ (`dragover` を受けない列には落ちない) |
| 「移す先」 | 触れる端末とキーボード用。カードごとに、落とせる列だけを並べる。落とせる列が無いカードには出さない (引けない) |
| 呼び出し | `httpRoute` の method と path。パスの `:名前` は入力の値で埋め、残り (先の状態・版) は JSON の本文 (GET / DELETE は問い合わせの文字列) |
| 動かしている途中 | 仮の状態 (鍵 → 先の状態) を最新の `rows` に重ねて見せる (途中で届いた `rows` も出す)。呼び出しは 1 つずつで、途中でほかのカードを落とすと「動かしている途中です」と出して呼ばない |
| 成功 | 動かして見せたまま `reload()` で読み直す (新しい版を読む)。新しい `rows` が届くまで仮の状態を残す。読み直しが失敗しても戻さず「読み直せませんでした」とだけ出す |
| 409 (`code` が `TRANSITION_GUARD_FAILED`) | 仮の状態を消し、「条件に合わないので動かせません: <本文の message>」と出す (読み直さない) |
| ほかの 409 | 仮の状態を消し、「ほかの人か処理に先に動かされました。読み直しました」と出して `reload()` |
| ほかの失敗 | 仮の状態を消し、「動かせませんでした (<状態の番号>): <本文の message>」と出す (読み直さない) |
| 幅 (`narrowLayout`) | `stack` (既定): 携帯の幅では列を縦に並べる (`flex-col`)、`md` 以上で横 (`md:flex-row`、はみ出す分は横に送る)。`scroll`: 携帯の幅でも列を横に並べ (`flex-row`)、スナップ付き (`snap-x snap-mandatory`、列は `snap-start`・幅 85%。md 以上はスナップなし `md:snap-none`) で横に送る |
| 押すもの | 「移す先」の選択とカードのリンクの面は、`narrowLayout` に依らず、いつも 44px (`min-h-11`) 以上 |
| カードのリンク (`cardLink`) | カードの文字をまとめた `next/link` の `Link` (`href`) を付け (basePath を守り、ページを読み直さずに遷移する。行のリンクの `<Link href>` と同じ)、リンクの面をカード全体に広げる (`after:absolute after:inset-0`。「移す先」は `z-10` でリンクの外・上)。href は行の値で画面の path の `:名前` を埋め (`encodeURIComponent`)、path に無い引数は `?名前=値`。省ける `:名前?` が空なら前の `/` ごと消す。道の区切りの途中の `:名前` (`item-:名前`) も埋める (shared の `buildScreenHref` と同じ解釈)。省けない引数の値が空の行・値が物 (オブジェクト・Date・配列) の行はリンクにしない (描画は止めない)。リンクにも「読むだけ」(`sr-only`) を添える。リンクは既定のドラッグにしない (`draggable="false"`。引くのはカード) |
| 読むだけのカード (`readOnlyWhen`) | `values` が無ければ列の値が真 (JavaScript の truthy。偽は 空の文字・0・false・null・undefined)、あればそのどれかと厳密に等しい行。引けない (`draggable="false"`)・「移す先」を出さない・落としても呼ばない・錠の印 (`role="img"` `aria-label="読むだけ (動かせません)"`)・`data-read-only="true"`。リンクは付く。見た目の決まりで、守りは呼び先の処理フロー |

## サーバの側 (処理フローの生成。SKILL.md Step 3-A)

- 呼び先のアクション (遷移の `processFlowId`、または `kanban.moveAction`) は、ふつうの処理フローとして生成する。版が合わなければ 409 を返す (例: `UPDATE ... WHERE id = @inputs.id AND version = @inputs.version` の `affectedRowsCheck` → `409-conflict`)。失敗の本文は JSON の `{ code, message }` (部品が `code` で知らせ方を分け、`message` を添える)
- 人でない遷移を断る (403) のは呼び先の処理フローの工程 (harbor の `card-transition` の `agentOnlyTransition`)。画面が落とせないのは見た目の決まりで、守りではない
- 状態のカラムの更新は、状態遷移の store を通す (STATE_MACHINE.md)。遷移の表に無い動き・条件の式が偽の動きは 409
