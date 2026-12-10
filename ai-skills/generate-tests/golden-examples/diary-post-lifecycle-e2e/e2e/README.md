# golden-examples/diary-post-lifecycle-e2e

> **ORM の前提**: この golden の DB 検証・seed は **Prisma (`techStack.backend.orm` が `prisma` または省略のとき、既定)** の書き方。`orm: typeorm` のときは `ai-skills/generate-tests/SKILL.md` の「DB 検証の ORM 別の書き方」で `DataSource` / `Repository` に読み替える (1 つのテストに 2 つの ORM を混ぜない)。

diary アプリ (`examples/diary/harmony.json`) を題材にした
`/generate-tests` スキルの P4 (Playwright E2E) ゴールデン出力。

**シナリオ 1**: ログイン → 投稿一覧 → 新規投稿作成 → 投稿詳細 → 編集 → 削除 (`post-lifecycle.e2e.spec.ts`)

**注意**: diary の `entities.screenTransitions[]` は空で、画面の `events[]` は呼ぶ処理フローを持つが次の画面は持たない
(処理フローにも `screenTransition` が無い)。そのため本 golden は **3次 path-based fallback** で遷移を推測して生成している。
各ステップに `// TODO: screenTransitions 補完待ち` コメントを付与済み。

---

## 対象 screens (diary harmony.json より)

| screen.id | name | kind | path |
|---|---|---|---|
| `login` | ログイン | login | /login |
| `post-list` | 投稿一覧 | list | / |
| `post-detail` | 投稿詳細 | detail | /post/:postId |
| `post-edit` | 投稿編集 | form | /post/edit/:postId? |
| `tag-management` | タグ管理 | list | /tags |

## 遷移導出フロー

```
遷移導出 3段 fallback:

1次ソース: entities.screenTransitions[]
  → diary では [] (空配列) のためスキップ

2次ソース: screen.events[].handlerFlowId → ProcessFlow → next screen
  → diary の events[] は処理フローを呼ぶ (login / post-create / post-update / post-delete / post-search / logout ほか) が、
    次の画面の指定が無いためスキップ

3次ソース: path-based 推測 (本 golden が採用)
  kind 慣習:
    login  → list   (ログイン成功 → トップの一覧画面)
    list   → form   (一覧の "新規作成" ボタン → フォーム)
    form   → detail (作成/更新 → 詳細画面)
    detail → form   (詳細の "編集" ボタン → フォーム)
    detail → list   (詳細の "削除" ボタン → 一覧)
    form   → list   (キャンセル → 一覧)

生成された遷移チェーン (post-lifecycle):
  ログイン (/login) → 投稿一覧 (/) → 投稿編集 (/post/edit)
  → [作成後] 投稿詳細 (/post/:postId) → 投稿編集 (/post/edit/:postId)
  → [更新後] 投稿詳細 (/post/:postId) → [削除後] 投稿一覧 (/)
```

---

## PLACEHOLDER 解決表

各 PLACEHOLDER は diary アプリの実装に合わせて置換すること。

| PLACEHOLDER | 解決元 | 推定値 / 確認方法 |
|---|---|---|
| `TEST_USER.password` | テスト用パスワード | `apps/api/prisma/seed.ts` の testuser パスワードを確認 |
| `passwordHash` | 試験の利用者のハッシュ (bcrypt の `password`) | アプリのハッシュ方式が違えば作り直す |
| `[data-testid="posts"]` | 投稿一覧コンポーネント | `apps/web/src/app/(dashboard)/page.tsx` を確認 |
| `[data-testid="postTitle"]` | 投稿タイトル input (画面項目 ID) | `apps/web/src/app/post/edit/page.tsx` を確認 |
| `[data-testid="postBody"]` | 投稿本文 input/textarea (画面項目 ID) | 同上 |
| `[data-testid="saveButton"]` | フォーム送信ボタン (画面項目 ID) | 同上 |
| `[data-testid="postTitle"]` | 詳細画面のタイトル表示 (画面項目 ID) | `apps/web/src/app/post/[id]/page.tsx` を確認 |
| `[data-testid="postBody"]` | 詳細画面の本文表示 | 同上 |
| `[data-testid="editButton"]` | 詳細画面の編集ボタン (画面項目に無い。実装の名前に合わせる) | 同上 |
| `[data-testid="deleteButton"]` | 詳細画面の削除ボタン (画面項目に無い。定義にあるのは削除実行の `deleteConfirm`) | 同上 |
| `[data-testid="post-{id}"]` | 一覧の投稿 item (画面項目に無い。項目は `posts`) | `apps/web/src/app/(dashboard)/page.tsx` を確認 |
| `POST /api/posts` | 投稿作成 API | ProcessFlow `post-create` の httpRoute を確認 |
| `PUT /api/posts/:id` | 投稿更新 API | ProcessFlow `post-update` の httpRoute を確認 |
| `DELETE /api/posts/:id` | 投稿削除 API | ProcessFlow `post-delete` の httpRoute を確認 |
| `POST /api/auth/login` | ログイン API | `apps/api/src/auth/auth.controller.ts` を確認 |
| `accessToken` | JWT レスポンスキー | `apps/api/src/auth/auth.service.ts` を確認 |
| `localStorage.setItem('accessToken', ...)` | フロントエンドの auth 保存方式 | `apps/web/src/lib/auth.ts` 等を確認 |

