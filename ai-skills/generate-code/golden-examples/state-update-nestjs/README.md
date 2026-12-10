# ゴールデン: 状態のカラムを変える UPDATE (版を持つ表) — TypeScript NestJS (#1644)

状態のカラムを、版・回数などの他の `SET` と一緒に変える処理フローを写す見本。決まりは `templates/backend/typescript-nestjs/STATE_MACHINE.md` の「版を持つ表」と「処理フローの UPDATE も、store を通す」。題材は、版を持つ `card` の表 (`id`・`state`・`attempts`・`version`・`updated_at`)。

| ファイル | 中身 |
|---|---|
| `src/state-machines/card-state.machine.ts` | 表と判定 (見本に要る分だけ) |
| `src/state-machines/card-state.store.ts` | 状態のカラムの唯一の更新。版も上げる (`bumpVersion: false` で上げない) |
| `src/card-state-update.service.ts` | 処理フローの UPDATE の写し (`CASE` と状態の条件 / `@inputs.to` と版の確かめ) |

テスト (`*.spec.ts`、jest): 状態を変えると版が上がる / 行けない遷移では状態も版も変えない / 0 行なら store を呼ばない / `to` が今と同じなら呼ばない / 版が違えば 409。

## 確かめ方

このフォルダだけでは動かない。空のフォルダに `src/` を写し、次を足して `npx tsc --noEmit` と `npx jest` を流す:

- 依存: `@nestjs/common@11` `reflect-metadata` `rxjs` `@prisma/client@6`、開発: `prisma@6` `typescript@5` `jest@29` `ts-jest@29` `@types/jest@29` `@types/node`
- `prisma/schema.prisma` に `model card { id BigInt @id; state String; attempts Int; version Int; updated_at DateTime }` → `npx prisma generate`
- `src/prisma/prisma.service.ts` (`export class PrismaService extends PrismaClient {}`)
