/**
 * `npm run walk:flow` (scripts/dev/walk-flow.mts) の試験 (#1805): 机上演習をコマンドから呼べる。
 * 同梱の見本 (retail の cart-add) で、選ぶ道が足りないと止まって選べる道を出す (終了コード 1)・道を並べると終わりまで辿る (0)・
 * 選べない値と使い方の誤りは 2。--json は MCP の designer__walk_flow と同じ形。
 * 使い方: node --test scripts/dev/walk-flow.test.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const tsx = path.join(root, "node_modules", ".bin", "tsx");
const run = (...args) => spawnSync(tsx, [path.join(root, "scripts", "dev", "walk-flow.mts"), ...args], { cwd: root, encoding: "utf8" });
const ws = path.join(root, "examples", "retail");

test("選ぶ道が足りないと、止まって選べる道を出す (終了コード 1)", () => {
  const r = run(ws, "cart-add");
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout, /選ぶ道が足りないため止まりました/);
  assert.match(r.stdout, /1=b0「A: 店舗なし/);
  assert.doesNotMatch(r.stdout, /ws-bridge/); // サーバの記録を混ぜない
});

test("道を並べると、終わりまで辿る (終了コード 0)。--json は MCP と同じ形", () => {
  const r = run(ws, "cart-add", "--choose", "2,1", "--json");
  assert.equal(r.status, 0, r.stderr);
  const j = JSON.parse(r.stdout);
  assert.equal(j.processFlowId, "cart-add");
  assert.equal(j.status, "ended");
  assert.ok(j.steps > 0);
  assert.ok(Array.isArray(j.log) && j.log.length > 0);
});

test("選べない値・使い方の誤りは終了コード 2", () => {
  const bad = run(ws, "cart-add", "--choose", "zzz");
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /選べない値です/);
  assert.equal(run(ws).status, 2);
  assert.equal(run(ws, "cart-add", "--nope").status, 2);
});
