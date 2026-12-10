# TypeScript NestJS — Controller テンプレート

ProcessFlow の `actions[].httpRoute` から `@Controller` クラスを生成する。

## フィールドマッピング

| ProcessFlow JSON フィールド | NestJS 生成物 |
|---|---|
| `actions[].httpRoute.method` | `@Get()` / `@Post()` / `@Put()` / `@Delete()` / `@Patch()` |
| `actions[].httpRoute.path` | `@Controller(path)` / `@Get(subpath)` |
| `actions[].httpRoute.auth: "required"` | `@UseGuards(SessionGuard)` / `@UseGuards(JwtAuthGuard)` |
| `actions[].inputs[]` | `@Body() dto: RequestDto` / `@Param()` / `@Query()`。**`inputs[]` が無いアクションは、Request DTO を作らず、引数にも `@Body()` / `@Query()` を書かない** (下の「入力の無いアクション」) |
| `actions[].responses[]` | `@HttpCode(status)` |
| `context.ambientVariables` | `@Session()` / `@Req()` 経由で取得 |
| アクションの式の `@identity` / `@identity.*` | Service の最後の引数に `callerFrom(req.principal)` (SERVICE.md「呼び出し元の文脈」) |
| アクションの式の `@request.*` | Service の `ctx` のあと (無ければ最後) の引数に `requestHeadFrom(req)` (`src/common/caller-context.ts`。SERVICE.md「式の名前空間の部品」) |

## テンプレート本体

```typescript
import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Session,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { {{processFlow.meta.name | toPascalCase}}Service } from './{{processFlow.meta.name | toKebabCase}}.service';
import { {{processFlow.actions[0].name | toPascalCase}}RequestDto } from './dto/{{processFlow.actions[0].name | toKebabCase}}-request.dto';
import { {{processFlow.actions[0].name | toPascalCase}}ResponseDto } from './dto/{{processFlow.actions[0].name | toKebabCase}}-response.dto';
// import { SessionGuard } from '../auth/session.guard'; // auth.method=session の場合
// import { JwtAuthGuard } from '../auth/jwt.guard';     // auth.method=jwt の場合
// アクションが @identity / @request を読む場合 (Controller は出力先の直下。src/ の下の部品は './src/…' で読む):
// import { callerFrom, requestHeadFrom } from './src/common/caller-context';  // @request を読まなければ callerFrom だけ
// import type { Principal } from './src/auth/signed-header';  // signedHeader の場合

/**
 * {{processFlow.meta.name}} コントローラ。
 *
 * ProcessFlow: {{processFlow.meta.id}}
 * httpRoute: {{processFlow.actions[0].httpRoute.method}} {{processFlow.actions[0].httpRoute.path}}
 */
@Controller('{{processFlow.actions[0].httpRoute.path | basePath}}')
// @UseGuards(SessionGuard)  // httpRoute.auth = "required" の場合
export class {{processFlow.meta.name | toPascalCase}}Controller {
  constructor(
    private readonly {{processFlow.meta.name | toCamelCase}}Service: {{processFlow.meta.name | toPascalCase}}Service,
  ) {}

  /**
   * {{processFlow.actions[0].name}}。
   *
   * POST {{processFlow.actions[0].httpRoute.path}}
   *
   * @param dto リクエスト DTO
   * @param req リクエスト (セッション取得用)
   * @returns {{processFlow.actions[0].name}}ResponseDto
   */
  @Post('{{processFlow.actions[0].httpRoute.path | pathSuffix}}')
  @HttpCode(HttpStatus.OK)
  async {{processFlow.actions[0].name | toCamelCase}}(
    @Body() dto: {{processFlow.actions[0].name | toPascalCase}}RequestDto,
    @Req() req: Request,
  ): Promise<{{processFlow.actions[0].name | toPascalCase}}ResponseDto> {
    // ambientVariables: sessionCustomerId
    const sessionCustomerId: number = (req.session as any)?.customerId;

    // アクションが @identity を読むときは、最後の引数に呼び出し元の文脈を足す。@request を読むときは、そのあとに要求の頭を足す。
    //   signedHeader: callerFrom((req as Request & { principal?: Principal }).principal)
    //   @request: requestHeadFrom(req)
    return this.{{processFlow.meta.name | toCamelCase}}Service.execute(dto, sessionCustomerId /*, callerFrom(...), requestHeadFrom(req) */);
  }
}
```

