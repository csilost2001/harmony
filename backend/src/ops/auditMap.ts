/** 画面からの RPC のうち、監査ログに残すもの (成功したときだけ)。何をしたかを、人が読める文にする */
const ID_KEYS = ["tableId", "processFlowId", "screenId", "flowId", "reportId", "sequenceId", "viewId", "viewDefinitionId", "pageLayoutId", "id", "name"];

const LABELS: Record<string, string> = {
  saveTable: "テーブルを保存した", deleteTable: "テーブルを削除した", saveProcessFlow: "処理フローを保存した", deleteProcessFlow: "処理フローを削除した",
  saveScreenEntity: "画面を保存した", deleteScreen: "画面を削除した", saveBusinessFlow: "業務フローを保存した", deleteBusinessFlow: "業務フローを削除した",
  saveReport: "帳票を保存した", deleteReport: "帳票を削除した", saveSequence: "シーケンスを保存した", deleteSequence: "シーケンスを削除した",
  saveView: "DB ビューを保存した", deleteView: "DB ビューを削除した", saveViewDefinition: "ビュー定義を保存した", deleteViewDefinition: "ビュー定義を削除した",
  savePageLayout: "ページレイアウトを保存した", deletePageLayout: "ページレイアウトを削除した", saveGenericDefinition: "汎用定義を保存した", deleteGenericDefinition: "汎用定義を削除した",
  saveLayoutComponent: "独自部品を保存した", deleteLayoutComponent: "独自部品を削除した", saveConventions: "規約を保存した", saveProject: "プロジェクトの設定・一覧を保存した",
  renameEntityId: "設計の id を改名した", renameScreenItem: "画面項目を改名した", undoEntityRename: "改名を取り消した",
  "designReplace.apply": "設計全体を置換した", "designReplace.undo": "設計全体の置換を取り消した", "editSession.save": "編集内容を保存した",
  "workspace.persistUuids": "uuid を保存した", "workspace.repairRegistry": "一覧を修復した",
  "designCheck.suppress": "要確認を抑制した", "designCheck.unsuppress": "要確認の抑制を外した", "designCheck.saveRules": "独自の検査ルールを保存した",
};

/** `sessionTarget`: 編集セッションの id から「種類 id」を引く (editSession.save の対象) */
export function describeRpc(method: string, params: unknown, result?: unknown, sessionTarget?: string): { action: string; target?: string; detail?: string } | null {
  const action = LABELS[method];
  if (!action) return null;
  const p = (params && typeof params === "object" ? params : {}) as Record<string, unknown>;
  let target: string | undefined;
  if (method === "editSession.save") {
    // 衝突の確認だけ (checkOnly) と、衝突で保存されなかったものは、残さない
    if (p.stage === "checkOnly" || (result && typeof result === "object" && (result as { ok?: unknown }).ok === false)) return null;
    target = sessionTarget;
  }
  else if (method === "renameEntityId") target = [p.entityType ?? p.kind, p.from ?? p.oldId, "→", p.to ?? p.newId].filter((x) => typeof x === "string").join(" ") || undefined;
  else if (method === "saveGenericDefinition" || method === "deleteGenericDefinition") target = [p.kind, p.name].filter((x) => typeof x === "string").join("/") || undefined;
  else for (const k of ID_KEYS) if (typeof p[k] === "string") { target = p[k] as string; break; }
  return { action, ...(target ? { target } : {}) };
}

/**
 * 新しく作る tool (add_table など) の結果の文から、作られた設計の id を引く (「…を追加しました（ID: table-ab12cd34）」)。
 * 引数には id が無く、そのままでは、名前が対象として残るため。見つからなければ undefined。
 */
