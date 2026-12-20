---
description: "ExternalSystemStep の OpenAPI operation 参照 (openApiSpec / operationRef) と、応答の伏せ字 (工程の responseRedaction・流しの relay.redaction)"
status: current
category: process-flow
---

# ProcessFlow ExternalSystemStep OpenAPI 参照 (#413)

**改訂日: 2026-04-28 (v3 反映)**

## 目的

`ExternalSystemStep` は外部 API 呼び出しを表す。AI 実装者が `systemRef` や `httpCall.path` から API 仕様を推測しなくて済むよう、`context.catalogs.externalSystems` から OpenAPI 仕様書へリンクし、各 step から OpenAPI operation を直接参照する。

## context.catalogs.externalSystems.openApiSpec

`context.catalogs.externalSystems.<systemRef>.openApiSpec` は、その外部システムの OpenAPI 仕様書を指す任意フィールド。

- 型: `string`
- 値: URL またはリポジトリ内の相対 path
- 例: `https://raw.githubusercontent.com/stripe/openapi/master/openapi/spec3.json`

AI 実装時は `systemRef` でカタログ entry を引き、`baseUrl` / `auth` / `headers` と合わせて `openApiSpec` を読む。Stripe や SendGrid のように公開 OpenAPI があるサービスでは、operation、request body、response schema を仕様書から確定できる。

**systemRef キーは Identifier (camelCase)** で統一する。`externalSystemCatalog` の key と `ExternalSystemStep.systemRef` の値が一致することで、カタログ参照が成立する。旧来の `systemName` (表示名) と `systemRef` の二重持ちは廃止し、`systemRef` のみを参照キーとして使用する。

## operationRef と operationId

`ExternalSystemStep` には OpenAPI operation を特定するための任意フィールドを置ける。

- `operationRef`: OpenAPI `$ref` 風の参照。例: `/v1/payment_intents POST`、または full URI fragment
- `operationId`: OpenAPI `operationId`
- `requestBodyRef`: request body schema への JSON Pointer / `$ref`
- `responseId`: response schema への JSON Pointer / `$ref` (v3 では `responseRef` から改称)

選択ロジック:

1. `operationRef` があれば最優先で使う。
2. `operationRef` がなく `operationId` があれば、OpenAPI 仕様内の `operationId` で検索する。
3. どちらもなければ従来どおり `httpCall.method` / `httpCall.path` から呼び出し先を解釈する。

`operationRef` と `operationId` は併記できる。併記時は `operationRef` を正とし、`operationId` は人間向け・検索補助の別名として扱う。両者が OpenAPI 仕様上で別 operation を指す場合、実装者またはバリデータは警告を出す。

## httpCall との優先順位

`httpCall` は後方互換のため引き続き有効。`operationRef` と `httpCall` は同じ呼び出し先を表し得るため、両方ある場合は `operationRef` を優先する。

推奨:

- 新規データは `operationRef` または `operationId` を追加する。
- 既存の `httpCall` は当面残し、実装環境が OpenAPI 参照を解決できない場合の fallback とする。
- `operationRef` と `httpCall.method/path` が矛盾する場合は警告する。

## 例

Stripe Payment Intent 作成 (v3 形式):

```json
{
  "kind": "externalSystem",
  "id": "step-stripe-create",
  "description": "Stripe Payment Intent を作成する",
  "systemRef": "stripe",
  "operationRef": "/v1/payment_intents POST",
  "operationId": "PostPaymentIntents",
  "requestBodyRef": "#/components/schemas/PaymentIntentCreateParams",
  "responseId": "#/components/schemas/payment_intent",
  "httpCall": {
    "method": "POST",
    "path": "/v1/payment_intents"
  }
}
```

SendGrid mail send (v3 形式):

```json
{
  "kind": "externalSystem",
  "id": "step-sendgrid-send",
  "description": "SendGrid でメールを送信する",
  "systemRef": "sendgrid",
  "operationRef": "/v3/mail/send POST",
  "operationId": "mail.send",
  "httpCall": {
    "method": "POST",
    "path": "/v3/mail/send"
  }
}
```

カタログ側 (`context.catalogs.externalSystems`) の対応定義:

```json
{
  "context": {
    "catalogs": {
      "externalSystems": {
        "stripe": {
          "name": "Stripe Japan",
          "baseUrl": "https://api.stripe.com",
          "auth": {
            "kind": "apiKey",
            "tokenRef": "@secret.stripeApiKey",
            "headerName": "Authorization"
          },
          "openApiSpec": "https://raw.githubusercontent.com/stripe/openapi/master/openapi/spec3.json"
        },
        "sendgrid": {
          "name": "SendGrid",
          "baseUrl": "https://api.sendgrid.com",
          "auth": {
            "kind": "apiKey",
            "tokenRef": "@secret.sendgridApiKey",
            "headerName": "Authorization"
          }
        }
      }
    }
  }
}
```

