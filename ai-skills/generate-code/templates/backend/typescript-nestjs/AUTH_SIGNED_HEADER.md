# 認証: 前段の署名つきの印 (`techStack.auth.method = signedHeader`) — TypeScript NestJS

逆プロキシ (前段) が要求ごとに付ける署名つきの印 (EdDSA の JWT) で、人とアプリを見分け、アクションの `requiredPermissions` に照らす (#1634)。アプリ自身はログインの画面もセッションも持たない。

- 見本: [`golden-examples/signed-header-nestjs/`](../../../golden-examples/signed-header-nestjs/) (確かめの部品・権限の照らし方・Guard・開発用の偽の前段と、試験)
- 前段の例: tsunagi の `Tsunagi-Identity` (EdDSA の JWT・60 秒。人は `app_role`、アプリは `scopes`)

## 1. 設計から読むもの

| 設計 | 生成物 |
|---|---|
| `techStack.auth.method = signedHeader` | `src/auth/signed-header.ts` (確かめ)・`permissions.ts` (照らし方)・`signed-header.guard.ts` (Guard) を写す (見本をそのまま。設計の値を持たない) |
| `techStack.auth.headerName` | Guard の設定 `headerName` (無ければ生成を止めて、設計に書くよう知らせる) |
| `techStack.auth.jwks` | `new JwksSource(<jwks>)`。`https://` / `http://` で始まれば URL、それ以外はファイルの道。環境の値 `AUTH_JWKS` で上書きできるようにする |
| (このアプリの名前) | `audience`。印の `aud` と比べる。設計に欄が無いので、環境の値 `AUTH_AUDIENCE` から受け取り、無ければ起動を止める |
| 規約の `role` (`permissions`・`inherits`) | `expandRoles(roles)` に、規約の `role` を写した定数を渡す |
| アクションの `requiredPermissions` (`@conv.permission.<key>` か key) | Controller のメソッドに `@RequiredPermissions('<key>', …)`。`@conv.permission.` の前置きは取る。無いアクションは付けない (印が確かめられれば誰でも通す) |
| `httpRoute.auth = required` | Controller (かメソッド) に `@UseGuards(SignedHeaderGuard)` |
| `httpRoute.auth = none` | Guard を付けない |

## 2. 確かめること (`signed-header.ts`)

- 署名: 頭の `alg` は `EdDSA` (Ed25519) だけ。`kid` で JWKS の鍵を選ぶ。見つからなければ JWKS を読み直す (10 秒に 1 度まで。鍵の入れ替えに付いていくため)。Ed25519 でない鍵は使わない
- `aud`: このアプリの名前 (文字か、文字の配列に含まれる)
- 期限: `exp` が過ぎていない・`iat` が未来すぎない (時計のずれは 30 秒まで)・寿命 (`exp - iat`) が長すぎない (既定 5 分まで。`maxLifetimeSec`)
- 要求との結び付き: 印の `method`・`path` が、この要求の method・path (query を除く) と同じ
- 使い回し: `jti` を `exp` + 30 秒まで覚え、2 度目は拒否 (覚えるのは同じプロセスの中。複数台で動かすなら共有の置き場が要る — 生成の報告で知らせる)
- 人とアプリ: `sub` が `app:` で始まればアプリ。`act` があれば人の代わりにアプリが呼ぶ要求で、`act.sub` は `app:` で始まらなければ拒否。`act` があるのに `sub` も `app:` なら拒否
- 形: 3 つの部分は base64url の文字だけ。`iss` は見ない (前段を 1 つに決め、`aud` と鍵で守る)
- 公開鍵の読み込み: 時間切れ 5 秒。読めない・JSON でない・応えないときは 401 (`IdentityError`)。前の鍵があれば、それで続ける。壊れた鍵は 1 本だけ飛ばす
- ブラウザからの横取りの守り (任意): Guard の設定 `allowedOrigins` (Origin があれば、これだけ) と `allowedHosts` (Host はこれだけ)。前段で公開する名前を環境の値 (`AUTH_ALLOWED_ORIGINS`・`AUTH_ALLOWED_HOSTS`。カンマ区切り) から受け取り、無ければ見ない

拒否は 401 `{ code: 'UNAUTHORIZED', message: '認証できませんでした' }` (理由は本文に出さず、ログに理由だけを出す。印の中身はログに出さない)。権限が足りなければ 403 `{ code: 'FORBIDDEN' }`。

## 3. 権限の照らし方 (`permissions.ts`)

| 相手 | 照らし方 |
|---|---|
| 人 (`sub` が `app:` 以外) | 役 (`app_role`) を、規約の `role.<役>.permissions` (`inherits` をたどる) に展開して、`requiredPermissions` をすべて持つか。役の無い人は、権限なし |
| アプリ (`sub` が `app:…`) | `scopes` に、権限のキーそのものがすべて入っているか (範囲の名前を権限のキーにそろえて設計する) |
| 人の代わりのアプリ (`act`) | 人の役と、アプリの `scopes` の両方を満たすか (積) |

## 4. Module の組み立て

```typescript
// カンマ区切りの環境の値 → 前後の空白を取り、空の要素を除く。空なら見ない (undefined)
const list = (v?: string) => { const a = (v ?? '').split(',').map((s) => s.trim()).filter(Boolean); return a.length ? a : undefined; };

@Module({
  providers: [
    {
      provide: SignedHeaderVerifier,
      useFactory: () => {
        const audience = process.env.AUTH_AUDIENCE;
        if (!audience) throw new Error('環境の値 AUTH_AUDIENCE (このアプリの名前) がありません');
        return new SignedHeaderVerifier({ jwks: new JwksSource(process.env.AUTH_JWKS ?? '{{techStack.auth.jwks}}'), audience });
      },
    },
    {
      provide: SIGNED_HEADER_OPTIONS,
      useValue: {
        headerName: '{{techStack.auth.headerName}}',
        rolePermissions: expandRoles(ROLES), // 規約の role を写した定数
        allowedOrigins: list(process.env.AUTH_ALLOWED_ORIGINS),
        allowedHosts: list(process.env.AUTH_ALLOWED_HOSTS),
      },
    },
    SignedHeaderGuard,
  ],
  exports: [SignedHeaderVerifier, SIGNED_HEADER_OPTIONS, SignedHeaderGuard],
})
export class AuthModule {}
```

業務の Module は `AuthModule` を import する。見分けた相手は `req.principal` (`Principal`) に入る。処理フローの `ambientVariables` で人の id が要るときは `req.principal.sub` を渡す。式の `@identity.*` (組み込み。`ambientVariables` に宣言しない) を読むアクションには `callerFrom(req.principal)` を渡す (SERVICE.md「呼び出し元の文脈」)。

## 5. 開発と試験 (`dev-identity.ts`)

- `DevIdentity` は、Ed25519 の鍵を作り、JWKS (ファイルに書ける) と印 (`aud`・`sub`・`app_role`・`scopes`・`act`・`method`・`path`) を出す偽の前段。`NODE_ENV=production` のときは読み込みで止まる (NODE_ENV を設定しない本番では止まらないので、本番の生成物の import に入れない)
- 手元で画面を作るとき: 起動の前に JWKS をファイルに書き、`AUTH_JWKS` にその道を入れる。画面から API を呼ぶ所 (開発用の proxy) で、要求ごとに `issue()` した印をヘッダーに付ける
- 試験: `generate-tests` の E2E は、`DevIdentity` で印を作ってヘッダーに付ける (見本の `test/signed-header.guard.nest.test.ts`)

## 6. 試験 (見本)

- `test/signed-header.test.ts` (依存なし。`npx tsx --test`): 署名・鍵・形・aud・期限とずれ・method と path・jti・人とアプリと act・JWKS の URL と読み直しの間隔・権限の照らし方・Origin と Host
- `test/signed-header.guard.nest.test.ts` (NestJS。tsc で JavaScript にしてから `node --test`): 印の無い要求は 401・権限の足りない要求は 403・正しい要求は通る・理由は本文に出さない

Java Spring Boot は、この版では写し方の方針だけ (`OncePerRequestFilter` で同じ確かめをし、`SecurityContext` に役と範囲を入れる)。見本と試験は無い。
