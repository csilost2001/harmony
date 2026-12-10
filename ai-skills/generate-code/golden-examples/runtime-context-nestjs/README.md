# runtime-context-nestjs (式の名前空間の読み替えの見本。#1648)

`design.json` (設計の入力) から、`npm run export:runtime-context` と同じ関数 (`@harmony/shared` の `generateRuntimeContext`) が作る出力が `generated/`。**手で直さない。** (`generated/src/common/fn.handwritten.ts` は、生成が「無いときだけ」書く手書きの雛形。見本では雛形のまま置く)

- 出力が変わっていないことと、生成した部品の振る舞い (標準の関数・設定の名前と既定値・要求の頭): `npm --prefix backend test -- runtimeContextGen`
- 道具を意図して変えたあとの書き直し: `UPDATE_GOLDEN=1 npm --prefix backend test -- runtimeContextGen`
- 見本の設計が示すこと: 設定のキー → `@setting.<名前>` (列の id で書いた行も読む・JSON でない文字はそのまま)・`@identity` と `@request.tokenSha256`・標準の関数 (`uuid` / `slug` の 3 つ目の引数 / `fill` / `jsonInt`) と手書きの関数 (`roleAtLeast`)
