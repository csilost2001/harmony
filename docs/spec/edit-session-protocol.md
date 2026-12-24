---
description: "---"
status: current
category: ops
---

# edit-session-protocol — 協調編集の正規プロトコル

> **位置付け**: 既存 [`collab-presence.md`](./collab-presence.md) (#876 / RFC #855 派生) の **発展的後継**。
> 既存 spec の概念 (Direction B / Forward-Compat 4 原則 / lock + draft + presence の 3 層) を、**EditSession という単一の一級概念** に統一して再定義する。
>
> **背景**: PR #888 でマージされた現実装 (lockManager / draftStore / presenceManager の 3 層モデル) は、**Direction B のメインユースケース「A が編集中に B を呼んで閲覧してもらう」が破綻している**。原因は memory の隔離単位を session 単位にしてしまったため、後から接続した別 session が editor の最新 state を取得できないこと。本 spec はこの根本欠陥を解消する正規プロトコルを定義する。
>
> **状態**: 設計確定済 (2026-05-07 議論で Q1-Q4 合意)。実装は新シリーズ ISSUE で順次対応。

---

## 目次

1. [概要 / 動機](#1-概要--動機)
2. [用語定義](#2-用語定義)
3. [EditSession の概念](#3-editsession-の概念)
4. [ライフサイクル状態](#4-ライフサイクル状態)
5. [状態遷移 (1-6 step)](#5-状態遷移-1-6-step)
6. [participant と role](#6-participant-と-role)
7. [take-over の atomic 仕様](#7-take-over-の-atomic-仕様)
8. [save 規則](#8-save-規則)
9. [複数 EditSession の並存と衝突解決](#9-複数-editsession-の並存と衝突解決)
10. [AI participant 仕様](#10-ai-participant-仕様)
11. [URL とブックマーク](#11-url-とブックマーク)
12. [TTL と自動削除](#12-ttl-と自動削除)
13. [memory store と永続化](#13-memory-store-と永続化)
14. [broadcast プロトコル](#14-broadcast-プロトコル)
15. [API シグネチャ](#15-api-シグネチャ)
16. [既存 spec との関係](#16-既存-spec-との関係)
17. [Direction A (CRDT) への移行可能性](#17-direction-a-crdt-への移行可能性)
18. [受け入れ基準 / セキュリティ考慮事項](#18-受け入れ基準--セキュリティ考慮事項)
19. [改訂履歴](#19-改訂履歴)

---

## 1. 概要 / 動機

### 1.1 既存実装の根本欠陥 (PR #888 で発覚)

PR #888 でマージされた協調編集実装は、編集中の draft を **session 単位 (`${clientId}:${type}:${id}`)** で in-memory shadow store に保持する。これにより:

- editor が編集 → 自分の shadow に書く + broadcast
- 同時接続中の viewer は broadcast 経由で受信 ✓
- **後から接続した viewer は shadow にアクセスできず、broadcast もリプレイされないため、編集中の最新 state を取得できない ✗**

具体ユースケース:
1. ユーザ A が編集開始
2. 問題があるのでユーザ B に連絡し、閲覧してもらう
3. **ユーザ B が接続した時点で破綻する**: B は FS に書かれた古い state しか見えない (initial FS write 直後の編集はメモリにしかない、broadcast はリプレイされない)

これは Direction B のメインユースケースであり、現実装の根本欠陥である。

### 1.2 解決方針 — プロトコル化

memory の隔離単位を **「session 単位」から「編集セッション単位 (EditSession)」** に変更する。EditSession は以下の特性を持つ:

- 1 つの編集トランザクション全体を 1 つの一級概念として表現
- 識別子 (`editSessionId`) は session 横断、複数 participant が共有
- take-over (編集権譲渡) で `editSessionId` は維持 → memory が新 owner に引き継がれる
- 別 session が attach した瞬間に `editSessionId` 経由で memory を直接読める

これにより「lock + draft + presence の 3 層」を **「EditSession + role + audit」の 1 層** に統一する。

### 1.3 概念モデルの転倒

| 観点 | PR #888 (現実装) | 本 spec (新プロトコル) |
|---|---|---|
| 一級概念 | lock / draft / presence (3 つ) | EditSession (1 つ) |
| memory 隔離単位 | session (clientId) | editSessionId |
| take-over 時 | session 切替 (transferDraft で key rename) | editSessionId 維持 (rename 不要) |
| 別 session 閲覧 | broadcast 経由のみ (= 接続前の編集は取れない) | editSessionId 経由で memory 直接読める |
| 複数 active 並存 | 不可 (1 lock = 1 編集) | 可 (1 リソース = 複数 EditSession 並存可能) |
| 概念の自然さ | 実装都合の隔離 | 1 編集 = 1 トランザクション = 1 EditSession |

---

## 2. 用語定義

| 用語 | 意味 |
|---|---|
| **EditSession** | 特定リソースに対する協調編集の作業空間。1 編集トランザクション全体を表現する一級概念。identifier `editSessionId` で参照される。 |
| **editSessionId** | EditSession の identifier。EditSession の lifecycle と一致する識別子。`editSession.create` 時に発番、`editSession.transferEdit` 時は維持、`editSession.discard` / `editSession.detach` 時に終了。 |
| **participant** | EditSession に参加している session (人間 / AI 共通)。`Edit` または `View` の role を持つ。 |
| **role** | participant の役割。`Edit` (lock holder、書込み権) または `View` (read-only follower)。 |
| **take-over** | 別 participant の `View` から `Edit` への昇格 + 既存 editor の `Edit` から `View` への降格を atomic に行う操作。 |
| **save** | EditSession の現時点 payload を本体ファイル (committed state) に書き込む操作。session lifecycle と独立、複数回実行可能。 |
| **delete** | EditSession の完全終了。memory + 履歴 FS から削除される。TTL 経過 or 明示操作のみで発火。 |
| **AI participant** | AI session が EditSession に参加する場合の特殊な participant。`parentHumanSessionId` で「誰が指示した AI か」を保持。表示は `Alice@AI` 形式。 |
| **memory store** | active な EditSession の最新 payload を保持する in-memory store。`Map<editSessionId, EditSessionState>`。 |
| **history FS** | save 完了 + Discarded 遷移時に EditSession を保持する file system。`<workspace-root>/.edit-sessions/<editSessionId>.json` に格納、retention 期間経過で完全削除。 |
| **opaque envelope** | mid-edit broadcast の payload を非構造化 (server が解釈しない) として扱う規約 (collab-presence.md § 7 から継承)。 |

---

## 3. EditSession の概念

### 3.1 1 つの編集 = 1 つの EditSession

ユーザー A が「編集開始」ボタンを押した瞬間、新しい EditSession が生成され `editSessionId` が発番される。この EditSession は:

- 同一リソースに対する 1 つの編集トランザクション全体を表現
- 複数の participant (人間 / AI) が join できる
- `Edit` role は 1 EditSession に最大 1 名 (= 同時編集はしない、Direction B の制約)
- `View` role は複数可
- save / take-over を session lifecycle 内で複数回実行可能
- 終了は明示 delete または TTL 経過のみ

### 3.2 EditSession の構造

```ts
interface EditSession {
  id: string;                          // editSessionId (ULID-like、acquire 時発番)
  resourceType: DraftResourceType;
  resourceId: string;
  state: "Active" | "Discarded";        // lifecycle 状態 (save 済の判定は saveHistory.length > 0 で行う、§ 4 参照)
  participants: Map<sessionId, ParticipantInfo>;  // role を持つ session の集合
  payload: unknown;                     // 編集中の最新 state (in-memory 真実点)
  sequence: number;                     // monotonic counter (broadcast の reorder 検出用)
  createdAt: string;                    // ISO 8601
  expiresAt: string;                    // 自動削除予定日時 (createdAt + TTL)
  saveHistory: SaveEvent[];             // 各 save 操作の audit log (本体に書けた保存だけ。§ 8.3.1)
  baseFileVersion?: string | null;      // 編集を始めた / 読み直した / 保存したときの本体ファイルの版 (§ 9.3.1)
}

interface ParticipantInfo {
  sessionId: string;
  role: "Edit" | "View";
  joinedAt: string;
  lastActivityAt: string;
  parentHumanSessionId?: string;        // AI participant の場合のみ (誰が指示した AI か)
  displayLabel: string;                 // "@alice" / "Alice@AI" 等
}

interface SaveEvent {
  savedBy: string;                      // sessionId (audit 必須)
  savedAt: string;
  sequence: number;                     // save 時の payload sequence
}
```

### 3.3 識別の決定性

`editSessionId` は ULID-like (時刻順序保証 + ランダム性) を採用。理由:

- 同一リソースに複数 EditSession 並存時、UI 一覧で時系列順表示が容易
- URL `?session=<editSessionId>` で参加可能 (§ 11 参照)、推測攻撃に対する一定の耐性
- DB / FS の sort 索引と整合

---

## 4. ライフサイクル状態

EditSession は 3 つの **state** を持つ:

| state | 意味 | 操作可能性 |
|---|---|---|
| **Active** | 編集中。participant が join / leave / edit / save 可能 | 全操作可 |
| **Discarded** | 明示的に「破棄」操作されたか、TTL 経過で Active から降格 | 履歴閲覧のみ可、編集不可 (ただし retention 期間中は復元可能) |

**重要**: PR #888 や Word の「保存」とは異なり、save は session 終了ではない。save 後も Active 状態が継続し、複数回 save 可能 (Q2 合意)。「save 済」かどうかは `state` ではなく `saveHistory.length > 0` で判定する (§ 3.2 interface 参照)。

### 4.1 state 遷移図

```
                     ┌──────────────────────────────┐
                     ▼  (save、state 不変、Active 継続)
[新規作成] ──→ Active ──┘
                │
                ├──→ (明示 discard) ──→ Discarded ──→ (retention 経過 / 明示 delete) ──→ [Deleted]
                │
                └──→ (TTL 2 日経過) ──→ Discarded ──→ (retention 7 日経過 / 明示 delete) ──→ [Deleted]
```

注: 削除は **2 段階**:
- 1 段階目: Active の lastActivityAt から `ttlDays` 経過 OR 明示 discard 操作 → Discarded に遷移 (履歴 FS に保持、復元可能)
- 2 段階目: Discarded から `discardedRetentionDays` 経過 OR 明示 delete 操作 → 完全削除

---

## 5. 状態遷移 (1-6 step)

1-6 step の正規化:

| Step | 操作 | EditSession 状態の変化 |
|---|---|---|
| **1** | A が編集開始 | EditSession 新規作成、participants = `{ A: Edit }`、state = Active |
| **2** | B が閲覧開始 (attach) | participants += `{ B: View }`、state 不変 |
| **3** | B が編集取得 (take-over) | **atomic**: A.role: Edit → View、B.role: View → Edit (順序: View 先 / Edit 後)、editSessionId 不変、payload 不変 |
| **4** | B が編集終了 (release) | B.role: Edit → View、participants = `{ A: View, B: View }` (= editor 不在状態) |
| **5** | 誰かが save | payload を本体ファイルに書く、saveHistory に追加、state 不変 (Active 継続) |
| **6a** | 明示 discard / `ttlDays` 経過 | state: Active → Discarded、retention 期間中は復元可能 |
| **6b** | 明示 delete / `discardedRetentionDays` 経過 | EditSession 完全削除 (memory + history FS から消去)、復元不能 |
| **6** | `ttlDays + discardedRetentionDays` 経過 / 明示 delete | EditSession 完全終了、memory + history FS から削除 |

### 5.1 step 4 の意味 (Q1 合意)

「編集終了」は **「Edit role を放棄、View に降格」** を意味する (B は依然 participant、attach 状態を維持)。完全離脱 (detach) は別操作。

### 5.2 step 5 の save 権限 (Q1 案 1 採用)

- **Edit role の participant がいる場合**: その participant のみ save 可能
- **全員 View の場合 (= editor 不在)**: View の誰でも save 可能 (合意の上、誰かが代表で save する)

理由: Edit がいる時に View が save すると Edit の最新変更を確定する奇妙な動きになる。Edit がいない時は責任主体が分散しているので誰でも OK。

### 5.3 step 5 の audit log (Q1 必須)

各 save は `SaveEvent { savedBy, savedAt, sequence }` を `saveHistory` に追加。後から「この変更は誰が確定したか」を遡れる。

---

## 6. participant と role

### 6.1 role の状態遷移

```
[新規 join]
    ▲
    │ (initial role 決定)
    │
    ├──→ View ←──── Edit ←─── (take-over to other) ←──── Edit
    │     │           ▲
    │     │           │ (take-over)
    │     ▼           │
    │   detach (leave EditSession)
    │
    └──→ Edit (= EditSession 創設時の最初の participant)
```

### 6.2 role transition の規則

| 遷移 | 条件 | 効果 |
|---|---|---|
| `[新規 join] → Edit` | EditSession 新規作成時の発起人のみ | initial editor |
| `[新規 join] → View` | 既存 EditSession に attach 時 | viewer として参加 |
| `View → Edit` | take-over の **昇格部分** (§ 7 参照) | 必ず `Edit → View` の降格と atomic に発生 |
| `Edit → View` | take-over の **降格部分** / 自発的 release (step 4) | role 変更のみ、participants は維持 |
| `View → detach` | participant が EditSession を離脱 | participants から削除、EditSession lifecycle は不変 |
| `Edit → detach` | editor が直接離脱する場合 | **禁止または release を強制**: editor は必ず先に View に降格してから detach |

### 6.3 1 EditSession 内の role 分布制約

- `Edit` role: 0 または 1 (= 同時編集はしない、Direction B の制約)
- `View` role: 0 以上 (上限なし)
- `Edit = 0` の状態 (= editor 不在) は許容される (step 4 後の状態)

---

## 7. take-over の atomic 仕様

### 7.1 atomicity の要請 (Q3 step 3 合意)

§ 5 step 3 の atomicity 規定: **「View が先で Edit はそのあと」**

これは take-over 操作の atomic 性を意味する:

```
前提: B は既に View 状態 (= step 2 を経由している)、A は現在 Edit

[atomic transaction begin]
  1. A.role: Edit → View    (lock 降格)
  2. B.role: View → Edit    (lock 昇格)
  注: 1 と 2 は server 側で同一 critical section 内で実行
[atomic transaction end]
```

### 7.2 take-over の前提条件

- B は **必ず View 状態を経由** していること (= step 2 を経由)
- B が View なしに直接 Edit を奪う操作 (= 「強制取得」) は **禁止**
- 理由: View 経由 = 連絡を取って合意してから昇格、というプロトコルを保証する

### 7.3 server 側実装の要件

`editSessionStore.transferEdit(fromSessionId, toSessionId, editSessionId)` の前提:

1. `toSessionId` が `View` participant として既に登録されていること (= 連絡を取った証拠)
2. 同一 mutex / critical section 内で role 変更を実行
3. broadcast `editSession.roleChanged` op:`transferred` で全 participant に通知

### 7.4 AI participant の take-over

AI も人間と同じプロトコル (Q4 合意)。alice が AI に編集を任せる流れ:

1. alice が AI を呼ぶ → AI が EditSession に View で join
2. alice が take-over で AI に Edit を渡す → AI が編集
3. AI が編集終了 → take-over で alice に Edit を返す or AI が自発的に Edit → View 降格

`onBehalfOfSession` の概念は **保持** (§ 10 参照)、ただし簡素化: AI session に `parentHumanSessionId` を持たせて責任追跡のみに限定、actor / owner の複雑な区別は不要。

---

## 8. save 規則

### 8.1 save の権限 (Q1 案 1 合意、§ 5.2 参照)

- Edit role の participant がいる時: その人のみ save 可能
- 全員 View (editor 不在) の時: 誰でも save 可能

### 8.2 audit log (Q1 必須、§ 5.3 参照)

各 save は `SaveEvent` を `EditSession.saveHistory` に追加。

### 8.3 save の効果

1. EditSession.payload を本体ファイル (`<resourceRoot>/<id>.json`) に atomic write
2. EditSession 自体は **削除しない** (Active 状態のまま、続けて編集可)
3. broadcast `editSession.saved` event で全 participant に通知
4. 関連 ListView / dashboard の表示更新

#### 8.3.1 本体ファイルに書けなかったとき (#1775)

- 書く順番: 権限の確認 → **本体ファイルへの書き込み** → 保存の記録 (`saveHistory` の `SaveEvent`・保存のときの控え `reason: "save"`・最後の操作の時刻) → `<種類>Changed` と `editSession.saved` の知らせ。書き込みは `EditSessionStore.save` の `commit` から呼ぶ (`backend/src/wsBridge/editSessionService.ts`)
- 書けなかったとき (容量不足・書けないフォルダ・ファイルの錠など) は、**どの種類でも** 保存の失敗として返す (`保存できませんでした (ファイルに書けません: <理由>)。変更は残っています`)。保存の記録・控え・知らせは何も残さない。EditSession の中身は残り、保存していない変更があるまま (`hasUnsavedChangesInSession` が真)。続き・上書きの判定を「変更なし」と誤らない。ほかの人の直後の保存も、この失敗を「保存した」とはみなさない (衝突にならない)
  - 以前は業務フロー・帳票だけが失敗を返し、ほかの種類は書き込みの失敗を握りつぶして成功を返していた (画面は下書きと変更ありの印を消し、打った内容が失われた)
- 画面の側 (`hooks/useEditSession.ts`): 失敗を受けたら、理由を通知に出し (`useEditableDocument` の画面は帯に出す)、`postSave` をしない (ブラウザの下書き・変更ありの印・打った内容を残す)。上書きの保存 (`force`) に失敗したときも同じ (`onSaveConflictOverwrite` は投げ、呼び出し元は `postSave` をしない)
- **一覧の要約 (`harmony.json`) だけが書けなかったとき**: 設計の内容は保存できているので、保存は成功のまま、結果に `warnings` (先頭は「一覧の要約を更新できませんでした (設計の内容は保存しました。次の保存で直します)」) を返し、画面は「保存しました。ただし、…」と知らせる。画面の「デザインあり」の印 (`hasDesign`) と、一覧の要約 (`syncRegistryEntry`) の両方が対象。次の保存で直る

#### 8.3.2 編集セッションを通らない保存の道 (#1775 の 4)

| 画面 | 本体を書く道 | 書けなかったとき |
|---|---|---|
| 画面フロー (`flow`) | 確かめ (`stage: "checkOnly"`) → 画面が `harmony.json` などを書く → 記録 (`stage: "commit"`) | 書けなければ記録しない。失敗の窓を出し、変更ありのまま |
| ER 図 (`er-layout`) | 同じ 2 段 | 書けなければ記録しない。失敗の通知 (`ER 図の保存`) |
| 規約 (`convention`) | 同じ 2 段 (#1775 で、記録を先に付けていた形から直した) | 書けなければ記録も「保存しました」も出さず、失敗の通知。下書きと変更ありの印は残る |
| 拡張 (`extension`) | 同じ 2 段 (#1775 で直した) | 書けなければ記録しない。理由を画面の知らせの欄に出す |

画面フロー・規約・拡張は、AI の MCP も本体を書けるので、確かめ (`checkOnly`) で §9.3.1 の外の書き込みの検出をする。ER 図は調べない (§9.3.1 の「調べないもの」)。汎用定義は編集セッションを通る保存なので、この表には入れない (書けなかったときは 8.3.1 のとおり失敗を帯に出し、保存済みにしない)。

### 8.4 save と delete の独立性 (Q2 合意)

save は session lifecycle と独立。session 削除は **TTL 経過 / 明示 delete のみ**。

---

## 9. 複数 EditSession の並存と衝突解決

### 9.1 複数 active 並存の許容 (Q3 合意)

同一リソースに対し、**同時に複数の EditSession が active** であることを許容する。理由:

- 業務的有用性: 2 人が同じ機能の別案 (A 案 / B 案) を独立に作成、後から比較して採用
- 過去 EditSession (Discarded / Saved 履歴) も同時に保持可能

### 9.2 lock 概念の変更

| 観点 | 旧モデル (PR #888) | 新モデル (本 spec) |
|---|---|---|
| lock の単位 | リソース (1 resourceId = 1 lock) | EditSession (1 editSessionId = 1 lock) |
| 同時 active | 1 リソースに 1 lock のみ | 1 リソースに複数 EditSession 並存可 |
| 1 EditSession 内 | — | editor は 1 名のみ (Direction B 制約) |

### 9.3 衝突解決 — save 時のチェック (Q3 合意)

複数 active EditSession のいずれかが save する時:

```
A が EditSession-1 で save をクリック
   ↓
server: 本体ファイルの最終 save 時刻を確認
   ↓ (他の EditSession が後で save していた場合)
警告ダイアログ:
  「他の編集セッション (EditSession-2 by @bob, 5 分前 save) で本体ファイルが
   更新されています。今回の save で上書きしますか?」
   [上書きする] [キャンセル] [マージ確認 (Phase 2)]
   ↓
A が「上書きする」 → save 続行 (last-save-wins)
A が「キャンセル」 → save 中止、UI で diff 表示 (任意)
```

Phase 1 では `last-save-wins + 警告 UI`、Phase 2 で `merge` を別 ISSUE で検討。

#### 衝突の判定 (ISSUE #1528 で、一部を緩めた)

**既定 (従来どおり)**: 保存の記録がある、別の Active な EditSession が 1 つでもあれば、衝突 (last-save-wins の警告)。画面が古い内容のまま保存して、他の人 (別のブラウザ) の保存を気づかず上書きすることを防ぐため。

**緩める場合 (これだけ)**: 同じ画面 (`resourceType: "screen-item"`) の、画面デザインと項目定義を、**同じ接続 (同じブラウザ。自分の接続が参加しているセッション)** で行き来するとき。この 2 つの組については、「他の EditSession が**後で** save していた場合」(§9.3 の文言) だけを衝突とする。

- **衝突**: 別のセッションの最後の保存時刻が、この EditSession の「元」より後 (同じ時刻は衝突とする)。「元」= この EditSession の作成時刻と、この EditSession 自身の最後の保存時刻の遅いほう。さらに `baseAt` (下) があれば、それより後
- **衝突ではない**: 別のセッションの保存が、この EditSession が始まる前に済んでいた場合。または、この EditSession 自身の最後の保存より前の場合 (「上書きする」で保存したあとの、続けての保存)
- **`baseAt`**: この組で別のセッションが保存したとき、**保存していない変更が無い (clean) 同じ接続の別のセッション**の元を、その保存の時刻へ進める。画面デザインも項目定義も、変更の通知で、変更が無いときは最新の原本を読み直すので、保存した内容を取り込み済みとみなせるため。保存していない変更があるセッションは進めない (あとで保存すれば衝突になる)。`baseAt` はメモリにだけ持ち、backend を再起動すると、作成時刻と最後の保存の遅いほうに戻る (衝突が増える側で、安全側)
- 他の資源・別のブラウザ (別の利用者) には、この緩和を使わない。「保存していない変更が無い」を、サーバの `sequence` だけで判断するため、変更がサーバへ届かない編集画面 (汎用定義・処理フローの右の欄など) や、変更の通知を購読していない画面 (ER 図) には、安全に使えない

以前の実装は、この組にも「保存の記録がある別の Active な EditSession が 1 つでもあれば衝突」を使っていたため、同じ人が行き来すると、保存のたびに「別の編集セッションで更新されています」(相手は自分) が出て、上書きしても、次の保存でまた出た

#### 自分 (同じタブ) の前の回とは衝突しない (#1764)

保存して、編集を終えずにタブを閉じた・読み込み直した、などで、前の回のセッションが Active のまま残る。以前は、開き直して新しい回で保存すると、この前の回 (保存の記録がある別の Active なセッション) と衝突し、「上書き確認」(相手は自分) が出た。次の**すべて**を満たす別のセッションは、衝突の相手にしない (`backend/src/wsBridge/editSessionService.ts` の `ownPreviousRoundIncluded`)。

- 種類が `OWN_PREVIOUS_ROUND_TYPES` (テーブル・ビュー・ビュー定義・シーケンス・ページレイアウト・画面 `screen-item`・業務フロー・帳票・規約・画面フロー) のどれか
- 保存する人 (このタブの参加者の ID) が、そのセッションの**編集者 (Edit)** として入っている。「同じ人」は名前 (ゲストは重なる) でなく、タブごとの参加者の ID で見分ける。同じ人の別のタブ・別の人は、自分の前の回とみなさない
- そのセッションに、最後の保存のあとの保存していない変更が無い (`sequence` が最後の保存の `sequence` と同じ)。残っていれば衝突のまま (黙って上書きしない)
- **今の原本の版が、保存するセッションの元の版 (§9.3.1。画面が最後に読んだ版) と同じ**。前の回の保存は、もう読み込んである (取り込み済み)。元の版が分からない・前の回の保存より前の版を読んでいる、なら衝突のまま

処理フロー・汎用定義・ER 図・拡張は、今の確認を残す (下の「確認が残る画面」)。backend を起動し直しても、元の版はセッションのファイルに残るので、同じ判断になる。

**ほかの人の保存は、必ず確認になる**: 自分が開いた (最後に読み直した) あとに、ほかの人や同じ人の別のタブが保存していれば、その人が編集を終えていても、保存の前に上書き確認が出る。まだ Active ならセッションどうしの判定 (上) で、終わっていれば §9.3.1 の「終わった編集セッション」の判定で。キャンセルなら保存せず、自分の変更は残る (`editSessionOwnRound.test.ts`)

#### 確認が残る画面 (#1764)

「編集を終える」の確認・「前回の編集の続き」・自分の前の回との上書き確認を減らしたのは、保存していない変更の有無を正しく判断できる画面だけ。次の画面は、今の確認を残す。

| 画面 | 残る確認 | 理由 |
|---|---|---|
| 処理フロー | 「編集を終える」の確認 (変更が無くても)・自分の前の回との上書き確認・「前回の編集の続き」の窓 (中身が原本と違うときだけ。同じなら出さない) | 右の欄の変更が、保存の直前まで、サーバの下書きにも変更ありの印にも届かないことがあり、「変更なし」を確かめられない。続きは、サーバの番号でなく中身 (サーバの下書き・このブラウザの下書き) を原本と比べるので、同じなら出さない |
| 汎用定義 | 「編集を終える」の確認・自分の前の回との上書き確認 | 変更がサーバへ届くのは保存の直前だけ。保存のたびにセッションを作り直す (#1331)。続きの窓はもともと無い |
| ER 図 | 上書き確認 (図の位置は §9.3.1 の版を調べない) | 変更の通知を購読しない。「編集を終える」・続きの窓はもともと無い |
| 拡張 | 「編集を終える」の確認・「前回の編集の続き」の窓・上書き確認 | 画面が保存していない変更の有無を持たない (編集中なら変更ありとみなす) |
| 画面フロー | 「前回の編集の続き」の窓 (自分の Active なセッションがあれば出る) | 図の位置の下書きを、編集セッションと別に持ち (`screen-flow-positions` の下書き)、原本と中身を比べられない。「編集を終える」は確認なしになる |

**保存していない変更を捨てるとき** (変更があるときの「破棄」・続きの帯の「捨てる」) と、**ほかの人の保存とぶつかるとき** (上書き確認) は、どの画面でも確認が出る。

**画面の設計 (#1768)**: 画面のデザインと項目定義 (表で見る) は、1 つの画面の 1 つの編集にまとめた ([screen-unified-editor.md](screen-unified-editor.md) 4.2)。1 つのタブに 1 つのセッション (作ったページの印 `screen`) なので、上の「同じ画面の、デザインと項目定義を、同じブラウザで行き来するとき」の緩め (`sameBrowserScreenPair`) は、新しい画面では使われない。直す前の版のセッションが残る間だけ残す。サーバは、どのページのセッションかを知らない (印はセッションを作ったタブの `sessionStorage` だけが覚える) ので、前の版の画面を開いたままの別のタブ・ほかの人が保存したあとの新しい画面の保存 (と逆の順) は、ページによらず、この節の決まりで上書き確認になる (`backend/src/wsBridge/editSessionScreenUnified.test.ts`)。

#### 9.3.1 編集セッションを通らない書き込みの検出 (#1775)

AI の MCP の tool (`designer__set_screen_layout`・`designer__rename_screen_item`・`designer__add_table`・`designer__save_conventions`・`designer__add_step_extension` など)・取り込み・画面の ID の改名などは、編集セッションを通らずに本体ファイルを書く。セッションどうしの判定 (上) はこれを見ないので、編集中の利用者が「サーバの変更」の帯を閉じたまま保存すると、AI の変更を黙って上書きしえた。そこで、保存の前に本体ファイルの版を比べる。

- **版**: 本体ファイルの中身の SHA-256 (`backend/src/wsBridge/resourceFileVersion.ts`)。更新日時でなく中身で比べるのは、同じ中身の書き直しで余計な確認を出さないため。ファイルが無ければ「無い」という版
- **元の版** (`EditSession.baseFileVersion`。セッションのファイルにも残し、backend を起動し直しても使う) は、**画面が実際に読んだ中身の版**にする。次のときに覚える
  - 画面が原本を読む**前**に `editSession.rebase` を送り、**応答を待ってから読む**。サーバは応答の前に今の版を覚えるので、知らせてから読むまでの間に書かれた変更は、読んだことにならず、保存の前の確認になる (確認を出す側。読んだあとに知らせると、その間の変更を読んだことにしてしまう)。送るのは: 編集中に下書きなしで読み直すとき・「読み直す」を押したとき・**編集を始めたとき** (保存していない変更が無ければ、読む前に知らせてから読み直す。`useResourceEditor`・汎用定義・画面フロー・拡張の画面)
  - 編集を始めたときにブラウザの下書きを続けていて、そのあと原本が変わっていた (`getFileMtime` が、最後に読んだ時刻より新しい) ときは、どの版から作った中身か分からないので `editSession.rebase { forget: true }` で元を忘れてもらう
  - **読んでいる間に打ったとき** (読み始めは変更なし・読み終わりは変更あり。編集を始めた直後の読み直しの間など): 打った中身は前に読んだ中身から作ったものなので、読んだ中身で置き換えずに残す。読んだ中身が前の中身 (読み終わったときに画面が持っていた、最後に読んだ・保存した中身) と違えば、サーバの元の版 (読む前に覚えた新しい方) では外の変更を見逃すので、`forget` で元を忘れてもらい、次の保存を上書き確認にする。同じなら何もしない (余計な確認を出さない)。`useResourceEditor`・汎用定義・画面フロー (`useEditSessionRebase` の `readRebased`) が同じ形。拡張の画面は、読んでいる間はタブを出さない (打てない) ので、この場面は起きない
  - 汎用定義の画面は、保存のたびに自分のセッションを破棄して作り直す (#1331)。作り直したあとに、元を覚えてから読み直す (保存から作り直すまでの間に書かれた変更を、読まずに読んだことにしない。中身が同じなら置き換えない)。この自動の読み直し (と、外の変更の知らせ・編集の開始のときの読み直し) は、読み始めに保存していない変更があれば (保存のすぐあとに打ち続けた など)、読んだ中身で置き換えず、打った中身を残す (読んだ中身が最後に保存した中身と違えば `forget`)。利用者が破棄を選んだ読み直し (破棄・帯の「再読み込み」) は置き換える
  - この EditSession で保存したとき (書いたあとの版。画面が本体を書く種類は、保存の記録 `stage: "commit"` のときの版)
  - セッションを作ったとき (画面が上の読み直しをするまでの仮の元)
  - 資源の ID の改名でセッションを付け替えたときは、元の版を忘れる
- **判定** (確かめ `checkOnly` と、ふつうの保存。`force` と `commit` は調べない): 今の版が元の版と違い、しかも**編集セッションの保存が最後に書いた版でもなければ**、衝突 (`conflict.other.kind = "external"`、`displayLabel` は「編集セッションの外 (AI など)」、`savedAt` はファイルの更新日時)。画面は上書き確認の窓を出し (文は「編集を始めたあと (または最後に読み直したあと) に、編集セッションを通らない書き込み…」)、キャンセルなら保存せず自分の変更を残す
- **元の版が分からないとき** (この決まりの前に作ったセッション・改名で付け替えた・`forget`・覚えられなかった・今の原本を読めない) は、**確認を出す側に倒す** (「…版が分からないため、確かめてください」)。上書きして保存すれば、その版を覚えるので、次からは出ない。backend を起動し直すと「編集セッションの保存が最後に書いた版」(メモリだけ) は忘れるが、これも確認が増える側
- **まだ Active な別の編集セッションの保存は、外の書き込みとみなさない**: セッションどうしの判定 (上) が受け持つ。AI が同じ EditSession に入って保存したあとの人の保存、同じブラウザでの画面デザインと項目定義の行き来、自分の続けての保存では、この確認は出ない
- **書いた編集セッションがもう終わっている** (破棄・期限切れ・AI の MCP が create → update → save → discard をした・汎用定義の画面が保存のたびに作り直した) ときは、セッションどうしの判定にかからないので、外の書き込みと同じく確認を出す (「終わった編集セッション (AI など。もう閉じられたセッションの保存)」)
- **調べる種類**:
  - サーバが本体を書く種類 (テーブル・処理フロー・ビュー・ビュー定義・シーケンス・業務フロー・帳票・ページレイアウト・画面 `screen-item`・汎用定義): その 1 ファイル
  - 規約 (`convention`): `conventions/catalog.json`。拡張 (`extension`): 編集中の種類のファイル (`extensions/<種類>.json`。ほかの種類のファイルの変更では確認を出さない)
  - ER 図 (`er-layout`): `er-layout.json` (#1804。AI が MCP で配置を書けるようになった: `designer__save_er_layout`・`designer__patch_design` の `kind: "erLayout"`)。人が ER 図を編集している間に AI が配置を書くと、人の保存は上書き確認になる (キャンセルなら人の編集はそのまま残り、上書きなら人の配置で書く)。画面の ER 図は、AI などの書き換えの知らせ (`erLayoutChanged`) を聞き、閲覧中なら読み直し、編集中なら帯 (「再読み込み」で人の編集を捨てて読み直す・「無視」で続け、保存のときに確認) を出す
  - 画面フロー (`flow`): 保存で `harmony.json` の画面の一覧・まとまり・遷移と、テーブル・処理フロー・シーケンス・ビューの一覧を書き戻すので、その部分の写し (`backend/src/wsBridge/flowProjection.ts`) で比べる。`harmony.json` はほかの設計の保存のたびに一覧の要約が変わるため、**3 方向**で比べる: 元から今までに変わった所のうち、これから書く中身 (セッションの中身) が今と違う所 (= 保存で元に戻してしまう所) があるときだけ確認にする。画面フロー自身が作った画面 (書く中身にもある)・一覧の要約 (更新日時・列の数など。設計のファイルから作り直せる) だけの変更では出ない
- **調べないもの (残した道)**: 画面フローの図の位置 (`screen-flow-positions.json`)。図の位置だけで、AI の MCP に位置を書く tool が無く、失っても置き直せるため (ER 図の配置は、上のとおり #1804 から調べる)
- 拡張の画面は、各タブが開いたときの中身を持ち続けるので、編集中に外で変わっても読み直さない (読み直すとタブが作り直され、打っている内容が消えていた)。知らせを出し、保存のときに上書き確認になる

#### 「前回の編集の続き」の確認 (resume)

ページを開いたとき (閲覧中)、自分が参加している Active な EditSession (下の「自分のセッション」) か、このブラウザの下書き (サーバへ届いていない編集) が残っていれば、**中身を原本と比べて**決める (#1764。`utils/editSessionHints.ts` の `judgeLeftover`・`hooks/useLeftoverDraft.ts`)。

| 中身 | 出るもの |
|---|---|
| すべて原本と同じ (保存して、編集を終えずに閉じた など。更新日時 `updatedAt` の違いは見ない) | 何も出さない。その自分のセッションを閉じ、同じ中身の下書きを捨てる (閉じないと、次の回の保存で上書き確認 (相手は自分) になった) |
| 1 つでも違う | **窓でなく帯**で「前回の編集の続き: 保存していない変更が N 件あります」と [続ける] [捨てる] (`ResumeDraftBanner`)。「捨てる」は確認の窓のあと。「続ける」は、このブラウザの下書きがあればそれで、無ければ、サーバの下書きのセッションに入り直して、その中身で編集を始める |
| 比べられない (原本を読めていない・中身が届いていない変更がサーバの番号に残る・**このページで編集中のまま開いている**セッション) | 違うとみなす (件数は出さず「保存していない変更があります」) |

- サーバの番号 (`sequence`) だけでは「同じ」と決めない。中身が届いていない変更は、このブラウザの下書きで見る
- **このページで編集中のまま開いているセッション** (アプリのタブを閉じずに、ほかのタブへ移って戻った): 処理フローの右の欄などの、まだサーバにもブラウザの下書きにも届いていない変更が残りうるので、中身で決めず「比べられない」とみなす (処理フローは窓で聞く)。中身で比べて「同じ」とするのは、読み込み直した・タブを閉じたあと (`markLiveEditing` はメモリだけで、読み込み直すと消える。タブを閉じると外す。編集を終えると外す)
- **「続ける」で、このブラウザの下書きとサーバの下書きが両方あり、2 つの中身が違う** (原本との比べでなく、2 つの下書きどうしで決める) とき: 黙って片方を選ばない。使った方と、使わない方を残していることを知らせる
  - このブラウザの下書きが原本と違う: このブラウザの下書きで続ける。中身の違うサーバの下書き (前の編集セッション) は閉じずに残す
  - このブラウザの下書きが原本と同じ (変えて元に戻した など) で、サーバの下書きだけが違う: サーバの下書きのセッションに入り直して、その中身で続ける (帯の件数と、続けた中身が合う)。このブラウザの下書きは原本と同じ中身だったと知らせる
- **同じブラウザの別のタブの下書き** (下書きの欄 `draft-<種類>-<ID>` はタブで共有): 共有の欄に書いたタブ (参加者の ID) を持ち主として覚える (`harmony.draftOwner:<種類>:<ID>`。`utils/draftStorage.ts`)。共有の欄を書き換え・消すのは持ち主のタブだけで、持ち主でないタブは自分の欄 (`harmony.tabDraft:<タブ>:<種類>:<ID>`) に書く。保存のあと・リセット・編集を終える (読み直し)・元に戻して変更なしに戻ったときに消すのも、そのタブの下書きだけ。閲覧中の画面が開いたときに読み込むのも、そのタブの下書きだけ。持ち主の無い欄 (この決まりの前の下書き) は、だれのものでもあるとみなす
  - 続きの判断では、一覧 (`editSession.list`) の参加者に付く「今つながっているか」(`connected`。#1764) で、持ち主のタブを見る。持ち主が Active なセッションに入っていて、つながっている間は、その下書きを自分の続きとして出さず、「捨てる」でも消さない。ただし黙って隠さず、帯に「このブラウザに保存していない変更が残っています (別のタブか、ほかの人が編集中のため、いまは続けられません)」と出す
  - 持ち主が閉じた (入っていない・切れた) なら、前回の続きとして扱う。「続ける」で持ち主を引き継ぎ、「捨てる」(確認つき) でその欄を消す
  - 見分けられない (`connected` が無い) ときは、続きとして出すが消さない側に倒し、帯に「このブラウザの別のタブで編集中の下書きかもしれません」と書く
  - タブごとの欄も、書いたタブが閉じたあと (Active なセッションに入っていない・切れた) は、共有の欄と同じく、ほかのタブで前回の続きとして出る (「続ける」で引き継ぎ、「捨てる」でその欄を消す)。書いたタブがつながっている間は、出さず消さず、知らせだけ
  - タブが読む自分の下書きは、自分の欄があればそれ、無ければ (自分が持ち主か持ち主の無い) 共有の欄。共有の欄に書くときは、自分の欄 (前に書いた古い中身) を消す (閉じたあとに古い中身が続きに出ない)
  - 閉じたタブの下書きは、原本と違う中身の欄を先に続きに選ぶ。原本と同じ中身の欄は、何も出さずに片づける
  - 閉じたタブの下書きが複数あるときは、1 つを続きとして出し、帯に「ほかにも、閉じたタブの保存していない下書きが N 件あります」と書く (この続きを決めると、次に開いたときに次のものが出る)。このタブの下書きが原本と同じ (中身が無い) なら、閉じたタブの下書きを先に出す。どの欄も、利用者が「捨てる」を選ぶか、続けて保存するまで消さない (中身が原本と同じ欄だけは、何も出さずに片づける)
  - ダッシュボードの「保存していない下書き」と、エラーの画面の下書きの数は、共有の欄とタブごとの欄の両方を数える (同じ設計は 1 件)。一覧の「●」は、ブラウザの下書きの欄ではなく、サーバの編集中のセッション (`useDraftRegistry`) を見る。ダッシュボードの「破棄」は、その設計の下書きをすべて捨てる (利用者が選んだもの)
- 処理フローは、違うときは今までどおり窓で聞く。画面フロー・拡張は、今までどおり (自分の Active なセッションがあれば窓。上の「確認が残る画面」)
- 以前 (#1528) は、画面デザインと項目定義のページだけ、保存していない変更 (`sequence`) か下書きがあるときに窓を出し、ほかの画面は、自分の Active なセッションがあれば、中身が原本と同じでも窓を出していた

「自分のセッション」は、11 の編集画面と、窓の「破棄して本体を読み込む」で同じ判断を使う (`utils/editSessionHints.ts` の `ownEditSessions`、#1762)。

- 自分が参加している Active なセッションのうち、自分が**見ているだけ (role: View) ではない**もの。見ているだけで入っているセッションは、ほかの人の編集なので、続きの窓も出さず、破棄もしない
- 画面デザインと項目定義のページは、同じ資源 (`screen-item`) の別々のセッションで、サーバでは見分けが無い。そこで、セッションを作ったページ (`screen-layout` / `screen-items`) を、作ったタブの sessionStorage に覚え (参加者の ID もタブごと)、そのページで作ったものだけを選ぶ。片方の窓の「破棄」で、もう片方のページの保存していない変更を消さない
- どのページで作ったか分からないセッション (この決まりの前に作った・sessionStorage が使えない) に保存していない変更が残っているときは、窓を出すが「続ける」だけにする (ここでは破棄しない。理由を窓に書く)。編集セッションの一覧には、自分のセッションの行に「破棄」しか無く、続きを開く道が無いため

「破棄して本体を読み込む」は、その画面が覚えているセッションに自分が編集者として入っていればそれを、無ければ (読み込み直した画面など) サーバの一覧から上の判断で選んだ自分のセッションを破棄する。すでに破棄済みで断られたら、破棄できたものとして進む。ほかの失敗は、理由を知らせに出す。

### 9.4 UI 表示 (Q3 合意)

リソース一覧画面で:
- リソース行に「同時 active EditSession 件数」をバッジ表示 (`📝 3` 等)
- クリックで全 EditSession 一覧モーダル表示
- URL `/process-flow/edit/<id>?session=<editSessionId>` で個別 EditSession にアクセス

URL 経由で参加できることで、チャットツール (Slack 等) に URL を貼り付けて他者を招待する運用が可能 (Q3 メリット明記)。

---

## 10. AI participant 仕様

### 10.1 AI session の独立性 (Q4 合意)

AI も人間と同じ protocol で動作:

- AI 接続時に独立した sessionId が発番される (現状の MCP 接続パターン)
- AI は EditSession に participant として join できる
- role transition (Edit / View / take-over) は人間と完全に同じ規則に従う

### 10.2 責任追跡 — `parentHumanSessionId`

ユーザー指摘 (Q4): **「AI にプロンプトを与えた人に責任がある」**

AI session は以下のフィールドを保持:

```ts
interface AIParticipantInfo extends ParticipantInfo {
  sessionId: "ai-xyz-...";                // AI 自身の独立 ID
  parentHumanSessionId: "alice-...";      // 誰が指示した AI か
  displayLabel: "Alice@AI";               // 表示形式 (Q4 (ii) 採用)
}
```

### 10.3 表示形式 — `Alice@AI` (Q4 (ii) 採用)

- 識別子の構造: `<parentHumanLabel>@AI`
- URL safe (`@` は URL 安全文字)
- audit log で `savedBy: "Alice@AI"` の形式
- UI 表示で「誰が指示した AI か」が即座に分かる

### 10.4 自動削除対象外 (Q4 合意、§ 12 参照)

AI が Edit role の場合も自動削除対象外。詳細は § 12.2。

### 10.5 `onBehalfOfSession` 概念の扱い

**保持するが簡素化** (Q4 合意):

| 既存 (PR #888) | 本 spec |
|---|---|
| `actor` / `owner` の複雑な区別 | EditSession プロトコルに統合 (role + parentHumanSessionId) |
| `resolveOnBehalfOfSession` で borrow 関係を解決 | AI session 接続時に `parentHumanSessionId` を渡す簡素化 |
| AI session-borrow registry (#892) | **不要** (本プロトコルで代替) |

→ #892 は本プロトコル化に統合し、別 ISSUE としては不要。

---

## 11. URL とブックマーク

### 11.1 URL 構造

| パス | 意味 |
|---|---|
| `/process-flow/edit/<resourceId>` | 既定 EditSession (= 最新 active EditSession) を開く。無ければ新規作成 |
| `/process-flow/edit/<resourceId>?session=<editSessionId>` | 指定 EditSession に参加 (View で join) |
| `/process-flow/edit/<resourceId>/sessions` | 同一リソースの全 EditSession 一覧 (active + history) |

同様の URL 構造を Table / ViewDefinition / ScreenItems / Sequence / Designer (画面 GrapesJS / Puck) でも採用。

### 11.2 URL からの join (Q3 メリット)

チャット (Slack 等) に `https://harmony.example/process-flow/edit/abc?session=es01HX...` を貼り付けて、他者を View role で招待できる:

1. 貼り付けた URL を相手がクリック
2. ブラウザで開いた瞬間、`?session=` パラメータを解釈
3. `mcpBridge.request("editSession.attachAsView", { editSessionId })` 実行
4. View role で participants に追加
5. 即座に最新 payload を取得して表示 (memory store から、§ 13 参照)

### 11.3 URL のセキュリティ

- 現状の認証層 (workspace に attach できれば全リソース閲覧可) を超える分離は行わない (内製ツール前提)
- `editSessionId` は ULID-like で長く、推測攻撃に一定の耐性
- URL を貼られた相手は「workspace に access 権がある」前提

---

## 12. TTL と自動削除

### 12.1 TTL 設定 (Q2 合意、harmony.json で指定)

`harmony.json` (workspace 設定ファイル) に追加:

```json
{
  "editSession": {
    "ttlDays": 2,
    "discardedRetentionDays": 7,
    "draftHistoryRetentionDays": 7
  }
}
```

| 設定 | デフォルト | 意味 |
|---|---|---|
| `editSession.ttlDays` | 2 | Active からの最終操作経過時間 (これを超えると Discarded に自動遷移) |
| `editSession.discardedRetentionDays` | 7 | Discarded からの追加保持期間 (これを超えると完全削除) |
| `editSession.draftHistoryRetentionDays` | 7 | save / discard / transferEdit 時の payload snapshot 保持期間 |

現行実装の実効値は `@harmony/shared` の `EDIT_SESSION_TTL_DAYS` / `EDIT_SESSION_DISCARDED_RETENTION_DAYS` / `DRAFT_HISTORY_RETENTION_DAYS` を単一 source-of-truth とする。UI 文言は固定日数を書かず、これらの実効値または将来の workspace 設定値から表示する。

### 12.2 自動削除規則 (Q4 合意)

EditSession 単位で判定:

| 条件 | 自動削除 |
|---|---|
| Edit role の participant が 1 人でも存在 (人間 / AI 問わず) | **対象外** (削除しない) |
| 全員 View 状態 + EditSession.lastActivityAt から `ttlDays` 経過 | Active → Discarded に遷移 |
| Discarded 状態 + 最終遷移から `discardedRetentionDays` 経過 | 完全削除 |

理由 (Q4): Edit している人 (人間 / AI) を自動的に消すのは危険。横取り (take-over) で他者が強制 release する経路があるため、AI hang や放置 editor は人間の操作で解決可能。

### 12.3 Activity taxonomy との関係

既存 Activity taxonomy (live / active / idle / stale / abandoned) は **個別 participant の状態** を表現する。

自動削除判断は **EditSession 全体の状態** を見る。両者は独立した軸:

| 軸 | 主体 | 用途 |
|---|---|---|
| Activity taxonomy | participant | UI 表示 (presence badge / dropdown) |
| 自動削除判断 | EditSession | TTL 評価 / cleanup 周期 |

### 12.4 cleanup の実行

- 1 時間に 1 回の `setInterval` で `cleanupExpiredEditSessions()` 実行 (現実装の `cleanupAbandoned` を発展)
- Active → Discarded への遷移 (§ 5 step 6a) → broadcast `editSession.discarded` op:`ttl-expired`
- Discarded → 完全削除 (§ 5 step 6b) → broadcast `editSession.expired`

### 12.5 明示 discard / delete UX

「破棄 (discard)」 と 「完全削除 (delete)」 は別操作:

| 操作 | 対象 state | 遷移先 | 復元可否 | broadcast event |
|---|---|---|---|---|
| 「破棄」 | Active | Discarded | 可 (`discardedRetentionDays` 期間中) | `editSession.discarded` op:`manual` |
| 「完全削除」 | Discarded | (削除) | 不可 | `editSession.expired` |

UI:
- EditSessionDropdown または一覧画面のコンテキストメニューに「破棄」/「完全削除」 の 2 操作を提供
- 「破棄」の confirm: 「この編集セッションを破棄しますか? {discardedRetentionDays} 日間は復元可能です」
- 「完全削除」の confirm: 「履歴から完全に削除しますか? 復元不能です」
- 「完全削除」は Discarded 状態の EditSession にのみ提供 (Active からの直接 delete は禁止、安全策)

---

## 13. memory store と永続化

### 13.1 隔離単位の根本変更

| 旧モデル (PR #888) | 本 spec |
|---|---|
| `${clientId}:${type}:${id}` で隔離 | `${editSessionId}` で隔離 |
| session 単位 | EditSession 単位 |
| take-over 時に key rename 必要 | 不要 (editSessionId 維持) |
| 別 session が直接読めない | 別 session が editSessionId 経由で直接読める |

### 13.2 EditSessionStore 構造

```ts
class EditSessionStore {
  private store = new Map<string, EditSession>();   // key = editSessionId

  // lifecycle
  create(actorSessionId, resourceType, resourceId, displayLabel): EditSession;
  get(editSessionId): EditSession | null;
  delete(editSessionId): void;

  // participant 管理
  attachAsView(editSessionId, sessionId, displayLabel, parentHumanSessionId?): ParticipantInfo;
  detach(editSessionId, sessionId): void;
  setRole(editSessionId, sessionId, role: "Edit" | "View"): void;

  // edit
  update(editSessionId, payload, byEditorSessionId): { sequence: number };  // payload を更新、broadcast 発火
  fetchCurrentPayload(editSessionId): { payload, sequence } | null;          // 別 session の attach 時に呼ぶ

  // save
  save(editSessionId, bySessionId): SaveEvent;

  // take-over (atomic)
  transferEdit(fromSessionId, toSessionId, editSessionId): { from, to };

  // cleanup
  cleanupExpired(now: Date, ttlDays: number, retentionDays: number): EditSession[];
}
```

### 13.3 attach 時の initial fetch (根本欠陥の解消)

別 session が attach する流れ (= § 1.1 の根本欠陥を解消する経路):

```
1. user clicks "閲覧開始" (or URL ?session=<id> でロード)
2. frontend: mcpBridge.request("editSession.attachAsView", { editSessionId })
3. server: editSessionStore.attachAsView(editSessionId, sessionId)
4. server: fetchCurrentPayload(editSessionId) → payload + sequence を取得
5. server: response { participantInfo, payload, sequence }
6. frontend: payload を即座に表示 (broadcast 待ちでない)
7. frontend: その後 broadcast `editSession.update` で追従
```

**これにより「後から接続した viewer」も最新 state を即座に取得できる**。

### 13.4 永続化戦略 (B.5 議論への決着)

PR #888 で議論した B.5 (案 2 / 案 3 のどちらか) は本 spec で **決着がつく**:

| 永続化対象 | タイミング | 場所 |
|---|---|---|
| EditSession 自体 (active) | acquire 時 | in-memory `EditSessionStore` のみ |
| EditSession 自体 (history) | save 時 + Discarded 遷移時 | FS `<workspace-root>/.edit-sessions/<editSessionId>.json` (#856 dataDir 分離仕様: workspace root 直下、`<dataDir>` 配下ではない — 編集セッション管理は workspace 全体のメタデータ扱い) |
| 中間 payload (mid-edit) | update 毎 | in-memory `EditSession.payload` + FS `<workspace-root>/.edit-sessions/<editSessionId>.json` |
| save の payload | save 操作時 | 本体ファイル + EditSession.saveHistory |

**active draft は file-backed**: 別 session が attach した時は memory から fetch できるが、backend restart 後の復元にも耐えるため update 毎に active draft を FS に永続化する。永続化 write は editSessionId ごとの queue で直列化し、古い update が新しい update を上書きしないようにする。

→ B.5 は **案 3 (active draft file-backed)** を採用する。PR #888 時点の「初回 FS 書き込み」ではなく、edit-session payload 全体を active draft として扱う。

> **編集できるリソースの種別** (`DRAFT_RESOURCE_TYPES`、`shared/src/draftResourceTypes.ts`): table / process-flow / view / view-definition / page-layout / screen-item (画面項目 + 業務部品レイアウト) / sequence / generic-definition / business-flow (業務フロー) / report (帳票) / extension / convention / flow / er-layout。
> 旧エディタ (GrapesJS / Puck) の廃止 (2026-10) に伴い、旧デザイン本体の種別 `screen` / `page-layout-design` / `puck-data` と、その HTML 本体の分離保存 (design payload companion) は無い。
> business-flow / report の resourceId は文書の ID (`<dataDir>/business-flows/<id>.json` / `reports/<id>.json`)、payload は文書全体で、保存すると文書のファイルを書き、`businessFlowChanged` / `reportChanged` を配信する。

### 13.5 backend crash 耐性

Active EditSession の中間状態は update 毎に FS に永続化される。crash / backend restart 時:

- `.edit-sessions/<editSessionId>.json` から metadata / sequence を復元できる
- 最後の update 永続化前に process が落ちた場合のみ、直前の debounce window 分は失われる可能性がある

→ UX 上は「ブラウザ再起動・backend restart 後も active draft を復元できる」契約とする。

### 13.6 history snapshot 永続化パス

draft history snapshot は以下のパスに保存する:

```
<workspaceRoot>/.edit-sessions-history/<resourceType>/<resourceId>/<historyId>.json
```

`historyId` の形式は `<timestamp-safe>--<sessionIdPrefix>-<rand>` である。
`timestamp-safe` は ISO8601 タイムスタンプのコロン `:` を `-` に置換したもの (Windows ファイル名互換)。
二重ハイフン `--` を区切り文字として timestamp 部と sessionId prefix 部の境界を明示する。

例: `2026-05-07T18-30-00.000Z--es01hxabc-f3a9.json`

snapshot 取得契機は EditSession の `discard` / `transferEdit` / `save` 時。fire-and-forget で記録され、本処理を阻害しない。

`draftHistoryRetentionDays` を経過した snapshot は `cleanupExpired({ olderThanDays })` で自動削除される。削除は `setInterval` 1 時間周期の cleanup に組み込む (§ 12.4 参照)。

なお `.edit-sessions-history/` は § 13.4 表の `.edit-sessions/` (EditSession 本体 history FS) とは別ディレクトリである。前者は **payload snapshot** の保持、後者は **EditSession 自体 (metadata + saveHistory)** の保持と責務が分かれる。

---

## 14. broadcast プロトコル

既存 `collab-presence.md` § 7 (Opaque envelope) を継承し、event 名を整理:

### 14.1 EditSession 関連 event

| event | 発火タイミング | data |
|---|---|---|
| `editSession.created` | 新規 EditSession 作成 | `{ editSession: EditSession }` |
| `editSession.attached` | participant が join | `{ editSessionId, participant }` |
| `editSession.detached` | participant が離脱 | `{ editSessionId, sessionId }` |
| `editSession.roleChanged` | role 遷移 (take-over 含む) | `{ editSessionId, sessionId, oldRole, newRole, transferTo? }` |
| `editSession.update` | mid-edit (payload 更新) | `{ editSessionId, sequence, payload, senderSessionId }` (opaque) |
| `editSession.saved` | save 操作 | `{ editSessionId, savedBy, savedAt, sequence }` |
| `editSession.discarded` | Discarded 遷移 | `{ editSessionId, reason: "manual" \| "ttl" }` |
| `editSession.expired` | 完全削除 | `{ editSessionId }` |
| `presence.update` | activity taxonomy 遷移 | (既存 collab-presence.md と同じ) |

### 14.2 旧 event との対応

| 旧 event (PR #888) | 新 event |
|---|---|
| `lock.changed` op:`acquired` | `editSession.created` (initial Edit participant 含む) |
| `lock.changed` op:`released` | `editSession.roleChanged` (Edit → View) |
| `lock.changed` op:`transferred` | `editSession.roleChanged` (transferTo 付き、atomic) |
| `lock.changed` op:`force-released` | `editSession.detached` (forced=true) |
| `draft.changed` op:`updated` | (削除、`editSession.update` に統合) |
| `draft.changed` op:`committed` | `editSession.saved` |
| `draft.changed` op:`discarded` | `editSession.discarded` |
| `draft-update` (opaque) | `editSession.update` (本 spec の opaque envelope) |

### 14.3 broadcast の wsId scoping

既存 wsBridge の `wsId` scoping (workspace 単位) は維持。同一 workspace の全 client にのみ broadcast される。

---

## 15. API シグネチャ

### 15.1 backend (新規 / 変更)

#### `backend/src/editSessionStore.ts` (新規)

§ 13.2 のクラス定義参照。

#### `backend/src/wsBridge.ts` request handler (新規)

```ts
// 新 request
"editSession.create" — params: { resourceType, resourceId } → EditSession
"editSession.attachAsView" — params: { editSessionId } → { participant, payload, sequence }
"editSession.detach" — params: { editSessionId } → void
"editSession.setRole" — params: { editSessionId, role: "Edit" | "View" } → ParticipantInfo
"editSession.transferEdit" — params: { editSessionId, toSessionId } → { from, to }
"editSession.update" — params: { editSessionId, payload } → { sequence }
"editSession.save" — params: { editSessionId, force?, stage? } → { ok: true, saveEvent?, warnings? } | { ok: false, conflict: { other: { …, kind?: "session" | "external" } } }。本体に書けなければ失敗 (§8.3.1)
"editSession.rebase" — params: { editSessionId, forget? } → { ok: true }。画面が原本を読む前に送り、応答を待ってから読む。サーバは今の版を元として覚える (forget なら元を忘れる) (§9.3.1)
"editSession.discard" — params: { editSessionId } → void
"editSession.list" — params: { resourceType, resourceId } → EditSession[]
"editSession.fetchPayload" — params: { editSessionId } → { payload, sequence }
```

#### 既存 API の扱い (互換性 / 撤去)

| 既存 API (PR #888) | 本 spec での扱い |
|---|---|
| `lock.acquire` | 削除 (`editSession.create` に統合) |
| `lock.release` | 削除 (`editSession.setRole(View)` に統合) |
| `lock.forceRelease` | 削除 (Phase 6: `editSession.detach` forced=true 経路に統合) |
| `lock.subscribeAsViewer` | 削除 (`editSession.attachAsView` に統合) |
| `lock.unsubscribeViewer` | 削除 (`editSession.detach` に統合) |
| `lock.transferLock` | 削除 (`editSession.transferEdit` に統合) |
| `lock.list` | 削除 (`editSession.list` に統合) |
| `draft.update` | 削除 (`editSession.update` に統合) |
| `draft.commit` | 削除 (`editSession.save` に統合) |
| `draft.discard` | 削除 (`editSession.discard` に統合) |
| `draft.read` / `draft.readLatest` | 削除 (`editSession.fetchPayload` に統合) |
| `presence.heartbeat` / `presence.list` / `presence.register` | 維持 (independent channel、§ 14.1 参照) |

### 15.2 frontend (新規 / 変更)

#### `frontend/src/hooks/useEditSession.ts` (大幅改訂)

```ts
interface UseEditSessionOptions {
  resourceType: DraftResourceType;
  resourceId: string;
  editSessionId?: string;  // URL ?session= から復元時 / 新規作成時は undefined
}

interface UseEditSessionResult {
  editSession: EditSession | null;
  myRole: "Edit" | "View" | null;  // 自分の現在 role
  participants: ParticipantInfo[];
  payload: unknown;
  startEditing(): Promise<void>;     // 新規 EditSession 作成 + Edit role
  attach(editSessionId): Promise<void>;  // 既存 EditSession に View で join
  takeOver(): Promise<void>;          // View → Edit (atomic、prevEditor は View に降格)
  releaseEdit(): Promise<void>;       // Edit → View
  save(): Promise<void>;
  discard(): Promise<void>;
  detach(): Promise<void>;
}
```

#### 関連 hooks

- `usePresenceHeartbeat` — 維持 (presence channel 独立)
- `usePresenceRegistry` — 維持 (participant の activity 状態を見る用途)
- `useResourceEditor` — 内部実装を `useEditSession` ベースに改訂、外部 API は互換維持を推奨

#### UI components (改訂)

- `EditSessionDropdown.tsx` — `editSession.list` 経由で全 active EditSession + 過去履歴を表示
- `EditSessionBadge.tsx` / `PresenceBadge.tsx` — そのまま継続 (旧 `SessionBadge.tsx` は Phase 6 で削除)
- `TransferNotificationBanner.tsx` — `editSession.roleChanged` event listen のみ (旧 `lock.changed` listen は Phase 6 で削除)

#### 参加者の表示名と「他の人が編集中」の表示

- 編集者の名前は、付けられた表示名 (AI は `Alice@AI` 形式) をそのまま使う。表示名が無い、またはブラウザのセッション ID (UUID) がそのまま入っている参加者は「ゲスト (先頭 4 文字)」と表示する (`utils/participantLabel.ts`)。一覧・バナー・強制解除の確認・保存競合・履歴のどこでも同じ表記にする
- `EditSessionDropdown` は、閉じた状態でも `editSession.list` を取得し、正規版を見ている (読み取り専用の) ときは「他 N 件が編集中」を出す。N は、破棄されておらず、編集者が自分以外の編集セッションの数
- 一覧の取得に失敗したときは、直前の一覧を保ったまま数回やり直し、接続が復帰したときにも取り直す。他のリソースの編集セッションの broadcast では取り直さない

---

## 16. 既存 spec との関係

### 16.1 `collab-presence.md` (#876)

**位置付け**: 本 spec の overture (序章) として残し、本 spec が正規プロトコルを担う。

`collab-presence.md` で書かれた以下は **継続有効**:
- Direction B 採用根拠 (§ 2)
- Forward-Compat 4 原則 (§ 3) — ただし原則 ④ の解釈は本 spec で純粋化される (§ 13.4)
- Activity taxonomy (§ 9)
- AI 借受の方針 (§ 10) — ただし簡素化 (§ 10.5)

`collab-presence.md` の以下は **本 spec で置き換え**:
- § 4 アーキテクチャ (lockManager / draftStore / presenceManager の 3 層) → § 3 EditSession 一級概念
- § 5 lock 状態遷移 → § 5 / § 6 EditSession ライフサイクル + role
- § 6 Heartbeat 仕様 → § 14.1 で `presence.heartbeat` を継続維持 (本 spec の broadcast プロトコルに統合、event 名のみ整理)
- § 7 opaque envelope → § 14 broadcast プロトコル
- § 8 Take-over フロー → § 7 take-over の atomic 仕様
- § 11 既存 spec との関係 → 本 spec の § 16 で再整理

### 16.2 `edit-session-draft.md` (#683)

**位置付け**: 旧モデル (lock + draft + onBehalfOfSession の 3 層) の正規仕様。本 spec で **置き換え**。

D-1 ~ D-12 の設計判断は以下の扱い:
- D-1 (autosave 廃止) — 維持 (本 spec § 8 も明示保存式)
- D-2 (サーバ側 draft 管理) — 概念は維持、実装は本 spec で再設計 (§ 13)
- D-3 ~ D-7 (lock 関連) — 本 spec の EditSession + role に置き換え (§ 3 / § 5 / § 6 / § 7)
- D-8 (対象エディタ範囲) — 本 spec § 11 / § 15.2 で同範囲を継承 (ProcessFlow / Table / ViewDefinition / ScreenItems / Sequence / Designer)
- D-9 (maturity との別軸) — 本 spec § 16.5 (`draft-state-policy.md` との関係) で同方針を継承
- D-10 (dirty マーク) — 本 spec では editor が unsaved 編集を持つ間は `myRole === "Edit"` + `payload !== lastSaved` で表現 (UI components 改訂は § 15.2 で言及)
- D-11 (編集モード UI 共通化) — 本 spec § 15.2 の `useEditSession` 改訂で同共通化を継続
- D-12 (マルチ workspace との関係) — 本 spec § 16.3 で `workspace-multi.md` 別軸として独立、衝突なし

### 16.3 `workspace-multi.md` (#679)

**位置付け**: 別軸 (複数 workspace の同時並行編集)、本 spec と独立。衝突なし。

### 16.4 `multi-editor-puck.md` (#806)

**位置付け**: editorKind / cssFramework の解決順序、本 spec と独立。

### 16.5 `draft-state-policy.md`

**位置付け**: 業務リソースの maturity (draft / committed) policy。本 spec の draft (= edit session の payload) とは別軸 (本 spec では「edit-session payload」と呼ぶことで用語衝突を回避)。

---

## 17. Direction A (CRDT) への移行可能性

### 17.1 現状の判断 (Q3 (a) 合意)

ユーザー本来の要望: **「複数人同時 Edit (CRDT 風、Google Docs / Notion)」**

これは Direction A (Loro CRDT 採用) に相当し、#855 で 8-12 週見積もり / schema-first 思想と衝突する不採用根拠で見送り。**本 spec では未採用**、将来再評価の余地として残す。

### 17.2 本 spec から Direction A への移行コスト

`collab-presence.md` § 3 の Forward-Compat 4 原則を本 spec も継承するため、Direction A 移行コストは引き続き **8-12 週 → 5-8 週** に低減される設計を維持:

| 原則 | 本 spec での実装 | A 移行時 |
|---|---|---|
| ① opaque envelope | § 14 broadcast プロトコルで継続 | payload を Loro update binary に swap、envelope 不変 |
| ② lock 2 層化 | EditSession の `Edit` role が UI hint として機能 | サーバ強制を撤去、UI hint のみ残す |
| ③ presence 独立 | § 12.3 で presence channel 維持 | そのまま流用 |
| ④ snapshot only | § 13.4 で純粋化 | そのまま流用 |

### 17.3 Direction A 移行時の追加変更

- 1 EditSession 内で `Edit` role を **複数許容** (= CRDT による同時編集)
- payload を JSON から Loro doc に置換
- 同時編集の衝突解決 (LWW) と schema validator の関係を再設計
- これらが 5-8 週級の追加実装

### 17.4 移行判断の trigger

本 spec 運用で以下のいずれかが顕在化した場合、Direction A 移行を再評価:
- 「同一 EditSession 内で 2 人以上が同時に編集したい」要望が常時 3 件以上
- リアルタイム collab を期待する顧客要件
- AI と人間が同じキャレットで作業する pair-programming 要求

---

## 18. 受け入れ基準 / セキュリティ考慮事項

### 18.1 受け入れ基準

実装シリーズで以下を全て満たすこと:

- [x] § 3 EditSession 概念の正規実装
- [x] § 5 ライフサイクル 1-6 step が動作 (vitest + e2e)
- [x] § 7 take-over の atomicity (View → Edit / Edit → View が同一 critical section)
- [x] § 8 save 規則 (Edit のみ可 / 全員 View なら誰でも可、audit log 必須)
- [x] § 9 複数 EditSession 並存 + last-save-wins 警告ダイアログ
- [x] § 10 AI participant + `Alice@AI` 表示 + `parentHumanSessionId` 保持
- [x] § 11 URL `?session=<editSessionId>` 経由の attach
- [x] § 12 TTL 2 段階 (Active → Discarded → 完全削除) の自動削除
- [x] § 13 attach 時の initial fetch (memory store から最新 payload 取得) — § 1.1 根本欠陥の解消
- [x] § 14 broadcast プロトコルの新 event 一式
- [x] PR #888 の旧 API (lock / draft 系) を全削除 (§ 15.1 表参照)
- [x] 既存 spec (`collab-presence.md` / `edit-session-draft.md`) からの参照リンク追加

### 18.2 セキュリティ考慮事項

- **EditSessionId の推測攻撃**: ULID-like で十分長く、推測困難。ただし brute-force は技術的に可能 → workspace 認証層が一次防御
- **URL 経由の招待**: workspace 認証を通っていれば View 可能 (内製ツール前提)
- **take-over の濫用**: 元 owner の同意なしに take-over 可能 (View 経由は必須)。誤操作は 7 日 history で復元可能
- **AI 操作の責任**: `parentHumanSessionId` で常に追跡、`Alice@AI` 表示で audit 容易
- **payload opaque**: server は payload 中身を解釈しない → schema 違反 payload も transit する。viewer 側 UI で warning 表示 (本 spec ではこれを許容、edit 不可なので安全)

### 18.3 性能考慮事項

- mid-edit broadcast は debounce (frontend 300ms throttle 維持)
- presence broadcast は state 遷移時のみ
- cleanup は 1h 間隔 setInterval
- EditSessionStore は in-memory Map、entry 数は active 数 + history 数で限定的

### 18.4 移行戦略 (PR #888 → 本 spec)

PR #888 マージ済の現実装は **過渡的扱い**。本 spec 実装シリーズで以下を段階的に置き換える:

1. EditSessionStore 新規実装 (Phase 1)
2. wsBridge の新 request handler 追加 (Phase 2)
3. frontend useEditSession 改訂 (Phase 3)
4. 旧 API (lock.* / draft.*) を deprecation 経路で並行運用 (Phase 4)
5. UI components 改訂 + URL `?session=` の正規化 (Phase 5)
6. 旧 API 完全削除 + 既存 spec 改訂 (Phase 6) ✅ 完了 (#903)
7. テスト + e2e (Phase 7)

各 Phase は別子 ISSUE として分割、統合 PR で main マージ。

---

## 19. 改訂履歴

| 日付 | 内容 |
|---|---|
| 2026-05-07 | 新設 (#876 / #855 派生 Direction B 実装の根本欠陥を解消する正規プロトコル) |
| 2026-05-07 | Phase 6 (#903): 旧 API 完全削除 (lock.* / draft.* MCP tools / handlers / lockManager.ts / draftStore.ts / onBehalfOfSession.ts 削除)、useEditSessionLegacy 削除、SessionBadge.tsx 削除、TransferNotificationBanner の lock.changed listen 削除、useDraftRegistry を editSession.list ベースに移行。§15.2 UI components 欄・§15.1 互換性表を更新。|
| 2026-10-11 | 参加者の表示名の決め方 (ゲスト表記) と、閉じたバッジの「他 N 件が編集中」を §15.2 に追記。 |
| 2026-12-23 | #1775: 本体ファイルに書けなかった保存を、どの種類でも失敗にする (§8.3.1)。編集セッションを通らない保存の道の一覧 (§8.3.2)。編集セッションを通らない書き込みの検出と `editSession.rebase` (§9.3.1)。 |
