#!/usr/bin/env node
/**
 * check-design — ワークスペースの設計データ (JSON) から、設計書の「要確認事項」を検出して一覧する。
 * 設計書ビュー (/document) と同じ検査 (画面の部品・業務フロー・帳票・権限・CRUD 等) をコマンドで実行できる。
 * 設計の原本がスキーマ (schemas/v3) に合っているかも検査する (MCP の designer__check_design と同じ検査。違反は警告)。
 * AI が設計を直したあとの確認や、コミット前・レビュー前の点検に使う。生成したファイルを直接置いたときも、これで違反が分かる。
 *
 * 使い方:
 *   node scripts/check-design.mjs <workspace-dir>... [--strict] [--info] [--json]
 *     --strict  警告 (warning) も失敗として扱う (既定は error のみ失敗)
 *     --info    情報 (info) も表示する (既定は error / warning のみ)
 *     --json    JSON で出力する (他のツールに渡す用)
 *     --no-schema  スキーマの検査を外す (設計の中身だけを見る)
 * 抑制・独自ルールは、データフォルダの design-check.json から読む (docs/spec/design-check.md)
 *
 * 出力の形 (この行を文字で読む道具があるため、試験 scripts/check-design.test.mjs で見張る):
 *   - 指摘の行は「    [対象] 人向けの文」(空白 4 つのあとに「[」)。人向けの文は、列・項目・工程を表示名で書き、内部の ID と欄の道を出さない
 *   - そのすぐ次の行に「      位置: 機械向けの文 ｜ 欄 … ｜ ID …」(空白 6 つ)。直す所を、ID と欄の道で 1 つに決められる。機械向けの文と位置に人向けの文以上のものが無い指摘は、出さない
 *   - まとめの行は「  要確認: エラー N / 警告 N / 情報 N …」(言葉・空白・区切りを変えない)
 *   --json の指摘は message (人向け)・detail (機械向け)・location (位置) を必ず持つ (#1785)
 *
 * 終了コード: 0 = 問題なし (--strict なら警告もなし) / 1 = error (または --strict の warning) あり / 2 = 使い方・読み込みの失敗
 */
import { buildDesignDocument, finalizeIssue } from "@harmony/shared";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tsImport } from "tsx/esm/api";
import { loadWorkspaceInputOrExit } from "./lib/load-workspace.mjs";

const args = process.argv.slice(2);
const dirs = args.filter((a) => !a.startsWith("--"));
const flag = (name) => args.includes(name);
if (!dirs.length) {
  console.error("usage: check-design.mjs <workspace-dir>... [--strict] [--info] [--json] [--no-schema]");
  process.exit(2);
}

const LABEL = { error: "エラー", warning: "警告", info: "情報" };
const MARK = { error: "✖", warning: "▲", info: "・" };
const show = flag("--info") ? ["error", "warning", "info"] : ["error", "warning"];

// スキーマの検査は backend と同じもの (backend/src/schemaIssues.ts) を使う。画面・MCP の点検と結果をそろえるため
const schemaChecks = flag("--no-schema") ? null
  : await tsImport(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "backend", "src", "schemaIssues.ts"), import.meta.url);

async function check(dir) {
  // 読めないファイルや未登録のファイルは、設計書に載らないだけで気づきにくいので、問題として先頭に出す
  const loaded = loadWorkspaceInputOrExit(dir, () => undefined);
  if (!loaded) return null;
  const root = path.resolve(dir);
  const extraIssues = schemaChecks ? [...await schemaChecks.collectSchemaIssues(root), ...await schemaChecks.collectDocShapeIssues(root)] : [];
  const { issues, suppression } = buildDesignDocument({ ...loaded.input, extraIssues });
  // 読み込みの問題も、設計書の指摘と同じ形 (人向けの文・機械向けの文・位置) にそろえる
  const all = [...loaded.problems.map((p) => finalizeIssue({ ...p })), ...issues];
  const count = (sev) => all.filter((i) => i.severity === sev).length;
  const summary = { error: count("error"), warning: count("warning"), info: count("info") };
  const failed = summary.error > 0 || (flag("--strict") && summary.warning > 0);
  return { dir, name: loaded.input.project.name, counts: loaded.counts, summary, suppressed: suppression?.suppressed.length ?? 0, expiredSuppressions: suppression?.expired.length ?? 0, issues: all, failed };
}

/** 指摘の機械向けの位置の行 (機械向けの文・欄の道・ID)。人向けの文に足すものが無ければ空 */
function locationLine(i) {
  const loc = i.location ?? {};
  const ids = Object.entries(loc.ids ?? {}).map(([k, v]) => `${k}=${v}`);
  const parts = [];
  if (i.detail && i.detail !== i.message) parts.push(i.detail);
  if (loc.field) parts.push(`欄 ${loc.field}`);
  if (loc.path) parts.push(`場所 ${loc.path}`);
  if (ids.length) parts.push(`ID ${ids.join(", ")}`);
  return parts.length ? parts.join(" ｜ ") : "";
}

const results = [];
for (const dir of dirs) {
  const r = await check(dir);
  if (!r) { console.error(`harmony.json が読めません: ${dir}`); process.exit(2); }
  results.push(r);
}
const failed = results.some((r) => r.failed);

if (flag("--json")) {
  console.log(JSON.stringify(results.length === 1 ? results[0] : results, null, 2));
  process.exit(failed ? 1 : 0);
}

for (const r of results) {
  const n = r.counts;
  console.log(`${r.name} (${r.dir}): 画面 ${n.screens} / 処理フロー ${n.flows} / テーブル ${n.tables} / 業務フロー ${n.businessFlows} / 帳票 ${n.reports}`);
  for (const sev of show) {
    const list = r.issues.filter((i) => i.severity === sev);
    if (!list.length) continue;
    console.log(`  ${MARK[sev]} ${LABEL[sev]} (${list.length} 件)`);
    for (const i of list) {
      console.log(`    [${i.section}] ${i.message}`);
      const where = locationLine(i);
      if (where) console.log(`      位置: ${where}`);
    }
  }
  console.log(`  要確認: エラー ${r.summary.error} / 警告 ${r.summary.warning} / 情報 ${r.summary.info}${flag("--info") ? "" : " (情報は --info で表示)"} → ${r.failed ? "要対応" : r.summary.warning > 0 ? "警告あり (--strict で失敗にできます)" : "問題なし"}${r.suppressed ? ` (理由つきで抑制中 ${r.suppressed} 件)` : ""}\n`);
}
process.exit(failed ? 1 : 0);
