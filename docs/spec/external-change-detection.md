---
description: "外部で書き換えられた設計ファイルの検知 (ファイル監視・画面への反映・自分の書き込みの除外)"
status: current
category: ops
---

# 外部での更新の検知

設計ファイルが、この backend の外 (エディタ・git・別の AI など) で書き換えられたことを検知して、画面へ知らせる。

画面は、開いた設計を保存まで読み直さない。外で書き換えられたのに気づかないと、古い内容で上書き保存して、外での変更を失う。

## 動き

1. 画面が backend に接続して最初の要求を出したとき、そのワークスペースのデータフォルダ (`harmony.json` の `dataDir`) の監視を始める。**フォルダごとに**監視する (`screens` / `tables` / … / `generic-definitions/<種類>` とデータフォルダ自身。あとから作られたフォルダも足す)。再帰の監視は使わない (Node の Linux の実装は、隠しフォルダ — `.harmony-backups` など — を含めてファイルごとに監視を作り、開始が重く、監視の数の上限にも当たりやすいため)
2. 設計ファイル (`screens` / `tables` / `process-flows` / `actions` / `sequences` / `views` / `view-definitions` / `page-layouts` / `business-flows` / `reports` / `screen-items` / `generic-definitions/<種類>` / `layout-components.json` / `layout-components/<id>.json` (独自部品の 1 件 1 ファイルの形。#1801) / `conventions/catalog.json` と `conventions/<区分>/<キー>.json` (規約。1 件 1 ファイルの形は #1830。`conventionsChanged` で知らせる) / `screen-flow-positions.json` と `screen-transitions/<id>.json`・`screen-flow-positions/<集まり>/<id>.json` (画面の遷移・画面フローの配置。#1831。`projectChanged` (`reload: true`) で知らせ、画面フローが読み直す) / `er-layout.json` と `er-layout/<集まり>/<id>.json` (ER 図の配置。#1831。`erLayoutChanged`) / `approvals/`・`review-comments/`・`generation/` の 1 件のファイル (運用の記録。#1832。`opsChanged`) / `design-check/<集まり>/<id>.json` (点検の設定。#1832。`designCheckChanged`) / `extensions/<種類>.json` と `extension-entries/<種類>/<名前>.json` (拡張。#1832。`extensionsChanged`。前の形の拡張のファイルも、これまで見張っていなかったので足した)) の変化を、300 ms まとめて受ける。隠しフォルダ・一時ファイル・退避ファイルは見ない
3. AI が書き換えたときと**同じ通知** (`tableChanged { tableId }` など) を、そのワークスペースを開いている全画面へ送る (`external: true` 付き)。あわせて、全体の知らせ `externalFilesChanged { paths }` を送る。画面のファイル (`screens/<ID>.json`) は `screenChanged { screenId }` に加えて、画面の設計 (デザイン | 表で見る) が読み直す `screenItemsChanged { screenId }` も送る (AI の tool が画面を書いたときと同じ通知。以前は `screenChanged` だけで、開いている画面の設計に外の変更が届かなかった。#1768)
   - ワークスペースの根の `harmony.json` も見張り、保存の形の印 (`storageFormat`) が、この版の知らないものに変わったら、`workspaceFormatUnsupported { message, code }` を 1 回送る (画面は失敗の通知で知らせる。次の保存は backend が断る。[schema-migration.md](schema-migration.md)「保存の形の印」。#1828)
4. 画面側 (各エディタの `useResourceEditor`):
   - 編集していなければ、自動で読み直す
   - 編集中なら、上書きせず、「別のクライアントでデータが変更されました」の帯を出す (編集中の内容はそのまま。「再読み込み」で外部の内容に、「無視」でそのまま続けられる)
5. 全体の知らせ: 「設計ファイルが外部で更新されました: tables/orders.json ほか 2 件」を、画面の下に短く出す

## backend 自身の書き込みは通知しない

画面の保存・AI の tool・改名など、この backend が書いたファイルは通知しない。見分けるため、`fs` の書き込み系 (`writeFile` / `rename` / `unlink` / `rm` / `rmdir` / `copyFile` / `truncate` / `cp` の promises 版・同期版) を起動時に 1 か所で包み、書き終えた**ファイルの状態 (大きさ + 更新時刻)** を覚える (5 分)。変化の通知が届いたとき、ファイルの状態が覚えている状態と同じなら「自分の書き込み」として除く。時刻で判断しないので、保存の直後に backend が重い処理で塞がって通知が遅れても、誤検知しない。書いた直後に外で書き換えられても、状態が違うので検知する。自分が消したフォルダの下のファイルの削除通知も、自分のものとして除く。

要求の処理中かどうかではなく**そのファイル**で決めるので、画面が別の操作 (ハートビートなど) を続けていても、外部の変更は見逃さない。

## 限界 (正直に)

- 書く途中 (状態が決まる前の 1.5 秒) の変化は、自分の書き込みとみなす
- 監視を始められなかったワークスペースは、1 分のあいだ試し直さない (要求のたびに警告を出さない)。どの画面も開いていないワークスペースの監視は止める
- 監視が使えない環境 (inotify の上限・一部のネットワークドライブ) では、検知しない (警告ログ)。保存時の競合の判定 (`expectedUpdatedAt` など) は従来どおり働く
- 外での変更は、ファイルが書き換わった事実だけを知らせる。スキーマに合うか・参照が壊れていないかは、ダッシュボードの「設計の要確認」で確かめる

## 実装

`backend/src/externalChanges.ts` (監視・分類・自分の書き込みの記録) / `backend/src/wsBridge.ts` (監視の開始・通知) / `frontend/src/utils/externalChangeNotice.ts` (全体の知らせ) / `frontend/src/hooks/useResourceEditor.ts` (編集画面の読み直し・帯)
