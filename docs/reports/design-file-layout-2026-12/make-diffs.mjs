// 見本の差分の前後 (sample/diffs.md) を作る。先に scenarios.mts を --dump 付きで流しておく
//
//   npx tsx docs/reports/design-file-layout-2026-12/scenarios.mts --format-first --dump <フォルダ>
//   node docs/reports/design-file-layout-2026-12/make-diffs.mjs <フォルダ> [場面の番号 …]
//
// 消したファイルは中身を出さず、行の数だけ書く (どちらの形でも同じなので)。

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const [dump, ...picked] = process.argv.slice(2);
if (!dump) { console.error("書き出したフォルダが要ります"); process.exit(2); }
const NAMES = { 0: "画面を足す", 4: "テーブルの列を足す (テーブル X を直す)", 8: "画面を消す", 13: "規約 (メッセージ) を足す", 17: "生成の記録を残す" };
const ids = picked.length ? picked : Object.keys(NAMES);

function diff(dir) {
  let out = "";
  try { out = execFileSync("git", ["diff", "--no-index", "--no-color", "before", "after"], { cwd: dir, encoding: "utf-8", maxBuffer: 1 << 26 }); } catch (e) { out = String(e.stdout); }
  const sections = out.split(/^diff --git /m).filter(Boolean);
  const lines = [];
  for (const sec of sections) {
    const file = sec.match(/^a\/before\/(\S+)/)?.[1] ?? sec.match(/^\S+ b\/after\/(\S+)/)?.[1] ?? "?";
    if (/^\+\+\+ \/dev\/null/m.test(sec)) {
      const n = (sec.match(/^-(?!--)/gm) ?? []).length;
      lines.push(`== ${file} (ファイルを消した: ${n} 行)`);
      continue;
    }
    const added = /^--- \/dev\/null/m.test(sec);
    lines.push(`== ${file}${added ? " (新しいファイル)" : ""}`);
    for (const l of sec.split("\n").slice(1)) {
      if (/^(index |new file mode|deleted file mode|--- |\+\+\+ )/.test(l)) continue;
      lines.push(l);
    }
  }
  return lines.join("\n").replace(/\n+$/, "");
}

const out = [
  "# 同じ直しをしたときの差分の前後 (いまの形 / 勧める形)",
  "",
  "同梱のサンプル (`examples/retail`) の写しで、Harmony の保存そのもので直したときの差分 (先に書き方をそろえた写し)。",
  "作り方は [make-diffs.mjs](../make-diffs.mjs) の頭の注を見る。勧める形では、足した設計のファイルに並びの `order` の 1 行も入る (この写しでは省いた)。",
];
for (const i of ids) {
  const base = path.join(dump, String(i));
  if (!fs.existsSync(base)) { console.error(`無い: ${base}`); continue; }
  const stat = (t) => { const d = diff(path.join(base, t)); const files = (d.match(/^== /gm) ?? []).length; const changed = (d.match(/^[-+](?![-+])/gm) ?? []).length; return { d, files, changed }; };
  const now = stat("now");
  const nu = stat("new");
  out.push("", `## ${NAMES[i] ?? `場面 ${i}`}`, "", `変わったファイル・行 (消したファイルの中身は数えない): いまの形 ${now.files} ファイル・${now.changed} 行 / 勧める形 ${nu.files} ファイル・${nu.changed} 行`);
  out.push("", "### いまの形", "", "```diff", now.d, "```", "", "### 勧める形", "", "```diff", nu.d, "```");
}
fs.writeFileSync(path.join(HERE, "sample", "diffs.md"), `${out.join("\n")}\n`);
console.log("書いた: sample/diffs.md");
