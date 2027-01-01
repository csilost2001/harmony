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
| `Kanban.tsx` | 部品 (`'use client'`)。列・カード・引いて落とす・「移す先」の選択・失敗の知らせ・カードのリンク・読むだけのカード・携帯の幅の並べ方 (タブを含む)・見た目の差し替え口 (CSS 変数・描く関数・印)・カードごとの操作の口 (`renderCardActions`) | 直さない (雛形 [kanban/Kanban.tsx](kanban/Kanban.tsx) の写し) |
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
- 見た目を変えるときも部品は直さない。CSS 変数・描く関数・印で変える (下の「見た目の差し替え」)
- 行には、カードのリンクの引数の列 (`cardLink.args[].column`) と読むだけの条件の列 (`readOnlyWhen.column`) も入れる (ビュー定義の `columns[].name` の名前で)。無いと、リンクにならない (省けない引数の値が空) / 読むだけにならない
- 並び順は一覧の問い合わせの順 (ビュー定義の `sortDefaults` は問い合わせの `ORDER BY` に写す)

## 見た目の差し替え (#1691)

部品は写すだけで直さないので、見た目は **CSS 変数** と **props の描く関数** で変える。

### CSS 変数

色・角丸・影は、既定の値つきの Tailwind の任意値 (例 `bg-[color:var(--kanban-lane-bg,#f3f4f6)]`) で書いてある。生成先が変数を決めれば差し替わり、決めなければ下の既定の値 (今の見た目) になる。変数は、部品を包む要素か `:root` に書く (CSS の継承で届く)。

| 変数 | 役 | 既定の値 |
|---|---|---|
| `--kanban-lane-bg` | 面: 列の面 (と、選んでいないタブ) | `#f3f4f6` |
| `--kanban-card-bg` | 面: カードの面 (と、選んだタブ) | `#ffffff` |
| `--kanban-text` | 文字: 列の見出し・タブ | `#374151` |
| `--kanban-card-text` | 文字: カードの文字 | `inherit` (親の文字の色) |
| `--kanban-muted` | 薄い文字: 列の件数・錠の印 | `#4b5563` |
| `--kanban-border` | 線: カードの枠 | `#e5e7eb` |
| `--kanban-control-border` | 線: 「移す先」の選択の枠 (注: 既定の値は白の上で 1.47:1 と、操作部品の枠の 3:1 に足りない。今の見た目を保つための値で、選択は文字「移す先…」と 44px の大きさで分かる。枠で見分けさせたい見た目なら、面との 3:1 以上の値 (例 `#6b7280`) を決める) | `#d1d5db` |
| `--kanban-control-bg` / `--kanban-control-text` | 面と文字: 「移す先」の選択 (カードを暗くするときは、これも決める) | `#ffffff` / `inherit` (親の文字の色) |
| `--kanban-accent` | 強調: フォーカスの輪 (カードのリンク・タブ・列の見出し)・選んだタブの輪 | `#3b82f6` |
| `--kanban-alert-bg` / `--kanban-alert-border` / `--kanban-alert-text` | 知らせ (動かせなかった・読み直せなかった) | `#fffbeb` / `#fcd34d` / `#78350f` |
| `--kanban-tone-<tone>-bg` / `--kanban-tone-<tone>-text` | 状態ごとの色: 印 (`badges` の `tone`) とまとめた列の状態の呼び名 (`neutral`)。`<tone>` は `neutral`・`info`・`success`・`warning`・`danger` | neutral `#e5e7eb`/`#374151`・info `#dbeafe`/`#1e40af`・success `#dcfce7`/`#166534`・warning `#fef3c7`/`#92400e`・danger `#fee2e2`/`#991b1b` |
| `--kanban-radius` | 角丸: カード・印・「移す先」・知らせ・タブ | `0.25rem` |
| `--kanban-lane-radius` | 角丸: 列 | `0.5rem` |
| `--kanban-card-shadow` | 影: カード・選んだタブ (`box-shadow` の値) | `0 1px 2px 0 rgb(0 0 0 / 0.05)` |
| `--kanban-actions-top` / `--kanban-actions-right` | 位置: カードごとの操作 (`renderCardActions`) の右上からの距離。読むだけのカードでは、錠の印の分 (`1.5rem`) を右に足す | `0.25rem` / `0.25rem` |
| `--kanban-actions-space` | 余白: 操作があるカードの右の余白 (中身が操作の下に潜らない。「移す先」も、この余白の左で止まる。操作が広いときは大きくする)。操作があるカードの高さは、少なくとも `--kanban-actions-top` + `3rem` (44px の操作が下の端からはみ出さない) | `3rem` |