### ProcessFlow → httpRoute 解決ログ

| ProcessFlow | id | httpRoute | 成功の応答 |
|---|---|---|---|
| ログイン | `login` | POST /api/auth/login | 200 |
| 投稿作成 | `post-create` | POST /api/posts | 201 (`postId`) |
| 投稿更新 | `post-update` | PUT /api/posts/:id | 200 (`postId`・`updatedAt`) |
| 投稿削除 | `post-delete` | DELETE /api/posts/:id | 204 (本文なし) |
| 投稿詳細取得 | `post-detail-get` | GET /api/posts/:id | 200 (`post`) |

---

## ファイル構成

```
diary-post-lifecycle-e2e/
├ playwright.config.ts           — Playwright 設定 (testDir './e2e'・SQLite workers=1)
└ e2e/
   ├ env.ts                      — 番号
   ├ global-setup.ts             — DB・backend・web を立てて消す (SETUP.md の SQLite の版)
   ├ post-lifecycle.e2e.spec.ts  — 投稿ライフサイクル E2E (シナリオ 1)
   ├ helpers/
   │  ├ auth.ts                  — loginAs() / loginViaUI() / logout()
   │  └ db.ts                    — seedTestData() / track() / truncateTestData()
   └ README.md                   — 本ファイル
```

---

## シナリオテストケース一覧 (post-lifecycle.e2e.spec.ts)

| # | テスト内容 | spec anchor | 遷移導出 |
|---|---|---|---|
| 1 | 投稿一覧画面が表示される | Scenario post-lifecycle step:2, Screen post-list item:posts | 3次 path-based |
| 2 | 新規投稿作成フォームを表示して投稿を作成できる | Scenario post-lifecycle step:3-4 via ProcessFlow post-create | 3次 path-based |
| 3 | 投稿詳細画面が表示され入力した内容が確認できる | Scenario post-lifecycle step:5 | 3次 path-based |
| 4 | 投稿編集フォームで内容を更新できる | Scenario post-lifecycle step:6-7 via ProcessFlow b3a1c2d4 | 3次 path-based |
| 5 | 投稿を削除すると一覧から消える | Scenario post-lifecycle step:8-9 via ProcessFlow c4d5e6f7 | 3次 path-based |
| 6 | 完全シナリオ: login → 一覧 → 作成 → 詳細 → 編集 → 削除 | Scenario post-lifecycle step:1〜9 | 3次 path-based |

---

## 第2シナリオ再 invocation 例 (タグ管理 → 投稿作成で新タグ選択)

受け入れ基準 2 の後者シナリオ。本 golden には含めていないが、以下の手順で再 invocation できる。

### /generate-tests での起動形式

```
/generate-tests --scenario-name "タグ管理→新タグ付き投稿作成" \
  tag-management \
  post-edit
```

または

```
/generate-tests --scenario \
  tag-management \
  post-edit
```

### 想定シナリオ構成

```
step 1: ログイン
step 2: タグ管理画面 (/tags) 表示
  // Spec: Scenario tag-post-creation step:2
  // TODO: screenTransitions 補完待ち
  → page.goto('/tags') → タグ一覧 data-testid="tags" 確認

step 3: 新規タグ作成
  // Spec: Scenario tag-post-creation step:3
  → タグ名 input 入力 → 追加ボタン → POST /api/tags → タグ一覧に追加確認

step 4: 投稿作成フォームへ遷移
  // Spec: Scenario tag-post-creation step:4
  // TODO: screenTransitions 補完待ち (タグ管理 → 投稿作成への遷移)
  → page.goto('/post/edit') または ナビゲーションリンク

step 5: 新タグを選択して投稿作成
  // Spec: Scenario tag-post-creation step:5 via ProcessFlow 投稿作成 (post-create...)
  → title / body 入力 → タグ選択で step 3 で作成したタグをチェック
  → POST /api/posts → { tags: [{ id: <newTagId> }] }

step 6: 詳細画面でタグ確認
  // Spec: Scenario tag-post-creation step:6
  → /post/:postId → タグラベルに新タグ名が表示されること
```

### 第2シナリオで必要な PLACEHOLDER

| PLACEHOLDER | 解決元 |
|---|---|
| `[data-testid="tags"]` | タグ管理コンポーネント (c0bd613a...) の実装 |
| `[data-testid="newTagName"]` | タグ追加 input の data-testid |
| `[data-testid="createTagButton"]` | タグ追加ボタンの data-testid |
| `[data-testid="tagCheckbox-{tagId}"]` | 投稿フォームのタグ選択 checkbox (画面項目に無い。項目は `tagIds`) |
| `POST /api/tags` | タグ作成 ProcessFlow の httpRoute |

