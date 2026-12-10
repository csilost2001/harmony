// このファイルは `npm run export:validation` が作る。手で直さず、設計 (inputs・validation の rules・画面項目) を直して作り直す。
import { Transform } from "class-transformer";
import { IsDefined, IsInt, IsOptional, IsString, MinLength } from "class-validator";
import { toNumber, type InvalidReply } from "../../common/validation-pipe";

/**
 * card-save / act-003 添付を足す
 * POST /api/attachments
 * ファイルは @UploadedFile() で受ける (multipart。ほかの値は文字列で届くので、型を直す)
 *
 * ここで確かめないもの (Service に書く):
 * - file (file): ファイルは本文に無いので DTO に入れない。@UploadedFile() で受けて確かめる (必須)
 * - file.bytes (range): ファイルの確かめ — メッセージ: 画像が大きすぎます
 */
export class CardSaveAct003RequestDto {
  /** 検証の NG の応答 (設計の step-01 → 422-validation) */
  static readonly invalidReply: InvalidReply = { status: 422, body: (fieldErrors) => ({ "errors": fieldErrors }) };

  @Transform(({ value }) => toNumber(value))
  @IsDefined({ message: "cardIdは必須です" })
  @IsInt({ message: "cardIdは整数で指定してください" })
  cardId!: number;

  @IsOptional()
  @IsString({ message: "captionは文字列で指定してください" })
  @MinLength(2, { message: "説明は 2 文字以上" })
  caption?: string;
}
