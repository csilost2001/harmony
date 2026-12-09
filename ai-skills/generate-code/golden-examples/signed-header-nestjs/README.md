# 見本: 認証「前段の署名つきの印」(techStack.auth.method = signedHeader) — TypeScript NestJS

逆プロキシ (前段) が要求ごとに付ける署名つきの印 (EdDSA の JWT) で人とアプリを見分け、アクションの `requiredPermissions` に照らす部品の見本 (#1634)。写し方は [`templates/backend/typescript-nestjs/AUTH_SIGNED_HEADER.md`](../../templates/backend/typescript-nestjs/AUTH_SIGNED_HEADER.md)。前段の例は tsunagi の `Tsunagi-Identity`。

| ファイル | 中身 |
|---|---|
| `src/auth/signed-header.ts` | 印の確かめ (署名・aud・期限・method と path・jti・人とアプリと act)・JWKS の読み方 (ファイルか URL・kid が無ければ読み直す・10 秒に 1 度まで)・Origin と Host の守り。フレームワークに依存しない |
| `src/auth/permissions.ts` | 権限の照らし方 (人は役を規約の role に展開・アプリは scopes・act は両方) |
| `src/auth/signed-header.guard.ts` | NestJS の Guard と `@RequiredPermissions` |
| `src/auth/dev-identity.ts` | 開発と試験だけの偽の前段 (Ed25519 の鍵・JWKS・印を出す。`NODE_ENV=production` のときは読み込みで止まる。本番の生成物の import に入れない) |

## 試験

| 試験 | 確かめること | 流し方 |
|---|---|---|
| `test/signed-header.test.ts` (13 件) | 正しい印・人とアプリと act (act があるのに sub もアプリなら拒否)・署名と鍵と形の誤り (書き換えた中身・base64url でない文字も)・必須の項目 (exp・jti・sub) が無い印・act が null・aud・期限とずれ・発行の時刻・寿命の上限・method・path (query を除く)・jti の 2 度目・JWKS を URL から読み、知らない kid では読み直すが 10 秒に 1 度まで・応えない置き場所は時間切れで 401・読めない・壊れた置き場所は 401 で、壊れた鍵は 1 本だけ飛ばす・Ed25519 でない鍵・権限の照らし方 (継承・輪・act は積)・Origin と Host | リポジトリの根で `npx tsx --test ai-skills/generate-code/golden-examples/signed-header-nestjs/test/signed-header.test.ts` |
| `test/signed-header.guard.nest.test.ts` (1 件) | NestJS (HTTP) で起動し、印の無い要求は 401・権限の足りない要求は 403・正しい要求は通る (query つきの道も)・アプリの scopes・401 の本文に理由を出さない | NestJS の依存 (`@nestjs/common@11` `@nestjs/core@11` `@nestjs/platform-express@11` `reflect-metadata` `rxjs`) がある所で、`tsc` で JavaScript にしてから `node --test` |

2026-12-10 に、どちらも通ることを確かめた (NestJS の試験は作業用のフォルダに依存を入れ、tsc の型検査も通した)。確かめの部品をわざと 19 通り壊すと、どれも試験が見つけた:

- 不合格になった 18 通り: alg を見ない・署名を見ない・aud を見ない・ずれを許さない・method を見ない・path の query を外さない・jti を覚えない・act.sub を見ない・読み直しを抑えない・継承をたどらない・act のとき scopes を見ない・壊れた鍵で全体が失敗・読めないのを 401 にしない・寿命を見ない・act と app の sub を許す・base64url を緩く読む・jti が無くても通す・sub が無くても通す
- 「JWKS の読み込みに時間切れが無い」は、応えない接続が残って試験のプロセスが終わらない形で見つかる (CI の時間切れで止まる)
