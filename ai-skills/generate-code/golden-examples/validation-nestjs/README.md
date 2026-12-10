# validation-nestjs (入力の検証の生成の見本。#1647)

`design.json` (設計の入力) から、`npm run export:validation` と同じ関数 (`@harmony/shared` の `generateValidation`) が作る出力が `generated/`。**手で直さない。**

- 出力が変わっていないことと、画面の確かめの振る舞い: `npm --prefix backend test -- validationGen`
- 道具を意図して変えたあとの書き直し: `UPDATE_GOLDEN=1 npm --prefix backend test -- validationGen`
- DTO と ValidationPipe の振る舞い (`test/validation.spec.ts`): このフォルダを NestJS のプロジェクト (jest + ts-jest。`class-validator` `class-transformer` `@nestjs/common` `@nestjs/core` `@nestjs/platform-express` `@nestjs/testing`。**`@nestjs/*` は 11 を使う** (12 は ESM で、jest が読み込めない)。`experimentalDecorators` と `emitDecoratorMetadata` が true) にコピーして `npx jest`
