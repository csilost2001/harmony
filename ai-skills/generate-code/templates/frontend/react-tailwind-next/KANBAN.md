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
| `Kanban.tsx` | 部品 (`'use client'`)。列・カード・引いて落とす・「移す先」の選択・失敗の知らせ | 直さない (雛形 [kanban/Kanban.tsx](kanban/Kanban.tsx) の写し) |
| `kanban-model.ts` | 判定 (列のまとめ・落とせる列・呼び出しの組み立て) | 直さない (雛形 [kanban/kanban-model.ts](kanban/kanban-model.ts) の写し) |
| `<ビュー定義の id>.kanban.ts` | 設定 `export const <camelCase の id>Config: KanbanConfig` (列・状態の呼び名・人が引いて動かせる動きと呼び先) | 直さない (設計を直して書き出し直す) |

終了コード 1 (点検の error がある) のとき、呼び先の決まらない動きは設定に入らない (その動きは落とせない)。error の内容を生成の報告に書く。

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
- 並び順は一覧の問い合わせの順 (ビュー定義の `sortDefaults` は問い合わせの `ORDER BY` に写す)

## 振る舞い (部品が持つ。生成のコードに書き足さない)

| 場面 | 振る舞い |
|---|---|
| 列 | 設定の `lanes` の順。1 列に複数の状態をまとめたときは、カードに状態の呼び名を出す。どの列にも無い状態のカードは出さない |
| 引いて落とす | 落とせるのは、いまの状態からその列へ、人が起こせる遷移 (`manual`) があるときだけ (`dragover` を受けない列には落ちない) |
| 「移す先」 | 触れる端末とキーボード用。カードごとに、落とせる列だけを並べる。落とせる列が無いカードには出さない (引けない) |
| 呼び出し | `httpRoute` の method と path。パスの `:名前` は入力の値で埋め、残り (先の状態・版) は JSON の本文 (GET / DELETE は問い合わせの文字列) |
| 成功 | すぐ動かして見せたまま、`reload()` で読み直す (新しい版を読む) |
| 409 | 元の列に戻し、「ほかの人か処理に先に動かされました。読み直しました」と出して `reload()` |
| ほかの失敗 | 元の列に戻し、「動かせませんでした (<状態の番号>)」と出す (読み直さない) |
| 幅 | 携帯の幅では列を縦に並べる (`flex-col`)、`md` 以上で横 (`md:flex-row`、はみ出す分は横に送る) |

## サーバの側 (処理フローの生成。SKILL.md Step 3-A)

- 呼び先のアクション (遷移の `processFlowId`、または `kanban.moveAction`) は、ふつうの処理フローとして生成する。版が合わなければ 409 を返す (例: `UPDATE ... WHERE id = @inputs.id AND version = @inputs.version` の `affectedRowsCheck` → `409-conflict`)
- 人でない遷移を断る (403) のは呼び先の処理フローの工程 (harbor の `card-transition` の `agentOnlyTransition`)。画面が落とせないのは見た目の決まりで、守りではない
- 状態のカラムの更新は、状態遷移の store を通す (STATE_MACHINE.md)。遷移の表に無い動き・条件の式が偽の動きは 409
