// 分けすぎの害を測る: 案ごとに「1 つの画面・処理フローを見るのに読むファイルの数と文字数」と「一覧を作る時間」
//
//   node docs/reports/design-file-layout-2026-12/measure.mjs <ワークスペースの道> [--screen <id>] [--flow <id>] [--times 20]
//
// 読む文字数は、AI が設計を読むときに渡る量の目安 (ファイルの文字数の和。MCP の道具の返りは包みの分だけ多い)。
// 一覧の時間は、いまの形 (harmony.json を 1 つ読む) と、一覧を持たない形 (1 件 1 ファイルの種類を全部読んで要約を作る) を比べる。

import fs from "node:fs";
import path from "node:path";
import { LAYOUTS, applyLayout, FILE_BACKED_LISTS } from "./layouts.mjs";

const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const WS = process.argv[2];
if (!WS || WS.startsWith("--")) { console.error("ワークスペースの道が要ります"); process.exit(2); }
const manifest = JSON.parse(fs.readFileSync(path.join(WS, "harmony.json"), "utf-8"));
const dataDir = manifest.dataDir ?? "harmony";

function walk(dir, out = new Map(), rel = "") {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".harmony-") || e.name.startsWith(".edit-sessions") || e.name === "generated") continue;
    const abs = path.join(dir, e.name);
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) walk(abs, out, r);
    else if (e.name.endsWith(".json")) out.set(r, fs.readFileSync(abs, "utf-8"));
  }
  return out;
}
const files = new Map([["harmony.json", fs.readFileSync(path.join(WS, "harmony.json"), "utf-8")], ...[...walk(path.join(WS, dataDir))].map(([p, t]) => [`${dataDir}/${p}`, t])]);
const screenId = arg("--screen", manifest.entities?.screens?.[0]?.id);
const flowId = arg("--flow", manifest.entities?.processFlows?.[0]?.id);
const D = `${dataDir}/`;

/** 読む物を、道の決まりで選ぶ (案ごとに、分けたあとの道で) */
const tasks = {
  "画面 1 つ (画面の設計 + 使う独自部品 + 一覧の行)": (p, all) => {
    if (p === `${D}screens/${screenId}.json` || p === `${D}screens/${screenId}.design.json`) return true;
    if (p === "harmony.json") return true;
    const screen = all.get(`${D}screens/${screenId}.json`)?.text ?? "";
    if (p === `${D}layout-components.json`) return /"componentId"|"layoutComponent"|"kind": "component"/.test(screen);
    const m = p.match(/layout-components\/([^/]+)\.json$/);
    return !!m && screen.includes(`"${m[1]}"`);
  },
  "処理フロー 1 つ (全部)": (p) => p === `${D}process-flows/${flowId}.json` || p.startsWith(`${D}process-flows/${flowId}/`) || p === `${D}process-flows/${flowId}.authoring.json`,
  "処理フロー 1 つの処理 1 つ": (p, all) => {
    if (p === `${D}process-flows/${flowId}.json`) return true;
    if (p === `${D}process-flows/${flowId}/flow.json`) return true;
    const dir = `${D}process-flows/${flowId}/`;
    if (!p.startsWith(dir) || p.endsWith("flow.json")) return false;
    const first = [...all.keys()].filter((k) => k.startsWith(dir) && !k.endsWith("flow.json")).sort()[0];
    return p === first;
  },
  "規約 1 件 (msg の 1 つ)": (p, all) => {
    if (p === `${D}conventions/catalog.json`) return !all.has(`${D}conventions/msg.json`) && ![...all.keys()].some((k) => k.startsWith(`${D}conventions/msg/`));
    if (p === `${D}conventions/msg.json`) return true;
    const first = [...all.keys()].filter((k) => k.startsWith(`${D}conventions/msg/`)).sort()[0];
    return p === first;
  },
  "一覧 (画面・テーブル・処理フローほか)": (p) => {
    if (p === "harmony.json") return true;
    return null; // 一覧を持たない案だけ、下で数える
  },
};

const rows = [];
for (const l of Object.keys(LAYOUTS)) {
  const all = applyLayout(l, files);
  const noList = !JSON.parse(all.get("harmony.json").text).entities?.screens;
  const r = { layout: l, files: all.size };
  for (const [name, pick] of Object.entries(tasks)) {
    let n = 0; let chars = 0;
    for (const [p, v] of all) {
      let want = pick(p, all);
      if (want === null && name.startsWith("一覧")) want = noList && FILE_BACKED_LISTS.some((k) => p.startsWith(`${D}${{ screens: "screens", tables: "tables", processFlows: "process-flows", views: "views", viewDefinitions: "view-definitions", sequences: "sequences", pageLayouts: "page-layouts" }[k]}/`)) && !p.includes(".design.") && !p.endsWith(".authoring.json") && !(p.includes("/process-flows/") && /\/process-flows\/[^/]+\/(?!flow\.json)/.test(p));
      if (want) { n++; chars += v.text.length; }
    }
    r[name] = `${n} / ${chars.toLocaleString("en-US")}`;
  }
  rows.push(r);
}

console.log(`# ${path.basename(WS)}: 設計のファイル ${files.size} 件 (画面 ${screenId}・処理フロー ${flowId})\n`);
const cols = ["files", ...Object.keys(tasks)];
console.log(`| 案 | ${["ファイルの数", ...Object.keys(tasks).map((t) => `${t} (ファイル / 文字)`)].join(" | ")} |`);
console.log(`|---|${cols.map(() => "---").join("|")}|`);
for (const r of rows) console.log(`| ${r.layout} | ${cols.map((c) => r[c]).join(" | ")} |`);

// 一覧を作る時間 (ファイルの読みと JSON の読み。同じことを --times 回して中央値)
const times = Number(arg("--times", "20"));
const median = (xs) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const t = (fn) => { const xs = []; for (let i = 0; i < times; i++) { const s = process.hrtime.bigint(); fn(); xs.push(Number(process.hrtime.bigint() - s) / 1e6); } return median(xs); };
const listDirs = ["screens", "tables", "process-flows", "views", "view-definitions", "sequences", "page-layouts"].map((d) => path.join(WS, dataDir, d)).filter((d) => fs.existsSync(d));
let count = 0;
const now = t(() => { const h = JSON.parse(fs.readFileSync(path.join(WS, "harmony.json"), "utf-8")); count = Object.values(h.entities).reduce((n, v) => n + (Array.isArray(v) ? v.length : 0), 0); });
let fileCount = 0;
const noReg = t(() => {
  fileCount = 0;
  for (const d of listDirs) for (const f of fs.readdirSync(d)) {
    if (!f.endsWith(".json") || f.includes(".design.")) continue;
    const j = JSON.parse(fs.readFileSync(path.join(d, f), "utf-8"));
    void (j.meta?.name ?? j.name); fileCount++;
  }
});
const noRegStat = t(() => { for (const d of listDirs) for (const f of fs.readdirSync(d)) fs.statSync(path.join(d, f)); });
console.log(`\n一覧を作る時間 (中央値・${times} 回): いま (harmony.json ${count} 行) ${now.toFixed(2)} ms / 一覧を持たない (設計のファイル ${fileCount} 件を全部読む) ${noReg.toFixed(2)} ms / 一覧を持たない・覚えた要約を使う (ファイルの更新時刻だけ見る) ${noRegStat.toFixed(2)} ms`);
