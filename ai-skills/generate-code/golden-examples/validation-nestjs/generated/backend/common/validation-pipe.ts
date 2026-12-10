// このファイルは `npm run export:validation` が作る。手で直さず、設計 (inputs・validation の rules・画面項目) を直して作り直す。
import { createParamDecorator, HttpException, ValidationPipe, type ArgumentMetadata, type ExecutionContext, type ValidationError } from "@nestjs/common";

// 1 つの欄に誤りが複数あるときは、「無い」「型が違う」を先に返す
const FIRST = ["isDefined", "isNotEmpty", "isString", "isInt", "isNumber", "isBoolean", "isArray", "isObject"];

export function toFieldErrors(errors: ValidationError[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of errors) {
    const found = e.constraints ?? {};
    const message = FIRST.map((k) => found[k]).find(Boolean) ?? Object.values(found)[0];
    if (message) out[e.property] = message;
  }
  return out;
}

/** 検証の NG のときの応答。DTO の static invalidReply (設計の NG の道から生成) */
export interface InvalidReply {
  status: number;
  body: (fieldErrors: Record<string, string>) => unknown;
}

class InvalidInput extends Error {
  constructor(readonly fieldErrors: Record<string, string>) {
    super("invalid input");
  }
}

/** 検証の誤りを、その DTO の設計どおりの status と本文で返す */
class DesignValidationPipe extends ValidationPipe {
  override async transform(value: unknown, metadata: ArgumentMetadata): Promise<unknown> {
    try {
      return await super.transform(value, metadata);
    } catch (e) {
      if (!(e instanceof InvalidInput)) throw e;
      const reply = (metadata.metatype as { invalidReply?: InvalidReply } | undefined)?.invalidReply ?? { status: 400, body: (fieldErrors) => ({ fieldErrors }) };
      throw new HttpException(reply.body(e.fieldErrors) as Record<string, unknown>, reply.status);
    }
  }
}

/** main.ts の app.useGlobalPipes(createValidationPipe()) で使う */
export function createValidationPipe(validateCustomDecorators = false): ValidationPipe {
  return new DesignValidationPipe({
    transform: true,
    validateCustomDecorators,
    // 入力の項目が無い DTO を 400 にしない
    forbidUnknownValues: false,
    exceptionFactory: (errors) => new InvalidInput(toFieldErrors(errors)),
  });
}

const RequestValues = createParamDecorator((_: unknown, context: ExecutionContext) => {
  const request = context.switchToHttp().getRequest<{ method: string; query?: object; body?: object; params?: object }>();
  const sent = request.method === "GET" || request.method === "DELETE" ? request.query : request.body;
  return { ...sent, ...request.params };
});

/** パスの値 (:id など) も入力のときに使う: `@RequestInput() dto: XxxRequestDto`。パスの値と本文 (GET / DELETE はクエリ) を合わせて確かめる */
export const RequestInput = (): ParameterDecorator => RequestValues(createValidationPipe(true));

export function emptyToUndefined(value: unknown): unknown {
  return value === "" ? undefined : value;
}

/** クエリ・パス・multipart の値の型を直す。空は未指定。直せない値はそのまま返して、型の確かめで落とす */
export function toNumber(value: unknown): unknown {
  if (value === "" || value === null || value === undefined) return undefined;
  const n = Number(value);
  return Number.isNaN(n) ? value : n;
}

export function toBoolean(value: unknown): unknown {
  if (value === "" || value === undefined) return undefined;
  return value === "true" ? true : value === "false" ? false : value;
}
