// このファイルは `npm run export:validation` が作る。手で直さず、設計 (inputs・validation の rules・画面項目) を直して作り直す。
import { Transform } from "class-transformer";
import { ArrayMaxSize, IsArray, IsBoolean, IsDefined, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateIf } from "class-validator";
import { emptyToUndefined, toNumber, type InvalidReply } from "../../common/validation-pipe";

/**
 * card-save / act-001 起票する
 * POST /api/projects/:projectId/cards
 * パスの値も入力なので、Controller は `@RequestInput() dto: CardSaveAct001RequestDto` で受ける (common/validation-pipe)
 *
 * ここで確かめないもの (Service に書く):
 * - title (custom): custom の式 (真なら違反) — 条件: @fn.looksSecret(@inputs.title) — メッセージ: 鍵・トークンらしい値は入れられない
 */
export class CardSaveAct001RequestDto {
  /** 検証の NG の応答 (設計の step-01 → 400-validation) */
  static readonly invalidReply: InvalidReply = { status: 400, body: (fieldErrors) => ({ "code": "VALIDATION_ERROR", "message": "入力値が不正です。", "details": fieldErrors }) };

  @Transform(({ value }) => toNumber(value))
  @IsDefined({ message: "projectIdは必須です" })
  @IsInt({ message: "projectIdは整数で指定してください" })
  projectId!: number;

  @IsNotEmpty({ message: "題を入力してください" })
  @IsString({ message: "titleは文字列で指定してください" })
  @MaxLength(200, { message: "題は 200 文字まで" })
  title!: string;

  @IsNotEmpty({ message: "kindは必須です" })
  @IsString({ message: "kindは文字列で指定してください" })
  @IsIn(["work", "research", "bug"], { message: "kindは work / research / bug のどれかにしてください" })
  kind!: string;

  @Transform(({ value }) => emptyToUndefined(value))
  @IsOptional()
  @IsInt({ message: "priorityは整数で指定してください" })
  @Min(1, { message: "優先度は 1 から 5 まで" })
  @Max(5, { message: "優先度は 1 から 5 まで" })
  priority?: number;

  @ValidateIf((o) => o.branch !== undefined && o.branch !== null && o.branch !== "")
  @IsString({ message: "branchは文字列で指定してください" })
  @Matches(new RegExp("^[a-z0-9._/-]+$"), { message: "branchの形式が正しくありません" })
  branch?: string;

  @Transform(({ value }) => emptyToUndefined(value))
  @IsOptional()
  @IsArray({ message: "dependsOnは配列で指定してください" })
  @IsInt({ message: "dependsOnは整数の配列で指定してください", each: true })
  @ArrayMaxSize(3, { message: "先に済ませるカードは 3 件まで" })
  dependsOn?: number[];

  @Transform(({ value }) => emptyToUndefined(value))
  @IsOptional()
  @IsBoolean({ message: "autonomousは真偽値で指定してください" })
  autonomous?: boolean;
}
