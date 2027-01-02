#!/usr/bin/env node
/**
 * check — コミット前の一括検証。各工程を順に実行し、最後に結果を一覧表示する。
 *   1. shared build  2. frontend 型検査  2b. frontend lint (エラー 0・警告を増やさない)  3. backend 型検査  4. 直書き色検査  4b. CSS 未定義クラス検査 (Bootstrap 風のクラス)  4c. エラー通知の書き方の検査 (.catch(console.error) を増やさない)  4d. 文字サイズの検査 (font-size の px 直書きなし)  4e. ドラッグ操作の代替の検査 (台帳にない新しいドラッグ操作を増やさない)  4f. フォーカス輪郭の検査 (outline: none を増やさない)
 *   3b. AI を呼ぶ部品 (packages/ai-client) の依存・型検査 (試験は最後)
 *   5. サンプル設計の要確認 (examples/ 全件が警告なし)  5b. ビルドサイズの予算 (入口を小さく保つ)  5c. 資料の鮮度検査 (リンク・npm run・Routing の表・UI 操作リファレンス・スキル表)  6. frontend 単体テスト  7. backend 単体テスト
 * 使い方: npm run check   (--skip-tests でテスト工程を省略)
 */
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const skipTests = process.argv.includes("--skip-tests");
// 点検の指摘に、検査の種類 (shared/src/analysis/issueKinds.ts) が決まらなければ止める (サンプルの点検・試験とも。#1805)
process.env.HARMONY_STRICT_ISSUE_KINDS ??= "1";
// examples/ の各サンプルが、設計書の「要確認事項」を警告以上で持っていないこと (サンプルは見本なので常にきれいに保つ)
const sampleDirs = fs.readdirSync(path.join(root, "examples"), { withFileTypes: true })
  .filter((d) => d.isDirectory() && fs.existsSync(path.join(root, "examples", d.name, "harmony.json")))
  .map((d) => path.join("examples", d.name));