---

## 実行方法

```bash
# アプリのルートで。DB・backend・web は e2e/global-setup.ts が立てて、終わったら消す
npx playwright test --workers=1

# 特定スペックのみ実行
npx playwright test post-lifecycle --workers=1

# ヘッドフル実行 (デバッグ時)
npx playwright test post-lifecycle --headed --workers=1

# デバッグモード (ステップ実行)
npx playwright test post-lifecycle --debug
```

---

## D-4 anchor 再生成手順

screenTransitions または events[] が補完された場合 (`#864` close 後)、以下で再生成できる:

```bash
# /generate-tests スキルを再実行
# (anchor 外の人手追記 assertion は保護される)
/generate-tests --scenario-name "投稿ライフサイクル" \
  login \
  post-list \
  post-edit \
  post-detail
```

再生成時は `===HARMONY_GENERATED_SECTION_START scenario=post-lifecycle===` から
`===HARMONY_GENERATED_SECTION_END===` の間のみ overwrite される (D-4)。

---

## mental invocation 結果 (P4 確認)

`/generate-tests --scenario-name "投稿ライフサイクル" <screenId1> <screenId2> ...` を実行した場合の想定動作:

1. **引数解析**: `--scenario-name` フラグあり → P4 E2E シナリオ生成ルートへ
2. **harmony.json 読込**: techStack.frontend.framework=next, techStack.auth.method=jwt ✓
3. **screen path index 構築**:
   - `login` → path="/login" (kind=login) ✓
   - `post-list` → path="/" (kind=list) ✓
   - `post-edit` → path="/post/edit/:postId?" (kind=form) ✓
   - `post-detail` → path="/post/:postId" (kind=detail) ✓
4. **遷移導出**: screenTransitions=[] → 3次 path-based fallback を選択 ✓
5. **kind 慣習適用**:
   - login→list: ログイン → "/" ✓
   - list→form: 一覧 → "/post/edit" ✓
   - form→detail: 作成後 → "/post/:postId" ✓
   - detail→form: 編集 → "/post/edit/:postId" ✓
   - detail→list: 削除後 → "/" ✓
6. **anchor 付与**: 全 step に `// Spec: Scenario post-lifecycle step:N` + TODO コメント ✓
7. **ProcessFlow index**: 投稿作成/更新/削除の httpRoute を ProcessFlow JSON から解決 ✓
8. **生成ファイル**: `post-lifecycle.e2e.spec.ts` (本 golden と構造一致) ✓

### P4 受け入れ基準の充足状況 (#873 より)

| # | 受け入れ基準 | golden での実現 | 充足 |
|---|---|---|---|
| 1 | テンプレート SCENARIO.md 新規作成 | `templates/e2e/playwright/SCENARIO.md` | ✅ |
| 2a | シナリオ 1: login→一覧→作成→詳細→編集→削除 | `post-lifecycle.e2e.spec.ts` steps 1〜9 | ✅ |
| 2b | シナリオ 2: タグ管理→タグ追加→投稿作成で新タグ選択 | README の再 invocation 例として PLACEHOLDER 提示 | ✅ |
| 3a | 遷移導出: screenTransitions[] から導出 (1次) | SCENARIO.md 14節 + fallback ロジック定義済み | ✅ |
| 3b | 遷移導出: events.handlerFlowId → ProcessFlow 完了後 (2次) | SCENARIO.md 14節 定義済み | ✅ |
| 3c | 遷移導出: path+kind 推測 (3次 fallback) + TODO コメント | golden 全ステップに `// TODO: screenTransitions 補完待ち` | ✅ |
| 4 | DOM 検証 (`data-testid` query → 値確認) | `page.getByTestId()` + `toContainText()` / `toHaveValue()` | ✅ |
| 5 | CI 統合 (playwright headless + playwright.config.ts) | `playwright.config.ts` (workers=1, headless) | ✅ |

---

## P5 (AI flow mock + 実 API 切替) への申し送り

- `post-lifecycle.e2e.spec.ts` の step 4 / 7 / 8 で `page.waitForResponse()` により API 呼び出しを監視している。
- P5 では `page.route()` による API mock と、実 API への切替テストが候補。
  - mock 切替フラグ: `process.env.USE_MOCK_API` で `page.route()` を有効/無効化
  - AI flow mock: ProcessFlow JSON の `steps[kind=external]` をモックする設計
- auth helper の `loginAs()` は API 経由のため、`page.route('**/api/auth/login', ...)` で mock 可能。
- DB ヘルパーは現在 Prisma 直接接続。P5 では試験用の API を足して (定義には無い)、API 経由の seed に切り替えられる。
- サーバの起動は `e2e/global-setup.ts` が受け持つので、CI でも同じ形で流せる (docker か `E2E_DATABASE_URL` が要る。SQLite はどちらも要らない)。
