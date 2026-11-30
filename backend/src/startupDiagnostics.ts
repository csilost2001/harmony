/**
 * 起動時の自己診断と、起動にかかった時間 (改善提案 50 件 第 2 弾、#1611)。
 *
 * 起動はできたが、設定のせいで一部が黙って動かない、という状態を、ログの先頭で分かるようにする
 * (資料が見つからず Resources / Prompts が空・ログのフォルダに書けない・Node の版が古い など)。
 * 診断は読み取りだけで、失敗しても起動は止めない (知らせるだけ)。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findDocsRoot } from "./docsRoot.js";
import { tools } from "./tools.js";

export interface DiagnosticItem { name: string; ok: boolean; detail: string }

export interface StartupDiagnosticsOptions {
  env?: NodeJS.ProcessEnv;
  nodeVersion?: string;
  /** ログのフォルダ (書けるかを確かめる)。null なら確かめない。空文字は「フォルダを作れなかった」(NG として知らせる) */
  logDir?: string | null;
  docsRoot?: string | null;
  toolNames?: readonly string[];
}

/** 起動に求める Node のメジャー版 (package.json の engines と同じ) */
export const REQUIRED_NODE_MAJOR = 26;
/** 接続トークンの長さの下限 (wsBridge の起動時の警告・docs/spec/server-security.md と同じ) */
export const MIN_AUTH_TOKEN_LENGTH = 32;
/** 起動にかかってよい時間の目安 (ミリ秒)。超えたら警告を 1 行残す。HARMONY_STARTUP_BUDGET_MS で変えられる */
export const startupBudgetMs = (env: NodeJS.ProcessEnv = process.env): number => {
  const n = Number(env.HARMONY_STARTUP_BUDGET_MS);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 15_000;
};

export function runStartupDiagnostics(opts: StartupDiagnosticsOptions = {}): DiagnosticItem[] {
  const env = opts.env ?? process.env;
  const out: DiagnosticItem[] = [];
  const add = (name: string, ok: boolean, detail: string): void => { out.push({ name, ok, detail }); };

  const node = opts.nodeVersion ?? process.versions.node;
  const major = Number(node.split(".")[0]);
  add("node", major >= REQUIRED_NODE_MAJOR, major >= REQUIRED_NODE_MAJOR ? `Node ${node}` : `Node ${node} です。${REQUIRED_NODE_MAJOR} 以上が要ります (古い版では、試験していない動きになります)`);

  const docs = opts.docsRoot === undefined ? findDocsRoot() : opts.docsRoot;
  add("docs", !!docs, docs ? `資料: ${docs}` : "資料 (docs/spec・schemas/v3・ai-skills) が見つかりません。MCP の Resources / Prompts が空になります。HARMONY_DOCS_DIR で場所を指定してください");
  if (docs) {
    const missing = ["docs/spec", "schemas/v3", "ai-skills"].filter((d) => !fs.existsSync(path.join(docs, d)));
    add("docs-folders", missing.length === 0, missing.length ? `資料のフォルダが足りません: ${missing.join("、")} (その分の Resources / Prompts が出ません)` : "docs/spec・schemas/v3・ai-skills あり");
  }

  if (opts.logDir !== null) {
    const dir = opts.logDir ?? "";
    let writable = false;
    try { if (dir) { fs.accessSync(dir, fs.constants.W_OK); writable = true; } } catch { writable = false; }
    add("log-dir", writable, writable ? `ログ: ${dir}` : `ログのフォルダ${dir ? ` (${dir})` : ""} に書けません。呼び出しの記録・不具合の調査のログが残りません (DESIGNER_LOG_DIR で場所を変えられます)`);
  }

  const names = opts.toolNames ?? tools.map((t) => t.name);
  const dup = [...new Set(names.filter((n, i) => names.indexOf(n) !== i))];
  add("tools", dup.length === 0, dup.length ? `同じ名前の MCP tool があります: ${dup.join("、")} (後ろの定義は呼ばれません)` : `MCP tool ${names.length} 個`);

  // 設定の値の形 (誤っていても既定で動くので、気づきにくい)
  const mode = env.HARMONY_MCP_MODE;
  add("mcp-mode", mode === undefined || mode === "" || mode === "full" || mode === "readonly", mode && mode !== "full" && mode !== "readonly" ? `HARMONY_MCP_MODE「${mode}」は知らない値です (full / readonly)。full として動いています` : `MCP の権限: ${mode || "full"}`);
  const token = env.HARMONY_AUTH_TOKEN;
  add("auth-token", token === undefined || token.length >= MIN_AUTH_TOKEN_LENGTH, token === undefined ? "接続トークンなし (この PC の中だけで使う設定)" : token.length >= MIN_AUTH_TOKEN_LENGTH ? "接続トークンあり" : `HARMONY_AUTH_TOKEN が短すぎます (${MIN_AUTH_TOKEN_LENGTH} 文字以上にしてください。推測されやすいトークンは、守りになりません)`);

  const tmpFree = (() => { try { const s = fs.statfsSync(os.tmpdir()); return s.bavail * s.bsize; } catch { return null; } })();
  if (tmpFree !== null) add("disk", tmpFree > 200 * 1024 * 1024, tmpFree > 200 * 1024 * 1024 ? `一時フォルダの空き ${(tmpFree / 1024 / 1024 / 1024).toFixed(1)} GB` : `一時フォルダの空きが ${(tmpFree / 1024 / 1024).toFixed(0)} MB しかありません。保存・書き出しが失敗することがあります`);
  return out;
}

/** 診断の結果を、ログ用の 1 つの値にする (ok でないものの数・全部の項目) */
export function summarizeDiagnostics(items: readonly DiagnosticItem[]): { ok: boolean; failed: number; items: Record<string, string> } {
  const failed = items.filter((i) => !i.ok);
  return { ok: failed.length === 0, failed: failed.length, items: Object.fromEntries(items.map((i) => [i.name, `${i.ok ? "OK" : "NG"}: ${i.detail}`])) };
}