```css
/* 例: 明るい面の見た目 (生成先の globals.css) */
.board-theme {
  --kanban-lane-bg: #f6f7fb;
  --kanban-card-bg: #ffffff;
  --kanban-text: #1f2937;
  --kanban-border: #e3e6ee;
  --kanban-accent: #4f46e5;
  --kanban-radius: 0.75rem;
  --kanban-lane-radius: 1rem;
  --kanban-card-shadow: 0 1px 3px rgb(15 23 42 / 0.08);
}
```

- 見た目の決めごと (汎用定義 `design-tokens`。#1859) のあるプロジェクトでは、変数を決めごとの変数につなぐ (色を直書きしない): `.board-theme { --kanban-lane-bg: var(--color-background); --kanban-card-bg: var(--color-surface); --kanban-text: var(--color-text); --kanban-muted: var(--color-text-muted); --kanban-border: var(--color-border); --kanban-control-border: var(--color-border); --kanban-control-bg: var(--color-surface); --kanban-accent: var(--color-focus); --kanban-radius: var(--radius-small); --kanban-lane-radius: var(--radius-large); }`。状態ごとの色と知らせもつなぐ: `--kanban-card-text: var(--color-text); --kanban-control-text: var(--color-text); --kanban-alert-bg: color-mix(in srgb, var(--color-danger) 10%, var(--color-surface)); --kanban-alert-border: var(--color-danger); --kanban-alert-text: var(--color-text);` と、状態 (`<tone>`) ごとに `--kanban-tone-<tone>-bg: color-mix(in srgb, var(--color-<役割>) 14%, var(--color-surface)); --kanban-tone-<tone>-text: var(--color-text);` (success → success・warning → warning・danger → danger・info → primary・neutral → text-muted)。暗い配色も決めごとの変数が切り替える。雛形の `var(--kanban-…, #e5e7eb)` の予備の値は、変数をつなげば使われないので、直書きの色の数え (`npm run check:hardcoded-colors`) は数えない
- 既定の値の文字と面の組は、コントラスト 4.5:1 以上 (薄い文字 `--kanban-muted` は、列の面の上の件数で 4.5 に足りるよう `#4b5563`)。変数を変えるときも、文字と面の組を 4.5:1 以上にする。試験 (`frontend/src/utils/generatedKanban.test.tsx`) が、雛形の既定の値から組のコントラストを計算し、この表の値とも突き合わせる
- 選ばなかった案: 役の名前のクラス (`bg-surface` など) — 生成先の `tailwind.config` に色を足さないと何も出ないので、写すだけでは動かない。任意値の変数なら、Tailwind 3 の既定の設定のままで出る (型の印 `color:` を付けて、色として読ませる)

### 描く関数と印 (props)

| props | 形 | 描くもの |
|---|---|---|
| `renderCard` | `(row, ctx: KanbanCardContext) => ReactNode` | カードの中身。`ctx` は `lane`・`state`・`stateLabel`・`columns` (設定のカードの列)・`readOnly`・`moving`・`href`・`targets` (落とせる列)。渡さなければ、設定の列を 1 行ずつと、まとめた列の状態の呼び名 |
| `renderColumnHeader` | `(lane, ctx: KanbanColumnHeaderContext) => ReactNode` | 列の見出し (`h3`) の中身。`ctx` は `count`・`rows`。渡さなければ、列の名前と件数 |
| `badges` | `(row) => KanbanBadge[]` (`{ label, tone? }`) | カードの印。中身の下に並べる (`renderCard` を渡したときも)。`tone` は上の状態ごとの色 (省くと `neutral`) |
| `renderCardActions` (#1696) | `(row, ctx: KanbanCardContext) => ReactNode` | カードごとの操作 (「そのほか (…)」のメニューのボタンなど)。`ctx` は `renderCard` と同じ。カードの枠の中・**リンクの外**に、`data-kanban-card-actions` の要素 (`z-10`。リンクの面より上) で包んで描く。位置は既定で右上 (上の `--kanban-actions-*`。包む要素を `[data-kanban-card-actions]` の CSS で動かしてもよい)。`null` を返したカードには何も足さない。渡さなければ今の描き方 |

- **引く・落とす・「移す先」・読むだけ (錠の印・引けない)・カードのリンク・列の名付け (`h3` と `aria-labelledby`) は部品の側に残る**。描く関数は中身だけを描く。カードのリンクがあるとき、中身はリンク (`a`) の中に入るので、描く関数の中にリンクやボタンを入れない (入れ子の操作部品になる)
- カードごとの操作 (`renderCardActions`) は:
  - **読むだけのカード (`ctx.readOnly`)・動かしている途中 (`ctx.moving`) も描く**。使えるか (押せない・出さない) は、渡す関数が `ctx` を見て決める
  - 操作の中で押しても、リンクは動かない (リンクの外なので `click` が届かない) し、押したまま引いてもカードのドラッグは始まらない (部品が、操作の中で `pointerdown` したとき (捕捉の段で聞くので、中のボタンが伝わりを止めても効く) と、`dragstart` の的が操作の中のときに、ドラッグを止める)。部品は `pointerdown` の伝わりを止めない (メニューの「外を押したら閉じる」を壊さない)
  - Tab の順は リンク → 操作 → 「移す先」 (DOM の順。`tabIndex` を正にしない)
  - 押すもの (ボタン) は 44px (`min-h-11 min-w-11`) 以上にする。部品は、操作があるカードの高さを `--kanban-actions-top` + `3rem` 以上にする (44px の操作がはみ出さない)。それより大きい操作は、カードの高さに収まる大きさにする
  - メニューは、生成先の部品 (`<details>` やポップアップ) で作る。**メニューの中身は、同じカードの「移す先」(`z-10`) やほかのカードに重なる**ので、次のどちらかにする: (a) 包む要素の中に出す (`<details>` など)。部品は、メニューを開いている間 (包む要素の中にフォーカスがある `focus-within`、または `open` の要素がある `has-[[open]]`) は、包む要素とカードを `z-20` に上げる。**ただし、列の並び (`data-kanban-lanes`) は横に送るため `overflow: auto` (md 以上と `scroll`) なので、md 以上と `scroll` では、並びの外へ出るメニューは切れる** (並びの下の端を越えた項目は見えず、押せない)。項目が多いメニューや、列の最後の方のカードで使うなら、(b) のポータルにするか、上に開く (`bottom-full`) / (b) ポータル (`createPortal` で `body` へ) に出す (カードの重なりに依らない。位置は生成先の部品で決める)
- 設計データ (スキーマ) には入れない。関数は設計データで表せず、見た目は生成先の決めごとなので

```tsx
<Kanban config={boardKanbanConfig} rows={rows} reload={load}
  badges={(row) => (row.priority === 1 ? [{ label: '急ぎ', tone: 'danger' }] : [])}
  renderCard={(row, ctx) => (
    <>
      <div className="text-xs text-[color:var(--kanban-muted,#4b5563)]">#{String(row.number)}</div>
      <div className="font-medium">{String(row.title)}</div>
      {ctx.lane.states.length > 1 && <div className="text-xs">{ctx.stateLabel}</div>}
    </>
  )}
  renderColumnHeader={(lane, ctx) => <><span>{lane.label}</span><span className="text-xs">{ctx.count}</span></>}
  renderCardActions={(row, ctx) => (ctx.readOnly ? null : (
    // 包む要素の中に開くメニュー (案 a。開いている間は、部品が包む要素とカードを z-20 に上げる)。
    // md 以上と scroll では、列の並び (overflow: auto) の外へ出る部分は切れる。項目が多い・列の最後の方のカードで使うなら、
    // ポータル (案 b。createPortal で body へ) にするか、上に開く (top-full を bottom-full に)
    <details className="relative">
      <summary aria-label={`そのほか (${String(row.title)})`}
        className="flex min-h-11 min-w-11 cursor-pointer list-none items-center justify-center rounded-[var(--kanban-radius,0.25rem)]">…</summary>
      <div className="absolute right-0 top-full flex min-w-32 flex-col rounded-[var(--kanban-radius,0.25rem)] border border-[color:var(--kanban-border,#e5e7eb)] bg-[color:var(--kanban-card-bg,#ffffff)] shadow-[var(--kanban-card-shadow,0_1px_2px_0_rgb(0_0_0/0.05))]">
        <button type="button" disabled={ctx.moving} onClick={() => hold(row)} className="min-h-11 px-3 text-left">保留</button>
        <button type="button" disabled={ctx.moving} onClick={() => withdraw(row)} className="min-h-11 px-3 text-left">取り下げ</button>
      </div>
    </details>
  ))}
/>
```

## 振る舞い (部品が持つ。生成のコードに書き足さない)

| 場面 | 振る舞い |
|---|---|
| 列 | 設定の `lanes` の順。1 列は `section` (見出し `h3` で名付け) で、その下の `role="list"` の直下は `listitem` だけ (`aria-required-children`)。ドラッグの受け口 (`dragover` / `drop`) は `section`。1 列に複数の状態をまとめたときは、カードに状態の呼び名を出す。どの列にも無い状態のカードは出さない |
| 引いて落とす | 落とせるのは、いまの状態からその列へ、人が起こせる遷移 (`manual`) があるときだけ (`dragover` を受けない列には落ちない) |
| 「移す先」 | 触れる端末とキーボード用。カードごとに、落とせる列だけを並べる。落とせる列が無いカードには出さない (引けない) |
| 呼び出し | `httpRoute` の method と path。パスの `:名前` は入力の値で埋め、残り (先の状態・版) は JSON の本文 (GET / DELETE は問い合わせの文字列) |
| 動かしている途中 | 仮の状態 (鍵 → 先の状態) を最新の `rows` に重ねて見せる (途中で届いた `rows` も出す)。呼び出しは 1 つずつで、途中でほかのカードを落とすと「動かしている途中です」と出して呼ばない |
| 成功 | 「『<列>』へ移しました」を `role="status"` で知らせる (読み上げ。見た目は `sr-only`)。「移す先」で動かしたときは、カードと選択が別の列へ移る (tabs では見えなくなる) ので、**仮に移した直後に**、フォーカスを、選んでいるタブ (tabs で見えているとき。呼び出しの途中で選び直したタブも今の値を読む) か、移した先の列の見出し (`h3`。`tabindex="-1"`) へ移す (body に落とさない)。動かして見せたまま `reload()` で読み直す (新しい版を読む)。新しい `rows` が届くまで仮の状態を残す。読み直しが失敗しても戻さず「読み直せませんでした」とだけ出す |
| 409 (`code` が `TRANSITION_GUARD_FAILED`) | 仮の状態を消し、「条件に合わないので動かせません: <本文の message>」と出す (読み直さない) |
| ほかの 409 | 仮の状態を消し、「ほかの人か処理に先に動かされました。読み直しました」と出して `reload()` |
| ほかの失敗 | 仮の状態を消し、「動かせませんでした (<状態の番号>): <本文の message>」と出す (読み直さない) |
| 失敗したときのフォーカス | 「移す先」で動かして失敗したら (409・つながらない・ほかの失敗)、カードが元の列に戻ったあと、元のカードの「移す先」へフォーカスを戻す (呼び出しが終わり、選択が使えるようになってから)。利用者が途中でほかへフォーカスを移していたら奪わない |
| 幅 (`narrowLayout`) | `stack` (既定): 携帯の幅では列を縦に並べる (`flex-col`)、`md` 以上で横 (`md:flex-row`、はみ出す分は横に送る)。`scroll`: 携帯の幅でも列を横に並べ (`flex-row`)、スナップ付き (`snap-x snap-mandatory`、列は `snap-start`・幅 85%。md 以上はスナップなし `md:snap-none`) で横に送る。`tabs` (#1691): 携帯の幅では列の名前のタブ (件数つき) を `role="tablist"` (名前「列」) で並べ、選んだ列だけを出す (ほかの列は `hidden md:flex`)。最初は先頭の列。タブは押すか、矢印キー (左右。端から反対の端へ回る)・`Home`・`End` で移り、フォーカスも移る (選んだタブだけ `tabindex="0"`)。タブの `aria-controls` は列の `section` (tabs のときだけ `role="tabpanel"`)。md 以上はタブを隠し (`md:hidden`)、`stack` と同じに横に並べる。見えている列が 1 つなので、**列の間は「移す先」で移すか、カードをタブへ落とす** (落とせる列のタブだけが受ける)。列が 0 個ならタブの並びを出さない。カードの無い列の `tabpanel` は `tabIndex=0` (中にフォーカスの入るものが無いので) |
| 押すもの | 「移す先」の選択・カードのリンクの面・タブは、`narrowLayout` に依らず、いつも 44px (`min-h-11`。タブは `min-w-11` も) 以上 |
| カードのリンク (`cardLink`) | カードの文字をまとめた `next/link` の `Link` (`href`) を付け (basePath を守り、ページを読み直さずに遷移する。行のリンクの `<Link href>` と同じ)、リンクの面をカード全体に広げる (`after:absolute after:inset-0`。「移す先」は `z-10` でリンクの外・上)。href は行の値で画面の path の `:名前` を埋め (`encodeURIComponent`)、path に無い引数は `?名前=値`。省ける `:名前?` が空なら前の `/` ごと消す。道の区切りの途中の `:名前` (`item-:名前`) も埋める (shared の `buildScreenHref` と同じ解釈)。省けない引数の値が空の行・値が物 (オブジェクト・Date・配列) の行はリンクにしない (描画は止めない)。リンクにも「読むだけ」(`sr-only`) を添える。リンクは既定のドラッグにしない (`draggable="false"`。引くのはカード) |
| カードごとの操作 (`renderCardActions`。#1696) | カードの枠 (`article`) の中・リンクの外に、`data-kanban-card-actions` (`absolute`・`z-10`・既定は右上。読むだけのカードは錠の印の左) で包んで描く。カードの右に `--kanban-actions-space` の余白。読むだけ・動かしている途中も描く。操作の中で押しても、リンクもドラッグも動かない。Tab の順は リンク → 操作 → 「移す先」。操作の中にフォーカスがある・`open` の要素がある間は、包む要素とカードを `z-20` に上げる (開いたメニューが「移す先」やほかのカードの下に隠れない)。操作があるカードの高さは `--kanban-actions-top` + `3rem` 以上。関数が `null` を返したカードには包む要素も余白も付けない |
| 読むだけのカード (`readOnlyWhen`) | `values` が無ければ列の値が真 (JavaScript の truthy。偽は 空の文字・0・false・null・undefined)、あればそのどれかと厳密に等しい行。引けない (`draggable="false"`)・「移す先」を出さない・落としても呼ばない・錠の印 (`role="img"` `aria-label="読むだけ (動かせません)"`)・`data-read-only="true"`。リンクは付く。見た目の決まりで、守りは呼び先の処理フロー |

## サーバの側 (処理フローの生成。SKILL.md Step 3-A)

- 呼び先のアクション (遷移の `processFlowId`、または `kanban.moveAction`) は、ふつうの処理フローとして生成する。版が合わなければ 409 を返す (例: `UPDATE ... WHERE id = @inputs.id AND version = @inputs.version` の `affectedRowsCheck` → `409-conflict`)。失敗の本文は JSON の `{ code, message }` (部品が `code` で知らせ方を分け、`message` を添える)
- 人でない遷移を断る (403) のは呼び先の処理フローの工程 (harbor の `card-transition` の `agentOnlyTransition`)。画面が落とせないのは見た目の決まりで、守りではない
- 状態のカラムの更新は、状態遷移の store を通す (STATE_MACHINE.md)。遷移の表に無い動き・条件の式が偽の動きは 409
