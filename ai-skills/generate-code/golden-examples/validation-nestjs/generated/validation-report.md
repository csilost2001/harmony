# 入力の検証の生成: validation-nestjs (検証の生成の見本)

DTO 3 件・画面 1 件・Service に書く確かめ 3 件

## card-save / act-001

- DTO: `backend/card-save/dto/card-save-act-001-request.dto.ts` (`CardSaveAct001RequestDto`)
- 検証の NG の応答: `400 { "code": "VALIDATION_ERROR", "message": "入力値が不正です。", "details": fieldErrors }` (設計の step-01 → 400-validation)
- Service に書く確かめ:
  - title (custom): custom の式 (真なら違反) — 条件: @fn.looksSecret(@inputs.title) — メッセージ: 鍵・トークンらしい値は入れられない

## card-save / act-002

- DTO: `backend/card-save/dto/card-save-act-002-request.dto.ts` (`CardSaveAct002RequestDto`)
- 検証の NG の応答: `400 { fieldErrors }` (設計の step-01)
  - 設計に NG の応答がありません。pipe は 400 で返します
  - 設計に NG の本文がありません。pipe は { fieldErrors } で返します

## card-save / act-003

- DTO: `backend/card-save/dto/card-save-act-003-request.dto.ts` (`CardSaveAct003RequestDto`)
- 検証の NG の応答: `422 { "errors": fieldErrors }` (設計の step-01 → 422-validation)
- Service に書く確かめ:
  - file (file): ファイルは本文に無いので DTO に入れない。@UploadedFile() で受けて確かめる (必須)
  - file.bytes (range): ファイルの確かめ — メッセージ: 画像が大きすぎます
