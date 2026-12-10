# 入力の検証の生成: validation-nestjs (検証の生成の見本)

DTO 2 件・画面 1 件・Service に書く確かめ 1 件

## card-save / act-001

- DTO: `backend/card-save/dto/card-save-act-001-request.dto.ts` (`CardSaveAct001RequestDto`)
- Service に書く確かめ:
  - title (custom): custom の式 (真なら違反) — 条件: @fn.looksSecret(@inputs.title) — メッセージ: 鍵・トークンらしい値は入れられない

## card-save / act-002

- DTO: `backend/card-save/dto/card-save-act-002-request.dto.ts` (`CardSaveAct002RequestDto`)