## 応答の伏せ字 (`responseRedaction`・`relay.redaction`。#1653)

外部システムの応答に、秘密らしい行 (鍵・トークン・パスワードなど) が混ざることがある (例: 端末の画面を読む API)。その応答を人に返す・残す前に伏せる後処理を、手書きの関数ではなく**宣言**で書く。同じ形 (`$defs/ResponseRedaction`) を 2 か所に置ける。

| 置く所 | 当てるもの | 当てる時 |
|---|---|---|
| 外部システムの工程の `responseRedaction` | 工程が受け取った応答の本体 (JSON を読んだ値か文字) | 受け取った直後。成功の判定 (`successCriteria`)・結果の変数 (`outputBinding`)・キャッシュ (`cache`)・失敗のときの本体のどれも、伏せたあとの値を見る |
| 応答の流しの `stream.relay.redaction` ([screen-layout.md](screen-layout.md) §6.2) | 上流から届いた出来事の `data:` の行 1 本ずつ。行が JSON なら読んだ値 (`fields` はその値からの道) に当てて JSON に戻し、JSON でなければ行の文字に当てる | 行ごとの関数 (`lineFilter`) より**先**。出来事の種類 (`event:`) によらず、すべての行に当てる |

外部システムの工程の例 (harbor の `session-peek` の画面の読み取り):

```json
{
  "kind": "externalSystem",
  "id": "step-04",
  "description": "画面を読む (sessions.read)",
  "systemRef": "runner",
  "httpCall": { "method": "POST", "path": "/rpc/sessions.read" },
  "outputBinding": { "name": "screen" },
  "responseRedaction": { "preset": "secretLike", "patterns": ["ata_", "atd_"], "fields": ["screen"], "terminal": true }
}
```

応答の流しの例 (harbor の `session-screen-stream` のコンソールの流し):

```json
"stream": {
  "relay": {
    "systemRef": "runner", "path": "/rpc/sessions.read",
    "redaction": { "preset": "secretLike", "patterns": ["ata_", "atd_"], "fields": ["screen"], "terminal": true }
  },
  "lineFilter": { "module": "server/src/stream/screen-filter.ts", "export": "maskScreenLine" },
  "events": ["screen", "run", "bye"]
}
```