const LINT_MAX_WARNINGS = 0; // 警告は 0 件を保つ (#1611 で 18 → 0。増えたら、その場で直す)
const steps = [
  ["shared build", "npm", ["run", "build", "--workspace=@harmony/shared"], root],
  ["frontend 型検査", "npx", ["tsc", "-b"], path.join(root, "frontend")],
  // ESLint: エラーは 0、警告は増やさない (この数を下げたら、ここも下げる。react-hooks の新しい規則の警告が残っている)
  ["E2E の skip の検査", "node", ["scripts/verify/no-unconditional-e2e-skip.mjs"], root],
  ["型検査の抑止の検査", "node", ["scripts/verify/no-type-suppression.mjs"], root],
  ["frontend lint", "npx", ["eslint", ".", "--max-warnings", String(LINT_MAX_WARNINGS)], path.join(root, "frontend")],
  ["backend 型検査", "npx", ["tsc", "--noEmit"], path.join(root, "backend")],
  // AI を呼ぶ部品は workspaces に入れず、自分の lock を持つ (配布 image に SDK を入れないため。docs/spec/ai-client.md 2.1)
  ["ai-client の依存", "npm", ["ci", "--no-audit", "--no-fund", "--loglevel=error"], path.join(root, "packages", "ai-client")],
  ["ai-client 型検査", "npx", ["tsc", "--noEmit", "-p", "tsconfig.json"], path.join(root, "packages", "ai-client")],
  ["直書き色検査", "node", ["scripts/verify/no-raw-colors.mjs"], root],
  ["入力例の表記検査", "node", ["scripts/dev/prefix-placeholders.mjs", "--check"], root],
  ["エラー通知の書き方の検査", "node", ["scripts/verify/no-new-bare-catch-console-error.mjs"], root],
  ["スキーマと型の食い違い検査", "node", ["scripts/verify/types-drift.mjs"], root],
  ["文字サイズの検査", "node", ["scripts/dev/scale-font-sizes.mjs", "--check"], root],
  ["ドラッグ操作の代替の検査", "node", ["scripts/verify/drag-alternatives.mjs"], root],
  ["秘密の混入の検査", "node", ["scripts/verify/no-secrets.mjs"], root],
  ["コードの衛生の検査", "node", ["scripts/verify/hygiene.mjs"], root],
  ["フォーカス輪郭の検査", "node", ["scripts/verify/no-new-outline-none.mjs"], root],
  ["Dockerfile の検査", "node", ["scripts/verify/dockerfile-check.mjs"], root],
  ["配布 image の組み立ての検査", "node", ["scripts/verify/image-build.mjs", "--static"], root], // 通しの組み立ては npm run verify:image-build
  ["CSS 未定義クラス検査", "node", ["scripts/verify/no-undefined-bootstrap-classes.mjs"], root],
  ["サンプル設計の要確認", "node", ["scripts/check-design.mjs", ...sampleDirs, "--strict"], root],
  ["ビルドサイズの予算", "node", ["scripts/verify/bundle-budget.mjs"], root],
  ["資料の鮮度検査", "node", ["scripts/verify/docs-freshness.mjs"], root],
  ...(skipTests ? [] : [
    ["検査スクリプトの試験", "node", ["scripts/verify/test.mjs"], root],
    ["作業フォルダごとの口の試験", "node", ["--test", "scripts/lib/dev-ports.test.mjs", "scripts/lib/port-guard.test.mjs"], root], // #1703・#1557 の 95
    ["回帰の照合の 1 日 1 回の台本の試験", "node", ["--test", "scripts/verify/daily-regression.test.mjs"], root], // #1850
    ["作ったコードの直書きの色の数えの試験", "node", ["--test", "scripts/lib/hardcoded-colors.test.mjs"], root], // #1859 (見本の作ったコードが 0 件であることも確かめる)
    ["共通の Claude Code の許可の確かめの試験", "node", ["--test", "scripts/dev/shared-claude-settings.test.mjs"], root], // #1597
    ["html-qa の試験", "node", ["--test", "scripts/dev/html-qa-markers.test.mjs"], root], // 本体の試験は csilost2001/html-qa (#1608)
    ["設計の点検の端末の出力の形の試験", "node", ["--test", "scripts/check-design.test.mjs"], root], // 端末の行を文字で読む道具のため (#1785)
    ["机上演習のコマンドの試験", "node", ["--test", "scripts/dev/walk-flow.test.mjs"], root], // #1805
    // shared の試験は、ビルド (dist) に入れないので、ふだんの型検査の対象から外れる。試験も含めて、書き出しなしで型を確かめる
    ["shared 試験の型検査", "npx", ["tsc", "--noEmit", "-p", "tsconfig.test.json"], path.join(root, "shared")],
    ["shared 単体テスト", "npx", ["vitest", "run", "--reporter=dot"], path.join(root, "shared")],
    ["frontend 単体テスト", "npx", ["vitest", "run", "--reporter=dot"], path.join(root, "frontend")],
    ["backend 単体テスト", "npx", ["vitest", "run", "--reporter=dot"], path.join(root, "backend")],
    ["ai-client の Release の台本の試験", "node", ["--test", "scripts/release/ai-client.test.mjs"], root], // #1867
    ["ai-client 単体テスト", "npx", ["vitest", "run", "--reporter=dot"], path.join(root, "packages", "ai-client")],
  ]),
];

const results = [];
for (const [name, cmd, args, cwd] of steps) {
  const t0 = Date.now();
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", shell: false, maxBuffer: 64 * 1024 * 1024 });
  const ok = r.status === 0;
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  const summary = (out.match(/Tests\s+[^\n]+/) ?? [""])[0].trim();
  results.push({ name, ok, sec: ((Date.now() - t0) / 1000).toFixed(1), summary });
  if (!ok) {
    console.error(`\n✗ ${name} 失敗:\n${out.split("\n").slice(-40).join("\n")}`);
    break;
  }
}
console.log("\n工程                  結果   秒     備考");
for (const r of results) console.log(`${r.name.padEnd(18)} ${r.ok ? "OK  " : "失敗"}  ${r.sec.padStart(5)}  ${r.summary}`);
process.exit(results.every((r) => r.ok) && results.length === steps.length ? 0 : 1);
