// このファイルは `npm run export:validation` が作る。手で直さず、設計 (inputs・validation の rules・画面項目) を直して作り直す。
import { Transform } from "class-transformer";
import { IsBoolean, IsInt, IsOptional, Max, Min } from "class-validator";
import { toBoolean, toNumber, type InvalidReply } from "../../common/validation-pipe";

/**
 * card-save / act-002 一覧を絞る
 * GET /api/cards
 */
export class CardSaveAct002RequestDto {
  /** 検証の NG の応答 (設計の step-01) */
  static readonly invalidReply: InvalidReply = { status: 400, body: (fieldErrors) => ({ fieldErrors }) };

  @Transform(({ value }) => toNumber(value))
  @IsOptional()
  @IsInt({ message: "limitは整数で指定してください" })
  @Min(1, { message: "件数は 1 から 100 まで" })
  @Max(100, { message: "件数は 1 から 100 まで" })
  limit?: number;

  @Transform(({ value }) => toBoolean(value))
  @IsOptional()
  @IsBoolean({ message: "mineは真偽値で指定してください" })
  mine?: boolean;
}
