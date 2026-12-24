// 見本を作る: 同梱のサンプルを、勧める形 (layouts.mjs の RECOMMENDED) に移したフォルダの木と、代表のファイル
//
//   node docs/reports/design-file-layout-2026-12/make-sample.mjs [examples/retail] [出力先 (既定: このフォルダの sample/)]
//
// 勧める形の「一覧を持たない」では、並びを各設計のファイルの order (10 おき) に持つ。ここでは、いまの一覧の並びから
// order を振って書く (処理フローは meta の中、ほかはいちばん外。名前・id と同じ所)。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RECOMMENDED, wrap } from "./layouts.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = process.argv[2] ?? "examples/retail";
const OUT = process.argv[3] ?? path.join(HERE, "sample");
const manifest = JSON.parse(fs.readFileSync(path.join(SRC, "harmony.json"), "utf-8"));
const D = manifest.dataDir ?? "harmony";

const files = new Map([["harmony.json", JSON.stringify(manifest, null, 2) + "\n"]]);
(function walk(dir, rel) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const abs = path.join(dir, e.name);
    const r = `${rel}/${e.name}`;
    if (e.isDirectory()) walk(abs, r);
    else if (e.name.endsWith(".json")) files.set(r, fs.readFileSync(abs, "utf-8"));
  }
})(path.join(SRC, D), D);

// 並び (order) を、一覧の並びから振る
const DIRS = { screens: "screens", tables: "tables", processFlows: "process-flows", views: "views", viewDefinitions: "view-definitions", sequences: "sequences", pageLayouts: "page-layouts" };
for (const [list, dir] of Object.entries(DIRS)) {
  (manifest.entities?.[list] ?? []).forEach((row, i) => {
    const p = `${D}/${dir}/${row.id}.json`;
    if (!files.has(p)) return;
    const d = JSON.parse(files.get(p));
    const order = (i + 1) * 10;
    const put = (o) => { const out = {}; for (const [k, v] of Object.entries(o)) { out[k] = v; if (k === "name") out.order = order; } if (!("order" in out)) out.order = order; return out; };
    files.set(p, JSON.stringify(d.meta && typeof d.meta === "object" && list === "processFlows" ? { ...d, meta: put(d.meta) } : put(d), null, 2) + "\n");
  });
}

const moved = RECOMMENDED(wrap(files));
// 作り直すのは木と代表のファイルだけ (差分の前後 diffs.md は make-diffs.mjs が作る)
fs.rmSync(path.join(OUT, "files"), { recursive: true, force: true });
fs.rmSync(path.join(OUT, "tree.txt"), { force: true });
fs.mkdirSync(OUT, { recursive: true });

// 木の形 (フォルダごとのファイルの数と、最初の 3 件)
const byDir = new Map();
for (const p of [...moved.keys()].sort()) { const d = path.posix.dirname(p); if (!byDir.has(d)) byDir.set(d, []); byDir.get(d).push(path.posix.basename(p)); }
const lines = [`# ${SRC} を勧める形に移した木 (設計のファイル ${moved.size} 件。いまは ${files.size} 件)`, ""];
for (const [d, names] of byDir) lines.push(`${d}/  (${names.length})  ${names.slice(0, 3).join("  ")}${names.length > 3 ? "  …" : ""}`);
fs.writeFileSync(path.join(OUT, "tree.txt"), lines.join("\n") + "\n");

// 代表のファイル
const PICK = [
  "harmony.json",
  `${D}/screens/cart.json`,
  `${D}/screen-transitions/tr-search-to-cart.json`,
  `${D}/screen-flow-positions/cart.json`,
  `${D}/conventions/catalog.json`,
  `${D}/conventions/msg/stockShortage.json`,
  `${D}/layout-components/master-search-panel.json`,
  `${D}/design-check.json`,
  `${D}/design-check/suppressions/i-f307b62378933667.json`,
];
for (const p of PICK) {
  const v = moved.get(p);
  if (!v) { console.error(`見本に無い: ${p}`); continue; }
  let text = v.text;
  // 画面の設計は長いので、頭だけ (見本として欄の置き場が分かれば足りる)
  if (p.endsWith("screens/cart.json")) { const d = JSON.parse(text); text = JSON.stringify(Object.fromEntries(Object.entries(d).filter(([k]) => !["items", "layout", "events", "authoring"].includes(k))), null, 2) + "\n"; }
  const out = path.join(OUT, "files", p);
  // $schema の相対の道を、見本の置き場所から同じスキーマに届く道に書き直す (もとの道のままだと、編集器でスキーマを解決できない)
  const d = JSON.parse(text);
  if (typeof d.$schema === "string" && d.$schema.startsWith(".")) {
    const from = files.has(v.from) ? v.from : p;
    const target = path.resolve(SRC, path.dirname(from), d.$schema);
    d.$schema = path.relative(path.dirname(out), target).split(path.sep).join("/");
    text = JSON.stringify(d, null, 2) + "\n";
  }
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, text);
}
console.log(`書いた: ${path.relative(process.cwd(), OUT)} (木と代表の ${PICK.length} ファイル)`);
