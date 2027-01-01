// 作ったコードの直書きの色を数える (#1859) の試験。node --test scripts/lib/hardcoded-colors.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findHardcodedColors } from "./hardcoded-colors.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const texts = (src) => findHardcodedColors(src).map((h) => h.text);

test("Tailwind の色の段・白黒・任意値の色を数える", () => {
  assert.deepEqual(texts('<p className="text-gray-500 hover:bg-indigo-700 bg-white bg-[#123456] text-sm">'), ["text-gray-500", "hover:bg-indigo-700", "bg-white", "bg-[#123456]", "#123456"]);
});
test("16 進・rgb()・CSS の色の名前を数える", () => {
  assert.deepEqual(texts("a { color: #fff; background: rgba(0, 0, 0, .5); border-color: white; }").length, 3);
  assert.deepEqual(texts("const a = '#333'; const b = '#1f2633'; const c = '#fa0c';"), ["#333", "#1f2633", "#fa0c"]);
});
test("役割の class・変数・注記・課題の番号は数えない", () => {
  assert.deepEqual(texts([
    '<p className="bg-primary text-on-primary text-text-muted border-border bg-danger-soft">',
    "const c = 'var(--color-text-muted)';",
    "// bg-blue-600 は使わない (#1859)",
    "/* color: #fff */",
    "{/* text-gray-500 */}",
    "const issue = '#1859';",
  ].join("\n")), []);
});
test("変数の予備の値は数えない。変数の外の色は数える", () => {
  assert.deepEqual(texts("const a = { border: '1px solid var(--kanban-line, #e5e7eb)', bg: 'var(--kanban-card, rgb(255, 255, 255))' };"), []);
  assert.deepEqual(texts("a { color: var(--x); background: #eeeeee; }"), ["#eeeeee"]);
});
test("カンバンの雛形 (react-tailwind-next/kanban) を写したコードは、直書きの色が 0 件", () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, "scripts/verify/hardcoded-colors.mjs"), path.join(ROOT, "ai-skills/generate-code/templates/frontend/react-tailwind-next/kanban"), "--json"], { encoding: "utf8" });
  const j = JSON.parse(r.stdout);
  assert.equal(j.count, 0, JSON.stringify(j.found.slice(0, 5)));
});
test("見本の作ったコード (household-budget/generated) は、直書きの色が 0 件", () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, "scripts/verify/hardcoded-colors.mjs"), path.join(ROOT, "examples/household-budget/generated/src"), "--json"], { encoding: "utf8" });
  const j = JSON.parse(r.stdout);
  assert.equal(j.count, 0, JSON.stringify(j.found.slice(0, 5)));
  assert.ok(j.files > 10);
  assert.equal(r.status, 0);
});

// 見本の作ったコードで、決めごとが効かなくなる書き方をしていないか (レビューの指摘から)
const sampleFiles = () => {
  const dir = path.join(ROOT, "examples/household-budget/generated/src/app");
  return fs.readdirSync(dir, { recursive: true }).filter((f) => String(f).endsWith(".tsx")).map((f) => [String(f), fs.readFileSync(path.join(dir, String(f)), "utf8")]);
};
test("見本の作ったコード: pressable に Tailwind の transition-* を一緒に付けない (押した反応の時間が効かなくなる)", () => {
  const bad = [];
  for (const [f, src] of sampleFiles()) for (const m of src.matchAll(/className=(?:"([^"]*)"|\{`([^`]*)`\})/g)) {
    const c = m[1] ?? m[2];
    if (/(?<![\w-])pressable(?![\w-])/.test(c) && /(?<![\w:-])transition(?:-[a-z]+)?(?![\w-])/.test(c)) bad.push(`${f}: ${c}`);
  }
  assert.deepEqual(bad, []);
});
test("見本の作ったコード: 入力欄は地と文字の色 (bg-surface text-text など) を持つ (暗い配色でブラウザの既定の色にしない)", () => {
  const bad = [];
  for (const [f, src] of sampleFiles()) for (const m of src.matchAll(/<(input|select|textarea)\b/g)) {
    const seg = src.slice(m.index, src.indexOf(m[1] === "input" ? "/>" : ">\n", m.index));
    if (/type="(checkbox|radio|hidden|color)"/.test(seg)) continue;
    const c = seg.match(/className=(?:"([^"]*)"|\{`([^`]*)`\})/);
    const cls = c ? (c[1] ?? c[2]) : "";
    if (!/(?<![\w:-])bg-/.test(cls) || !/(?<![\w:-])text-text(?![\w-])/.test(cls)) bad.push(`${f}: <${m[1]}> ${cls}`);
  }
  assert.deepEqual(bad, []);
});