| 欄 | 意味 | 省くと |
|---|---|---|
| `preset` | 決まった型の組。`secretLike` は **harbor の `fn.maskSecretLines` が伏せる行を 1 行も伏せ漏らさない** (harbor ⊆ preset。PR #1676 の再レビュー M1・harbor の決め) ように、harbor の型をそのまま含み、その上に足す: (1) harbor の語 `token` `secret` `password` `key=` (大文字と小文字を区別せず、語の中の一部にも合う。`PGPASSWORD=` `AUTHTOKEN=` `GITHUB_TOKENS=` `PassWord:` も伏せる) (2) 足した語 `passwd` `passphrase` `credential` `api key` `access key` `private key` `client secret` (`_` `-` 区切りも)・`bearer `・`pass:` `pass=`・`authorization:` `authorization=` `Authorization Basic/Bearer`・`Cookie:` `Set-Cookie:` (`pass` `authorization` `Cookie` `Set-Cookie` のあとの区切りは `:` `=` と全角の `：` `＝`。名前を引用符で囲んでも (`"Cookie": "…"`・`"pass"：…`) 同じに伏せる)・日本語の名前 (パスワード・パスコード・パスフレーズ・暗証番号・暗証コード・合言葉・秘密鍵。「トークン」「鍵」は普通の文によく出るので入れない) + 区切り (: ： = ＝) + 数字か記号を含む 4 文字以上の値。また、秘密らしい名前 (英語・日本語) のすぐあと (は・空白・区切りがあってもよい) の「…」の中の値 (4 文字以上で、数字か記号を含むか空白のない ASCII。「パスワード」を忘れた方は…のように、名前そのものの文は除く) (HM-336。`compass`・`bypass` のような語や、日本語の普通の文は伏せない。`secretAssign` も同じ)。見る前に、行の形をそろえた写し (Markdown の強調 `**` `__` ` を外す・名前を囲む 「」『』"" を外す・全角の空白を半角にする・括弧 「『（ の内側の空白を詰める) でも見る。形ごとに型を足さず、そろえる 1 か所の段で受ける。当たったら、scope 省略は行を丸ごと、scope: match は元の行の対応する値の範囲だけを置き換える (強調・括弧・空白は残る)。名前のすぐあと (と「は」のあと) の 「『（ は区切りとみなし、閉じる括弧までが値 (中は、日本語の文字が混じらない英数字・記号の 4 文字以上。名前そのものの文は伏せない) (HM-338。`**パスワード**の決まり` のような値の無い見出しや、`Cookie（クッキー）とは` のような説明は伏せない) (3) 鍵の形 (`sk-` (12 文字以上) `sk_live_` `rk_test_` `AIza` `ghp_` `github_pat_` `xoxb-` `xapp-` `npm_` `AKIA` `ASIA` JWT・`Basic` の base64 らしい値などの頭・PEM の秘密鍵・URL の中のパスワード・長い乱数らしい並び = 切れ目の無い英数字 40 文字以上 (小文字の 16 進 40 桁・64 桁 = git の commit の番号・sha256 は除く) か、`_` `-` を含む 40 文字以上で大文字・小文字・数字がそろうもの (UUID・長い名前は通す))。**合う行は、`scope` が `line` (既定) か省いたときは丸ごと伏せる。`scope: match` なら、値と鍵の形に当たった所だけを置き換える** (下の「`scope: match` の preset」)。JSON の**欄の名前**の最後の語が秘密を表すなら、その値 (文字・数。入れ子の中も) を伏せる。文字の値の中の PEM の秘密鍵は BEGIN から END までまとめて伏せる (下の「欄の名前で伏せる」)。型の正本は `shared/src/responseRedaction.ts` の `SECRET_LIKE_PATTERNS`。`secretAssign` は、行ごとのまま伏せる行の条件だけを絞った組 (下の「`secretAssign`: 値の代入がある行だけを伏せる」)。どちらか 1 つ | 使わない |
| `patterns` | 自分の型 (正規表現。JavaScript の書き方で、フラグは書かない。前後の空白も型のうち)。1 つ以上 | 使わない (`preset` か `patterns` のどちらかは要る) |
| `ignoreCase` | `patterns` で大文字と小文字を区別しない | `true` |
| `scope` | **自分の型 (`patterns`) の**伏せ方。`line` = 合った行を丸ごと伏せる / `match` = 合った所だけを置き換える (例: `replacement: "***"` のとき `id ata_123 end` → `id *** end`。既定の置き換えなら `id [伏せた] end`)。`preset` にも効く: `line` (既定・省いたとき) は合った行を丸ごと伏せ、`match` は**値と鍵の形に当たった所だけ**を置き換える (名前は残る。例: `password=hunter2` → `password=[伏せた]`。下の「`scope: match` の preset」) | `line` |
| `replacement` | 置き換える文字 | `[伏せた]` |
| `fields` | 見る欄 (本体からの道。`screen`・`data.text`。途中の配列は要素ごとにたどる。無い欄は何もしない) | 本体の中の文字列をすべて (入れ子・配列の中も) |
| `terminal` | 端末の画面の文字として扱う: 色の指定 (SGR) だけを残してほかの制御の並び (リンクの URL・題など) を落とし、色の指定を除いた文字で見分け (色の切れ目で語が分かれても当たる)、伏せた行にも色の指定を残す (次の行へ続く色を変えない) | `false` |

### `secretAssign`: 値の代入がある行だけを伏せる (#1710 の 2 つ目の頼み)

`secretLike` は、`token`・`secret`・`password` などの語がある行を、値の有る無しによらず丸ごと伏せる。端末の画面を見せる用途では、説明の文・条件文 (`if (!token || expired) return`)・パイプ (`… | grep token`)・使用量 (`max_tokens: 12,345`) まで読めなくなる。`preset: "secretAssign"` は、**伏せ方は同じ (行ごとに丸ごと)** で、伏せる行の条件だけを絞る。設計者は、画面の「決まった型の組 (絞る)」で選ぶ。

伏せる行 (意味の正本は `shared/src/responseRedaction.ts` の `isSecretAssignLine`・`SECRET_ASSIGN_SHAPE_PATTERNS`):

- **値の代入がある行**: 秘密らしい語 (`token` `secret` `password` `passwd` `passphrase` `passcode` `credential` `authorization` `cookie` `api key` `access key` `private key` (`_` `-` 区切りも)・`ssh` `master` `hmac` `shared` `account` `signing` `encryption` `webhook` `client` `auth` `session` の `key`・ちょうど `key`・`pass`) を含む名前のすぐうしろに、区切りと空でない値がある行
  - 名前の前はドット・ドル・ハイフン・引用符・円記号があってもよく (`this.apiToken`・`$password`・`--token=`)、語のうしろに `_BASE` や複数形の `s` などが続いてもよい (`TOKEN_BASE=`・`GITHUB_TOKENS=`)
  - 名前と区切りの間には、空白・引用符・円記号・閉じ角かっこ・型の注記 (`secret: string = "…"`) を挟めてよい
  - 区切りは `=` `:` `：` `?=` `+=` `||=` `??=` `:=` `=>`。`==` `===` `!=` は比べる式なので区切りではない
  - **コマンドの引数**: 二つのハイフンで始まる引数名が秘密らしい語を含み、`=` か空白のうしろに空でない値がある行 (`--password hunter2`・`--api-token abc123`・`--token=abc`)。値は引用符で始まってよい (`--password "hunter2"`・`--password 'p@ss word'`)。次の引数 (`--` で始まる語) は値ではない。数の名前 (`--token-count 5`・`--max-tokens 12,345`) の数は、末尾に `)`・`;` などが付いていても伏せない。`sort-key` のようにちょうど `key` でない名前は、`key` だけでは秘密らしい語にしない
  - 値は、空白・引用符・`, ; ) ] }` を除いた最初の文字が 1 つ以上あること (`password:` や `password: ""` は空なので伏せない)
- **トークンの数は伏せない**: 名前が `tokens` で終わる・`token_count` `token_limit` `max_token` など数を表す名前で、値が数だけ (桁区切りの `,` を含む。`12,345`) の行 (`max_tokens: 12,345`・`{"input_tokens":12345}`)。値が数でなければ伏せる (`max_tokens: abc.def`)。`api_token: 12345678` のような数の秘密は、名前が数を表さないので伏せる
- **鍵の形の行**: `secretLike` の鍵の形と同じ (よく知られた鍵の頭・URL の中のパスワード・40 文字以上の乱数らしい並び) と、値の付いた `Bearer` (`bearer` + 空白 + 8 文字以上)
- **PEM・PGP の秘密鍵**は、`secretLike` と同じく BEGIN から END まで 1 行ずつ伏せる。JSON の欄の名前で伏せる値 (`access_token`・`password` など。`tokens` の欄は数を残す) も同じ
- `terminal: true` は `secretLike` と同じ: 色の指定を除いた文字で見分け、伏せた行には色の指定を残す
- 伏せない: 語があるだけの行 (`if (!token || expired) return`・`… | grep token`・`token の数を数える`・`Secretary of State`・`Tokenizer loaded`)

**限り**: 伏せ漏れより誤検知を減らす選び方なので、**harbor の伏せる行を 1 行も伏せ漏らさない (harbor ⊆ preset) は守らない**。harbor と同じ強さが要るなら `secretLike` を使う。代入の形でない書き方 (`password は hunter2 です`・語と値が別の行に分かれた `password:` の次の行) は伏せない。**二つのハイフンで始まるコマンドの引数以外の、区切りが空白だけの書き方は伏せない** (区切りの一覧に空白が無いため): `passwd<TAB>hunter2`・`TOKEN abcdef123` と、全角の空白をはさんだ `token　：　abc` (全角の空白は区切りの前後の空白として扱わない)。こうした画面を見せるときは `secretLike` を選ぶ (語がある行を丸ごと伏せるので、これらも伏せる)。名前に語を含む説明の欄 (`token_endpoint: https://…`) の行は、値があるので伏せる (誤検知の側)。`scope: match` と一緒に書けないのは `secretLike` と同じ。

`secretLike` の結果と、`preset` を省いたときの結果は変わらない。試験: `shared/src/responseRedaction.test.ts`・生成の土台の試験 `redact.test.ts` (同じ入力で正本と同じ結果)。


### 当て方 (意味の正本は `shared/src/responseRedaction.ts` の `applyResponseRedaction`・`redactStreamLine`)

- **`preset` に合う行は、`scope` が `line` か省いたときは丸ごと伏せる**。`scope: match` を選ぶと、次のとおり (HM-321・#1710 の残り。決めた理由: `scope: match` で**語だけ**を置き換えると、`password=hunter2` の値や `Authorization: Bearer <鍵>` の鍵が残る (PR #1676 のレビュー M1) ので、語でなく**値の範囲**を置き換える。選ばなかった案: 語を置き換える (値が残る)・preset は match を点検で禁じたまま (行の形を残したい利用者が選べない)):
  - **値の代入** (名前 + 区切り + 値): 名前と区切りを残し、**値だけ**を置き換える (`password=hunter2` → `password=[伏せた]`・`{"password":"abc","token":"def"}` の 2 つの値とも)。値は、引用符で始まれば、円記号で逃がしていない閉じる引用符まで (`\"` を含む値も)。引用符で囲まなければ、**行の終わりまで** (空白を含む値 `password: horse battery` の残りを残さない)。ただし同じ行の次の「秘密らしい名前 + 区切り + 値」の手前で切り、その値は別に置き換える。`Cookie`・`Authorization` も行の終わりまで。**1 行に値が 2 つ以上あれば、すべて置き換える**
  - **コマンドの引数** (`--password 値`・`--api-token=値`): 値 (次の空白まで) を置き換える (引数名は残る)
  - **鍵の形** (よく知られた鍵の頭を持つ並び・URL の中のパスワード・長い乱数らしい並び・値の付いた `Bearer`): **並び全体**を置き換える (URL の中のパスワードは `://` から `@` まで)
  - **語があるだけの行** (`secretAssign`): 変えない (`token の数: 345`・`the token is required`・`max_tokens: 345`)。`secretLike` は、語が名前として使われていない行 (値を見分けられない。`Tokenizer loaded`・`monkey=banana`・`max_tokens: 1024` など) は**行ごと伏せる** (行ごとで伏せる行は、`match` でも漏らさない)。値の代入と見分けた行なのに範囲が取れないときも行ごと伏せる
  - **PEM・PGP の秘密鍵**と**欄の名前で伏せる値**は、`line` と同じ (BEGIN から END まで・行の数を変えない)。`terminal: true` は、色の指定を除いた文字で当て、置き換えた範囲の中の色の指定は残す。`replacement` は値の置き換えにも使う
  - 結果は `shared/src/responseRedaction.ts` の `secretAssignSpans` (値の範囲) と `applyResponseRedaction` が正本。例は `shared/src/__fixtures__/redactionProbe.ts` の `PROBE_MATCH`。生成する見本 (`retail-external-nestjs` の `redact.ts`) も同じ結果で、試験が確かめる
  - `scope` が `line` か省いたときの結果は変わらない
- **欄の名前で伏せる** (`preset` のとき。レビュー M2・再レビュー S1・3 回目のレビューの細かい 1・2): JSON の欄の名前を語 (`_` `-` 空白・camelCase の区切り) に分け、**最後の語**が秘密を表すときだけ、その値を丸ごと伏せる。最後の語: `password(s)` (`password2` のように数字が付くものと `password_confirmation` も) `passwd` `passphrase` `passcode` `otp` `secret(s)` `token` (複数形の `tokens` は、`input_tokens` `max_tokens` のような件数の欄があるので、**文字の値だけ**を伏せ、数は残す。4 回目のレビューの M1・5 回目のレビューの Nit 3) `credential(s)` `authorization` `cookie(s)` `apikey`、または `key` でその前の語が許す語の一覧 `api` `secret` `private` `access` `ssh` `master` `hmac` `shared` `account` `signing` `encryption` `webhook` `client` `auth` `session` にあるもの (欄の名前がちょうど `key` のときも伏せる。harbor の `KEY=` の行と同じ)。例: `password` `access_token` `refresh_token` `clientSecret` `apiKey` `API_KEY` `x-api-key` `ssh_key` `hmacKey` `storage_account_key` `Set-Cookie` `Authorization`。`primary_key` `foreign_key` `sort_key` `partition_key` `cache_key` `idempotency_key` `object_key` (秘密でない key。DB や保存の場所の語を除く一覧の形にはせず、許す語の一覧にした)・`token_type` `tokenCount` `token_count` `passwordPolicy` `secretSanta` `accessKeyId` `expires_at` `pin` は、欄の名前では伏せない (次の工程の `successCriteria`・`outputBinding`・キャッシュがその値を読むため。ただし値に秘密らしい語があれば、下の行の型で伏せる)。伏せるのは**文字と数の値** (`password: 123456` も漏らさない。配列・物なら中の文字・数をすべて)。真偽・`null` はそのまま。件数の欄 (`token_count`・`input_tokens`・`max_tokens`・`tokens`) の数はそのまま (LLM の応答の使用量・料金の計算を壊さない)。最後の語が `tokens` の欄の文字 (`{"tokens": ["shortsecret1"]}`) は伏せる。`fields` で欄を指したときも、道の途中か先の欄の名前で同じに伏せる。`patterns` の型は欄の名前には当てない。`fields` に道の形でない欄しか無いときは、何も伏せない (本体全体を見に行かない。点検が error を出す。生成の見本も同じ: 再レビューの細かい 1)
- **PEM の秘密鍵はまとめて伏せる** (`preset` のとき。3 回目のレビューの細かい 3・4 回目のレビューの S1・S2・細かい 1): 文字の値の中の `-----BEGIN … PRIVATE KEY-----` の行から `-----END … PRIVATE KEY-----` の行までを (PGP の `PRIVATE KEY BLOCK` も同じ。公開鍵は伏せない。5 回目のレビューの Nit 2)、1 行ずつ丸ごと伏せる (欄の名前が秘密を表さなくても、本体の短い行を残さない)。**行の数は変えない** (5 行の鍵は置き換える文字 5 行になる。`\r\n` の `\r` も残す)。`terminal` のときは各行の色の指定を残す。END が無ければ、BEGIN の行から文字の終わりまで伏せる。BEGIN と END は、正規表現でなく行ごとの `indexOf` で 1 回だけ走査して探す (END の無い BEGIN が多い大きな文字でも 2 乗に遅くならない。3MB で 150ms 以下。上流から決められる入力でサーバが止まらないように)。流しの JSON の行の文字の中も同じ
- 本体が JSON なら、中の文字列を行 (`\n`) ごとに見る。数・真偽・`null` と欄の名前は変えない (上の欄の名前で伏せる値を除く)。本体が文字なら、`fields` に依らず文字全体を行ごとに見る。`\r\n` の `\r` は残す
- `line` は行の数を変えない (画面の行の位置がずれない)
- 伏せる前の値は、工程のあと・行ごとの関数の前より先に残らない (生成するアプリはログにも出さない)
- 当てない: `fireAndForget` の工程 (応答を待たない。点検が知らせる)
- 流しの行は、伏せる所が無ければ元の行のまま流す (JSON を書き直すと、大きな整数の桁・空白・エスケープが変わるため。レビュー S2)。1 か所でも伏せた行は、JSON として書き直して流す (大きな整数の桁・空白・エスケープが変わりうる。再レビューの細かい 2)
- 限り (伏せ漏れ): 行ごとの文字の型で見分けるので、1 つの秘密が 2 行にまたがると当たらないことがある。`scope: match` と `terminal` を合わせたときは、色の指定で分かれた自分の型 (`patterns`) は当たらないことがある (`line` なら当たる。preset の `match` は色の指定を除いた文字で当てるので当たる)。`scope: match` の値の範囲は、名前のうしろの区切りと値の形で決めるので、引用符で囲まない値は行の終わり (か次の秘密らしい名前の手前) までを置き換えるので、値のうしろに続く説明の文も消える (`(password=abc def)` → `(password=[伏せた]`。漏らさないほうに倒した)。文脈の無い AWS のシークレットキー (`/` `+` を含む 40 文字)・32 桁の 16 進の鍵 (`f3a9c2b1…`)・12 文字未満の `sk-` は、ふつうの値 (ハッシュ・名前など) と見分けられないので、語を伴わなければ伏せない (harbor も伏せない)。`Cookie` の値の続きが次の行に折り返されると、続きの行は伏せない。PEM の秘密鍵は、1 つの文字の値の中の行をまたいで伏せる。流しの行ごとの伏せ (`relay.redaction` で、上流の行が JSON でない生の行) では、行をまたぐ状態を持たないので、BEGIN の行は伏せるが、鍵の本体の行は (乱数らしい並びの型に合わない短さなら) 残る。単独の行の短い `Basic` の値で、数字も `+` `/` `=` も含まないもの (`Basic dXNlcjpwYXNz`。`Authorization` が前に無い) は伏せない (言葉の `Basic configuration` と見分けられないため。4 回目のレビューの細かい 2)。欄の名前で伏せるとき、最後の語で決めるので、`sessionId` のような秘密の値を持つが語を含まない欄・`pin` (端子の番号などと紛れるので語に入れない) は伏せない。要るなら `fields` と `patterns` で書く
- 限り (誤検知): 伏せ漏れより誤検知を選ぶ。harbor の伏せ方を含むので、harbor が伏せる誤検知も伏せる: 語の中の一部に合う行 (`monkey=banana`・`hotkey=F5`・`Tokenizer loaded`・`max_tokens: 1024`・`Secretary of State`)・`key=` の短い値 (`keyboard key=Enter`)・`sha 3F78…` のように `sha` を伴う行 (`sha` は harbor の型 `secret|...` には合わないが、大文字の 16 進 40 桁が harbor の `findSecrets` の長い乱数に合う)。**これらは harbor の伏せ方を外さない限り避けられない** (再レビューで、伏せ漏れを出さないことを誤検知を減らすことより優先すると決めた)。ほかに `my secret plan`・`token_type: bearer`・`credentials.json` の行も伏せる。`cookie` の後に `:` が続く言葉 (`Fortune cookie: yum`) も伏せる。説明の文の中に PEM の BEGIN の印があると、END が無いので、その行から文字の終わりまで伏せる (`Paste a key like -----BEGIN … PRIVATE KEY----- here` のような行と、その後の行も伏せる。END が無ければ終わりまで伏せる方針のため。5 回目のレビューの Nit 1)。**欄の名前で伏せない欄も、値に `token` `secret` `password` `key=` などがあれば行の型で伏せる** (例: `{ "token_endpoint": "https://oauth2.googleapis.com/token" }` は値の URL に `token` があるので伏せる。3 回目のレビューの S1)。読みたい欄があるときは、`fields` でほかの欄だけを指す (例: `fields: ["access_token", "id_token"]`)。伏せないようにしたのは harbor も伏せない形だけ: `Authorization required` (`:` `=` が続かない)・`cookie policy updated` (`:` が続かない)・言葉の `Basic` (`Basic configuration settings`。`Basic` の値は、数字か `+` `/` `=` を含む base64 らしいものか、`Authorization` の後に続くときだけ伏せる。3 回目のレビューの S2)。選ばなかった案: 語の切れ目を求める (55e9f11c。`PGPASSWORD=` などを伏せ漏らした)・欄の名前の部分一致で伏せる (`token_type` などの値まで伏せて次の工程が読めない)・最後の語が `key` ならいつも伏せる (`primary_key` `sort_key` などを伏せる)。例は `shared/src/__fixtures__/redactionProbe.ts` と `shared/src/responseRedaction.test.ts`
- 自分の型の速さ: 型は JavaScript の正規表現そのままなので、入れ子の繰り返し (`(a+)+`・`(\w*)*` など) は長い行で極端に遅くなる (ReDoS)。そうした型を書かない (点検は型の速さを確かめない)。決まった型の組は、20 万文字の行でも 10 ミリ秒前後 (7 通りの行で確かめた)
- 生成の土台 (`redact.ts`) は、自分の型が正規表現として読めなければ起動のときに投げる (正本は点検が知らせ、その型を使わない)。空の型・道の形でない欄は、どちらも使わない

### harbor の伏せ方と照らした結果

harbor の `fn.maskSecretLines` (harbor/main の `server/src/common/fn.ts`。秘密らしい語 `token|secret|password|key=|ata_|atd_` と `secret-check.ts` の `findSecrets`、端末の制御の並びの扱い) と、`{ preset: "secretLike", patterns: ["ata_", "atd_"], terminal: true }` を、harbor の画面に出うる行 (色の指定・リンクの制御の並び・git の commit の番号・UUID・各種の鍵を含む 50 行) で照らした (`shared/src/responseRedaction.test.ts`。harbor の規則は `shared/src/__fixtures__/harborMaskSecretLines.ts` に写した)。

- **harbor が伏せる行は、すべて同じに伏せる** (伏せた行に残す色の指定も同じ)。試験は、50 行に再レビューの 7 例 (`PGPASSWORD=hunter2`・`DBPASSWORD=hunter2`・`AUTHTOKEN=abc123`・`export SLACKTOKEN=xoxp`・`GITHUB_TOKENS=abc`・`PassWord: hunter2`・`KEY=hunter2`) を足した 57 行で、harbor の伏せる行が preset で伏せ漏れないこと (`LESS_THAN_HARBOR` が空) を確かめる
- secretLike の方が多く伏せる行: harbor の語に無い `credential`・`authorization:`・`passphrase`・`private_key`・`Cookie:` などを含む行 (安全の側の違い)
- harbor 固有の語 (`ata_`・`atd_` = tsunagi の鍵の頭) は preset に入れず、`patterns` に書く

harbor の `maskScreenLine` (流しの行ごとの関数) のうち、宣言で書けるのは**伏せ方** (`screen` の欄の秘密らしい行を伏せる) だけ。次の 4 つは伏せ字ではなく出来事の形を変える処理なので、宣言には入れず、`lineFilter` の手書きの関数に残す (試験が `LESS_THAN_HARBOR` が空であることを守る。空である限り、harbor は関数の中の `fn.maskSecretLines` の呼び出しを `relay.redaction` に替えられる)。

1. `screen` の出来事を決まった欄 (`screen`・`cols`・`rows`) だけにする
2. 読んだ時刻 `readAt` を足す
3. `bye` の理由の文を渡さず `{ reason: "upstream" }` にする
4. `screen`・`bye` のほかの出来事 (`end` など) と、読めない行を流さない

### 点検 (`designer__check_design` の参照の整合)

- 宣言の形: `preset` も `patterns` も無い・正規表現として読めない型・空の文字にも合う型 (すべての行を伏せる)・型の重なり・`fields` の道の形・知らない欄。流しの側は「上流の行の伏せ字」として流しの指摘に出す
- `fireAndForget` の工程に書いている (当たらない。警告)
- 画面: 処理フローの編集画面の「外部システム」の工程の欄 (「応答の秘密らしい行を伏せる」) と、アクションの応答の流しの欄 (「上流の行の秘密らしい行を伏せる」) で書け、同じ指摘をその場で出す

### 生成

- TypeScript NestJS: 土台 `src/external/redact.ts` (プロジェクトに 1 つ。見本をそのまま写す)。工程は `makeRedactor(<宣言>)` を `callExternal` の `redact` に渡し、土台 `external-call.ts` が本体を読んだ直後・`isSuccess` の前に当てる。流しは `makeStreamLineRedactor(<宣言>)` を `data:` の行ごとに、行ごとの関数より先に当てる。写し方: `ai-skills/generate-code/SKILL.md` の Step 3-A「流しの応答」・Step 3-F と `templates/backend/typescript-nestjs/EXTERNAL_SYSTEM.md`。見本と試験: `golden-examples/retail-external-nestjs/` (`test/redact.test.ts` が正本と同じ結果になることを確かめる)
- 生成の指示書 (`designer__get_generation_brief`): 伏せ字のある工程・流しの宣言を、そのまま添える
- 設計書: 外部インタフェース一覧の「内容」と、流しの応答の「行ごとの関数」の欄に、何をどの欄で伏せるかを添える

### 決めたこと: 流しの行ごとの関数 (`lineFilter`。#1673) とは分け、同じ宣言を工程と流しの上流の両方に置く

応答の流し (`responses[].stream.lineFilter`) にも「秘密らしい行を伏せる」用途がある (harbor のコンソールの流しが、`lineFilter` の中で `fn.maskSecretLines` を呼んでいる。この課題の起票のもと)。`lineFilter` に寄せる (一本にする) か、分けるかを、次の理由で**分ける**と決めた。そのうえで、伏せ字の宣言は工程の `responseRedaction` と流しの `relay.redaction` に同じ形で置く (2026-12-11。スキーマの判断は AI に任されている: AGENTS.md の 1)。

1. **やることの広さが違う**: `lineFilter` は出来事ごとに形を選ぶ・欄を落とす・行を捨てる (`null`) まで行う自由な変換で、宣言では書き切れないので手書きの関数にした (上の harbor の 1〜4)。伏せ字は「型に合う行を伏せる」だけで、宣言で書き切れる。宣言にすれば、点検・画面・設計書・生成の試験が中身を読める (手書きの関数は中身が見えない)。秘密の扱いが手書きの中に隠れない
2. **当てる所が 2 つある**: 流しの無い普通の工程 (harbor の `session-peek` の画面の読み取り) には `lineFilter` を置く所が無い。流しの側は上流から届いた行に当てたい。同じ `$defs/ResponseRedaction` を両方に置けば、伏せ方は 1 つの意味 (`applyResponseRedaction`) で済む
3. **流しでは関数より先に当てる**: 手書きの関数に伏せる前の行が渡らない (関数が誤って伏せる前の値を流したり残したりしない)。関数の側は形の変換だけを持てばよい

選ばなかった案:

| 案 | 選ばなかった理由 |
|---|---|
| `lineFilter` (手書きの関数の参照) を `externalSystem` の工程にも置く | 伏せ字のたびに手書きのファイルが要り、点検・設計書が中身を読めない。課題の「宣言で書ける」にならない |
| `lineFilter` を「宣言か手書きか」の両方を取る形に広げる (`oneOf`) | 伏せ字と形の変換の両方が要る流し (harbor) では、どちらか 1 つしか書けない。#1673 で入ったばかりの形を変えることになる |
| 流しの宣言を `relay` ではなく `stream` の直下に置く | 当てる対象は上流 (`relay`) から届いた行で、定期的に読む源 (`sources`) が作る出来事 (設計の表の値) ではない。`relay` の中に置くと、何に当たるかが形から読める |
| 流しには置かず、工程だけにする | 起票のもと (harbor のコンソールの流し) が宣言で書けないまま残る |
| 拡張機構 (`extensions/<namespace>/`) で表す | 伏せ字は特定の業務に閉じない、外部の応答の共通の後処理。点検・生成の土台が読む必要があり、本体の形に置く方がよい |
| 手順書で「応答の後処理は Service の工程 (`compute`) で書く」と案内するだけにする | 手書きの関数が要るのは変わらず、課題の困りごと (宣言で書けない) が残る |
| preset を harbor の規則とまったく同じにする | harbor 固有の語 (`ata_`・`atd_`) は他のプロジェクトには意味が無いので `patterns` に書く。`credential` などの語は、他のプロジェクトの画面でも秘密らしいので preset に入れた (harbor より多く伏せるのは安全の側) |

### 既知の残り (伏せない形)

伏せ字の型は、形をそろえる段 (#1752) のあとは、珍しい書き方ごとに型を足し続けない (2026-12-20 の決め)。次の形は、決まった型の組 (`secretLike`・`secretAssign`) でも値を残す。秘密を書く書き方としては珍しく、伏せると案内の文まで消える形と見分けにくい。応答にこの形の秘密が出るなら、宣言の `patterns` に、その応答に合う型を足す。

- 名前のあとに括弧の補足があり、区切りがそのあとに来る: `パスワード（本番環境）：<値>`・`パスワード（本番環境）<値>`
- 半角の括弧の補足のあとに値: `パスワード: (本番) <値>`
- 『』（）の中の、日本語の混じる値: `パスワード『本番<値>』`・`パスワード（本番<値>）` (「」の中は伏せる。『』（）の中は「パスワード（英数字8文字以上）を入力」のような案内の文が多いため)
- 「」の中の、日本語の混じる値のうち、数字も記号も無いもの (`パスワード「ほんばんようのかぎ」`)、または案内の文の語 (文字・桁・以上・入力・半角・必須 など) を含むもの (`パスワード「本番12文字」`)。「半角英数字8文字以上」のような案内の文と見分けられないため。数字か記号があり案内の語の無い値 (`さくら12桜`・`本番Zq7`) は伏せる

「名前: 値」「名前=値」のような普通の形で値が残ったときは、既知の残りに足さずに直す。


## 関連

- スキーマ: `schemas/v3/process-flow.v3.schema.json` — `ExternalSystemStep` 定義
- `docs/spec/process-flow-runtime-conventions.md` §2 — HTTP body 直列化規約
- `docs/spec/process-flow-criterion.md` — ExternalSystemStep.successCriteria
- `shared/src/responseRedaction.ts` — 応答の伏せ字の点検と当て方 (#1653)
- `docs/spec/screen-layout.md` §6.2 — 流しの行ごとの関数 (`lineFilter`)