## DTO テンプレート (Request)

Request DTO は `npm run export:validation` が作る (`../../../SKILL.md` の「入力の検証は書き写さず、生成する」)。下の雛形は、生成したものの形の説明。手で書くのは、道具の対象外のときだけ。

```typescript
// {{processFlow.actions[0].name | toKebabCase}}-request.dto.ts
import { IsNotEmpty, IsString, IsIn, MaxLength, Matches } from 'class-validator';

/**
 * {{processFlow.actions[0].name}} リクエスト DTO。
 * ProcessFlow inputs[] から生成。
 */
export class {{processFlow.actions[0].name | toPascalCase}}RequestDto {
  // ProcessFlow inputs[] を展開:
  // 例:
  // @IsNotEmpty({ message: '配送先郵便番号は必須です。' })
  // @Matches(/^\d{7}$/, { message: '郵便番号はハイフンなし 7 桁の数字で入力してください。' })
  // shippingPostalCode: string;
  //
  // @IsNotEmpty({ message: '配送先住所は必須です。' })
  // @MaxLength(300, { message: '配送先住所は 300 文字以内で入力してください。' })
  // shippingAddress: string;
  //
  // @IsIn(['credit_card', 'bank_transfer', 'cod'], { message: '支払方法は credit_card / bank_transfer / cod のいずれかを指定してください。' })
  // paymentMethod: string;
  //
  // @IsString()
  // note?: string;
}
```

## 入力の無いアクション

`inputs[]` が無いアクションは、Request DTO を作らず、`@Body()` / `@Query()` の引数も書かない (`export:validation` も DTO を出さない)。欄の無い DTO は、NestJS 11 の `ValidationPipe` では既定で通る (内部で `{ forbidUnknownValues: false, ...options }` にする) が、`forbidUnknownValues: true` を明示したときと、`class-validator` の `validate` / `validateSync` を直接呼んだとき (こちらは既定が `true`) は誤りになる。

## main.ts の ValidationPipe

`export:validation` の出力があるときは、`new ValidationPipe(...)` の代わりに `app.useGlobalPipes(createValidationPipe())` (`common/validation-pipe`)。無いときは次の形。`forbidUnknownValues: false` は NestJS 11 の既定と同じだが、念のため書く。`class-validator` の `validate` / `validateSync` を自分で呼ぶ部品を書くときは、`forbidUnknownValues: false` を必ず渡す (`ValidationPipe` と違い、既定が `true`)。

`whitelist` は付けない (`createValidationPipe()` と同じ)。付けると、デコレータの無い欄 (手で書いた DTO の確かめの無い欄) が黙って消える。そのため DTO に無い欄も handler まで届くので、Service は DTO の欄を名指しで使い、`dto` をまるごと `data` に広げない。

```typescript
// src/main.ts
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.useGlobalPipes(new ValidationPipe({ transform: true, forbidUnknownValues: false }));
  // 待ち受ける口と番号は配置の環境の値で決める (#1649)。HOST が無ければ今までどおり (全部の口)。コンテナの雛形は HOST=0.0.0.0 を渡し、外への公開を 127.0.0.1 に絞る
  const port = Number(process.env.PORT ?? 3000);
  await (process.env.HOST ? app.listen(port, process.env.HOST) : app.listen(port));
}
void bootstrap();
```

## DTO テンプレート (Response)

```typescript
// {{processFlow.actions[0].name | toKebabCase}}-response.dto.ts

/**
 * {{processFlow.actions[0].name}} レスポンス DTO。
 * ProcessFlow outputs[] から生成。
 */
export class {{processFlow.actions[0].name | toPascalCase}}ResponseDto {
  // ProcessFlow outputs[] を展開:
  // 例:
  // orderId: number;
  // orderNumber: string;
  // totalAmount: number;
}
```

## HTTP メソッド変換

| ProcessFlow `httpRoute.method` | NestJS デコレータ |
|---|---|
| `"GET"` | `@Get()` |
| `"POST"` | `@Post()` |
| `"PUT"` | `@Put()` |
| `"DELETE"` | `@Delete()` |
| `"PATCH"` | `@Patch()` |
