/**
 * 設計書の Word (.docx)・Excel (.xlsx) への書き出し。設計書 (HTML) と同じ内容を、見出し・表のブロックにして、OOXML にする。
 * 図 (SVG)・画面の紙面の見本は含めない (HTML で保存・印刷する)。表紙は、体裁 (document-template.json) から別に作る。
 */
import type { DesignDocInput } from "@harmony/shared";

// 中身を作る所は shared に移した (MCP の道具 designer__export_design_document と同じものを使う。#1804)
export { officeParts, designDocx, designXlsx, type OfficeParts } from "@harmony/shared";

export const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** ファイル名に使える、英数字のプロジェクト ID (日本語のファイル名は、ブラウザによって無視される) */
export const officeFileStem = (input: DesignDocInput): string => `${(input.project.id ?? "").replace(/[^A-Za-z0-9_-]+/g, "") || "harmony"}-design-document`;
