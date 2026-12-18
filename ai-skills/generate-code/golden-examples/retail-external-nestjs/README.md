# 見本: 外部システムの呼び出しと、イベントの発行・購読 (TypeScript NestJS)

retail の処理フロー `shipment-dispatch` から作った生成の見本 (#1630)。写し方は [`templates/backend/typescript-nestjs/EXTERNAL_SYSTEM.md`](../../templates/backend/typescript-nestjs/EXTERNAL_SYSTEM.md)。

| 設計 | 生成したもの |
|---|---|
| 外部システムの目録 `carrierApi` + act-001 step-05 (`externalSystem`: httpCall・idempotencyKey・timeoutMs・circuitBreaker・successCriteria) | `src/external/carrier-api.client.ts` (土台は `src/external/external-call.ts`) |
| act-001 (step-05 の結果の分かれ → step-06 の分岐 → step-08 の `eventPublish`) | `shipment-dispatch.service.ts` (`execute(dto)`。入力は `dto/shipment-dispatch-request.dto.ts`) |
| act-002 (最初の工程が `eventSubscribe` = 出来事の受け手) | `shipment-dispatch-act-002.listener.ts` |
| クライアントの登録 (目録 1 件 = 1 つ) | `shipment-dispatch.module.ts` |

置き場所は SKILL.md の生成ファイル一覧のとおり (Service・Module・DTO・受け手は出力先の直下、土台とクライアントは `src/external/`)。`retail-runtime-nestjs` の状態遷移の入口が呼ぶ `../../shipment-dispatch.service` の `execute(dto)` と同じ形。

DB の工程は、この見本の焦点ではないので `ShipmentOrderStore` にまとめて短くした。step-02 は SERVICE.md の写し方 (Prisma)、step-07 (状態のカラムの更新) は STATE_MACHINE.md のとおり `OrderStatusStore.transition(orderId, 'shipped')` を通す。

## 試験

| 試験 | 確かめること | 流し方 |
|---|---|---|
| `test/external-call.test.ts` (8 件) | 土台を直接: Date は日付の文字で送る・form (Content-Type の大文字小文字を問わず §2.2 の形・ヘッダーは 1 つ)・joinUrl・転送 (3xx) は追わない・exponential の待ち時間・GET / PUT は冪等キーなしでも再試行し PATCH はしない・再試行の途中で回路が開いたら前の結果 (timeout) を返す・半開きで失敗したら開き直す・halfOpenMaxCalls 0 は 1 | リポジトリの根で `npx tsx --test ai-skills/generate-code/golden-examples/retail-external-nestjs/test/external-call.test.ts` |
| `test/redact.test.ts` (32 件。#1653・#1710・HM-321)。決まった型の組の `scope: match` (値と鍵の形だけを置き換え、名前は残す。正本と同じ結果)。決まった型の組 `secretAssign` (値の代入がある行・鍵の形の行だけを伏せる。正本と同じ結果・受け入れの条件の 8 行・台本の伏せる行 27 と残す行 24・型の組が正本と同じ) | 応答の伏せ字の土台 `redact.ts` が、意味の正本 (Harmony の `shared/src/responseRedaction.ts`) と同じ入力で同じ結果になる (決まった型の組・欄・合った所だけ・大文字小文字・無い欄・端末の文字・流しの data: の行・preset はいつも行で伏せる・欄の名前で伏せる・伏せる所の無い行は元のまま・PR #1676 のレビューの再現の台本の例 (`shared/src/__fixtures__/redactionProbe.ts`)・harbor が伏せる誤検知の候補も伏せる・欄の名前の見分け (最後の語)・道の形でない欄だけのときは何も伏せない・Basic の値・数の秘密・PEM をまとめて伏せる (行の数を変えない・END が無ければ終わりまで・2 乗に遅くならない)・件数の欄 *_tokens の数は伏せない (文字は伏せる)・PGP の秘密鍵)・`callExternal` に `redact` を渡すと、成功の判定の前に伏せ、成功・失敗の本体とも伏せて返す | リポジトリの根で `npx tsx --test ai-skills/generate-code/golden-examples/retail-external-nestjs/test/redact.test.ts` |
| `test/carrier-api.client.test.ts` (10 件) | 偽のキャリア API (試験の中の HTTP サーバ) に向けて: 成功 (201)・成功の判定に合わない 2xx・4xx (再試行しない)・5xx のあと成功 (再試行)・5xx が続く・冪等キーが無い POST は再試行しない・時間切れ・つながらない・回路の遮断 (開く・呼ばない・半開きで試して閉じる)・4xx は遮断に数えない | リポジトリの根で `npx tsx --test ai-skills/generate-code/golden-examples/retail-external-nestjs/test/carrier-api.client.test.ts` |
| `test/shipment-dispatch.nest.test.ts` (1 件) | NestJS で起動し、配送指示 → 出来事の発行 → 受け手 (act-002) までつながる。キャリアの失敗で 502 になり、注文の状態を変えない。条件の式 (届け先がある) が偽の注文は、監査 (step-04) とキャリアの前に 409 で止まる (先の判定。#1677) | NestJS の依存 (`@nestjs/common@11` `@nestjs/core@11` `@nestjs/event-emitter@3` `reflect-metadata` `rxjs`) がある所で、`tsc` で JavaScript にしてから `node --test` (tsx は decorator の型の情報を出さないので、NestJS の DI が動かない) |

2026-12-10 に、3 本とも通ることを確かめた (NestJS の試験は、作業用のフォルダに依存を入れ、tsc の型検査も通した)。土台をわざと壊すと、どの壊し方でも試験が不合格になった: 冪等キーが無くても再試行する・4xx も遮断に数える・時間切れを失敗にする・undefined の項目も送る・Date を `{}` にする・再試行の途中で開いたら circuitOpen にする・ヘッダーの大文字小文字をそろえない・form にしない・転送を追う・halfOpenMaxCalls 0 をそのまま使う・joinUrl が baseUrl のパスを捨てる (11 通り)。