export function createdIdFromResultText(text: string): string | undefined {
  return /ID[:：]\s*([A-Za-z0-9][A-Za-z0-9._-]{0,99})/.exec(text)?.[1];
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const AI_ID_KEYS = ["id", "tableId", "processFlowId", "screenId", "flowId", "reportId", "pageLayoutId", "resourceId", "name", "path"];

/**
 * AI (MCP) の書き込みの tool の記録の、対象と備考 (続編 第 9 弾 レビュー M1・M1')。
 * 対象は、引数の id。新しく作る tool (add_*) は、引数に id が無いので、結果の文の「ID: …」から。改名は、新しい id。
 * 編集セッションの tool は、引数が編集セッションの id だけなので、`sessionTarget` (「種類 id」) から。
 * 備考には、設計の種類 (resourceType / entityType) を残す: 設計のあゆみ・最終編集者が、種類を引く。
 */
export function describeAiTool(name: string, args: Record<string, unknown>, resultText: string, sessionTarget?: string): { target?: string; detail?: string } {
  const tool = name.replace(/^designer__/, "");
  if (tool.startsWith("editSession__") && sessionTarget) {
    const sp = sessionTarget.indexOf(" ");
    if (sp > 0) return { target: sessionTarget.slice(sp + 1), detail: sessionTarget.slice(0, sp) };
  }
  let target = AI_ID_KEYS.map((k) => args[k]).find((v): v is string => typeof v === "string");
  if ((tool === "rename_entity" || tool === "copy_design") && typeof args.newId === "string") target = args.newId;
  if (/^add_(table|screen|process_flow|page_layout)$/.test(tool)) target = createdIdFromResultText(resultText) ?? target;
  // save_design / delete_design は、設計の種類が引数の kind (sequence / view / viewDefinition / genericDefinition)
  // 取り込みは引数に id が無い。保存した設計の id (結果の written) を対象にする
  if (/^import_(ddl|openapi)$/.test(tool)) {
    try {
      const written = (JSON.parse(resultText) as { written?: unknown }).written;
      if (Array.isArray(written) && written.length) target = written.slice(0, 5).join(", ") + (written.length > 5 ? ` ほか ${written.length - 5} 件` : "");
    } catch { /* 結果が読めなければ、対象なし */ }
  }
  // 汎用定義を名前を省かずに保存したときは、design.name が対象
  if (tool === "save_design" && !target && isRecord(args.design) && typeof args.design.name === "string") target = args.design.name;
  const detail = typeof args.resourceType === "string" ? args.resourceType : typeof args.entityType === "string" ? args.entityType
    : /^(save|delete|patch|copy)_design$/.test(tool) && typeof args.kind === "string" ? args.kind : undefined;
  return { ...(target ? { target } : {}), ...(detail ? { detail } : {}) };
}

/** 予行 (apply を付けない) の呼び出しは、変更ではないので、監査ログに残さない。tool が apply を持つときだけ判定する */
export function isAiDryRun(args: Record<string, unknown>, toolHasApply: boolean): boolean {
  return toolHasApply && args.apply !== true;
}

/**
 * 何も書いていない AI の呼び出し (続編 第 9 弾 レビュー M1''): 編集セッションの保存の、衝突の確認だけ (stage: checkOnly)・衝突で保存されなかったもの (ok: false)。
 * 結果が isError でなくても、原本は変わっていないので、変更として残さない。
 */
export function isAiNoWrite(name: string, args: Record<string, unknown>, resultText: string): boolean {
  const tool = name.replace(/^designer__/, "");
  // 取り込みで、何も書いていない (すべて既存で overwrite なし) ものは、変更として残さない
  if (/^import_(ddl|openapi)$/.test(tool)) {
    try { const w = (JSON.parse(resultText) as { written?: unknown }).written; return !Array.isArray(w) || w.length === 0; } catch { return true; }
  }
  if (tool !== "editSession__save") return false;
  if (args.stage === "checkOnly") return true;
  try {
    const r = JSON.parse(resultText) as { ok?: unknown } | null;
    return !r || r.ok !== true;
  } catch { return true; } // 結果が読めないときは、保存できたと言い切れないので、残さない
}
