// このファイルは `npm run export:validation` が作る。手で直さず、設計 (inputs・validation の rules・画面項目) を直して作り直す。
import { createParamDecorator, HttpException, ValidationPipe, type ExecutionContext, type ValidationError } from "@nestjs/common";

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

/** main.ts の app.useGlobalPipes(createValidationPipe()) で使う。誤りは { code: "VALIDATION", fieldErrors } で返る */
export function createValidationPipe(status = 400, validateCustomDecorators = false): ValidationPipe {
  return new ValidationPipe({
    transform: true,
    validateCustomDecorators,
    // 入力の項目が無い DTO を 400 にしない
    forbidUnknownValues: false,
    exceptionFactory: (errors) => new HttpException({ code: "VALIDATION", fieldErrors: toFieldErrors(errors) }, status),
  });
}

const RequestValues = createParamDecorator((_: unknown, context: ExecutionContext) => {
  const request = context.switchToHttp().getRequest<{ method: string; query?: object; body?: object; params?: object }>();
  const sent = request.method === "GET" || request.method === "DELETE" ? request.query : request.body;
  return { ...sent, ...request.params };
});

/** パスの値 (:id など) も入力のときに使う: `@RequestInput() dto: XxxRequestDto`。パスの値と本文 (GET / DELETE はクエリ) を合わせて確かめる */
export const RequestInput = (status = 400): ParameterDecorator => RequestValues(createValidationPipe(status, true));

/** クエリ・パスの値の型を直す。空は未指定。直せない値はそのまま返して、型の確かめで落とす */
export function toNumber(value: unknown): unknown {
  if (value === "" || value === null || value === undefined) return undefined;
  const n = Number(value);
  return Number.isNaN(n) ? value : n;
}

export function toBoolean(value: unknown): unknown {
  if (value === "" || value === undefined) return undefined;
  return value === "true" ? true : value === "false" ? false : value;
}
