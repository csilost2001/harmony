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
 *     --kind <種類>  その種類の指摘だけを並べる (複数は繰り返すかカンマ区切り。まとめの行と終了コードは、全部の指摘で決める)
 *     --since <YYYY-MM-DD>  その日より後に入った検査の種類を「増えた検査」として先に分ける (省くと、いちばん新しい点検の版の種類)
 * 抑制・独自ルールは、データフォルダの design-check.json から読む (docs/spec/design-check.md)
 *
 * 出力の形 (この行を文字で読む道具があるため、試験 scripts/check-design.test.mjs で見張る):
 *   - 指摘の行は「    [対象] 人向けの文」(空白 4 つのあとに「[」)。人向けの文は、列・項目・工程を表示名で書き、内部の ID と欄の道を出さない
 *   - そのすぐ次の行に「      位置: 機械向けの文 ｜ 欄 … ｜ ID …」(空白 6 つ)。直す所を、ID と欄の道で 1 つに決められる。機械向けの文と位置に人向けの文以上のものが無い指摘は、出さない
 *   - まとめの行は「  要確認: エラー N / 警告 N / 情報 N …」(言葉・空白・区切りを変えない)
 *   - 種類ごとのまとめ (#1805) は、まとめの行の前に足した行だけ (「  種類ごと …」「    ▲ 警告 N 件  <種類>  <名前> …」と空白 7 つの例・直し方の行)。
 *     同じ指摘 (重大度・対象・機械向けの文が同じ) は 1 件にまとめ、位置の行の次に「      重なり: 同じ指摘が N 件あり、1 件にまとめました」を足す (件数はまとめた後の数)
 *   --json の指摘は message (人向け)・detail (機械向け)・location (位置) を必ず持つ (#1785)
 *
 * 終了コード: 0 = 問題なし (--strict なら警告もなし) / 1 = error (または --strict の warning) あり / 2 = 使い方・読み込みの失敗
 */
import { attachIssueKind, buildDesignDocument, CHECKS_VERSION, finalizeIssue, isCheckDate, issueKey, issueKindById, ISSUE_KINDS, summarizeIssueKinds } from "@harmony/shared";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tsImport } from "tsx/esm/api";
import { loadWorkspaceInputOrExit } from "./lib/load-workspace.mjs";

const args = process.argv.slice(2);
// 値を取る指定 (--kind <種類>・--since <YYYY-MM-DD>)。値はフォルダとみなさない
const VALUE_FLAGS = new Set(["--kind", "--since"]);
const dirs = args.filter((a, i) => !a.startsWith("--") && !VALUE_FLAGS.has(args[i - 1]));
const flag = (name) => args.includes(name);
const values = (name) => args.flatMap((a, i) => (a === name && args[i + 1] !== undefined ? [args[i + 1]] : a.startsWith(`${name}=`) ? [a.slice(name.length + 1)] : []));
const USAGE = "usage: check-design.mjs <workspace-dir>... [--strict] [--info] [--json] [--no-schema] [--kind <種類>]... [--since <YYYY-MM-DD>]";
if (!dirs.length) {
  console.error(USAGE);
  process.exit(2);
}
const onlyKinds = values("--kind").flatMap((v) => v.split(",")).map((v) => v.trim()).filter(Boolean);
const since = values("--since").at(-1);
if (since !== undefined && !isCheckDate(since)) {
  console.error(`--since は YYYY-MM-DD の日付で指定してください (例: --since 2026-12-01)。いまの点検の版は ${CHECKS_VERSION} です`);
  process.exit(2);
}
const unknownKinds = onlyKinds.filter((k) => !issueKindById(k));
if (unknownKinds.length) {
  console.error(`--kind の種類「${unknownKinds.join("」「")}」はありません。種類の一覧: ${ISSUE_KINDS.map((k) => k.id).join(", ")}`);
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
  const all = [...loaded.problems.map((p) => { const x = finalizeIssue({ ...p }); x.key = issueKey(x); return attachIssueKind(x); }), ...issues];
  const count = (sev) => all.filter((i) => i.severity === sev).length;
  const summary = { error: count("error"), warning: count("warning"), info: count("info") };
  const failed = summary.error > 0 || (flag("--strict") && summary.warning > 0);
  // 種類ごとのまとめ (#1805)。端末では、表示する重大度 (既定はエラーと警告) の指摘だけでまとめる
  const kinds = summarizeIssueKinds(all.filter((i) => show.includes(i.severity)), since ? { since } : {});
  return { dir, name: loaded.input.project.name, counts: loaded.counts, summary, suppressed: suppression?.suppressed.length ?? 0, expiredSuppressions: suppression?.expired.length ?? 0, checksVersion: kinds.checksVersion, newChecks: { after: kinds.newAfter, ...kinds.newChecks }, kinds: kinds.kinds, issues: all, failed };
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

/**
 * 種類ごとのまとめの行 (#1805)。今の行 (指摘の行・位置の行・まとめの行) の形は変えず、この行を足すだけ。
 * 「  種類ごと …」の見出しと、種類ごとに「    ▲ 警告 N 件  <種類>  <名前> (入った版 …)」と、その下の例・直し方の行 (空白 7 つ)
 */
function printKinds(r) {
  if (!r.kinds.length) return;
  console.log(`  種類ごと (${r.newChecks.kinds ? "増えた検査を先に、" : ""}件数の多い順。--kind <種類> で、その種類の指摘だけを並べる):`);
  for (const k of r.kinds) {
    console.log(`    ${MARK[k.severity]} ${LABEL[k.severity]} ${k.count} 件  ${k.kind}  ${k.name} (入った版 ${k.since}${k.isNew ? "・増えた検査" : ""})`);
    console.log(`       例: [${k.example.section}] ${k.example.message}`);
    console.log(`       直し方: ${k.howTo}`);
    if (k.bulk) console.log(`       まとめて: ${k.bulk}`);
  }
  if (r.newChecks.kinds) console.log(`  この版から増えた検査: ${r.newChecks.kinds} 種・${r.newChecks.issues} 件 (${r.newChecks.after} より後に入った検査。点検の版 ${r.checksVersion}。--since <YYYY-MM-DD> で、版を上げる前の日を渡すと、その後に増えた検査を分けて出す)`);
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
    const list = r.issues.filter((i) => i.severity === sev && (!onlyKinds.length || onlyKinds.includes(i.kind)));
    if (!list.length) continue;
    console.log(`  ${MARK[sev]} ${LABEL[sev]} (${list.length} 件)`);
    for (const i of list) {
      console.log(`    [${i.section}] ${i.message}`);
      const where = locationLine(i);
      if (where) console.log(`      位置: ${where}`);
      // 同じ指摘の重なり (#1805)。今の行は変えず、新しい行で足す
      if (i.repeat) console.log(`      重なり: 同じ指摘が ${i.repeat} 件あり、1 件にまとめました`);
    }
  }
  printKinds(r);
  console.log(`  要確認: エラー ${r.summary.error} / 警告 ${r.summary.warning} / 情報 ${r.summary.info}${flag("--info") ? "" : " (情報は --info で表示)"} → ${r.failed ? "要対応" : r.summary.warning > 0 ? "警告あり (--strict で失敗にできます)" : "問題なし"}${r.suppressed ? ` (理由つきで抑制中 ${r.suppressed} 件)` : ""}\n`);
}
process.exit(failed ? 1 : 0);
