// 共通の Claude Code の許可 (#1597) の、起動前の確かめ (.devcontainer/scripts/shared-claude-settings.sh) の試験。
// 正本の置き場は HARMONY_SHARED_CLAUDE_DIR で一時フォルダに向ける (ホストの ~/.agent-containers には触らない)。
// node で確かめる道・python3 で確かめる道・どちらも無いときの道の 3 つを、PATH を絞って通す。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SCRIPT = path.join(ROOT, ".devcontainer/scripts/shared-claude-settings.sh");
const EMPTY = '{"permissions":{"allow":[]}}';

const which = (cmd) => {
  const r = spawnSync("bash", ["-c", `command -v ${cmd}`], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
};
const BASH = which("bash");
const NODE = process.execPath;
const PYTHON = which("python3");

/** 確かめの道ごとに、PATH に入れる道具だけを置いた bin を作る (bash と coreutils の tr・mkdir は要る) */
function binWith(tools) {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "scs-bin-"));
  for (const t of ["bash", "tr", "mkdir", "cat", "printf"]) { const p = which(t); if (p) fs.symlinkSync(p, path.join(bin, t)); }
  if (tools.includes("node")) fs.symlinkSync(NODE, path.join(bin, "node"));
  if (tools.includes("python3") && PYTHON) fs.symlinkSync(PYTHON, path.join(bin, "python3"));
  return bin;
}

function run(tools, content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scs-"));
  if (content !== undefined) fs.writeFileSync(path.join(dir, "managed-settings.json"), content);
  const r = spawnSync(BASH, [SCRIPT], { encoding: "utf8", env: { HOME: dir, PATH: binWith(tools), HARMONY_SHARED_CLAUDE_DIR: dir } });
  const file = path.join(dir, "managed-settings.json");
  return { code: r.status, out: r.stdout + r.stderr, file: fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null };
}

const ROUTES = [["node", ["node"]], ...(PYTHON ? [["python3", ["python3"]]] : [])];

for (const [name, tools] of ROUTES) {
  test(`${name}: ファイルが無ければ空の許可を置いて通る`, () => {
    const r = run(tools, undefined);
    assert.equal(r.code, 0, r.out);
    assert.equal(r.file.trim(), EMPTY);
    assert.match(r.out, /空の許可を置きました/);
  });
  test(`${name}: permissions.allow の文字の配列だけなら通る`, () => {
    assert.equal(run(tools, EMPTY).code, 0);
    assert.equal(run(tools, JSON.stringify({ permissions: { allow: ["Bash(git fetch origin)", "Read(*)"] } }, null, 2)).code, 0);
  });
  for (const [label, content, msg] of [
    ["deny が混ざる", { permissions: { allow: [], deny: ["Bash(rm *)"] } }, /allow のほかのキー.*deny/],
    ["最上位にほかのキー", { permissions: { allow: [] }, allowManagedPermissionRulesOnly: true }, /permissions のほかのキー.*allowManagedPermissionRulesOnly/],
    ["permissions がオブジェクトでない", { permissions: ["x"] }, /permissions がオブジェクトではありません/],
    ["allow が配列でない", { permissions: { allow: "Bash(x)" } }, /allow が配列ではありません/],
    ["allow に文字でない項目", { permissions: { allow: [1] } }, /空でない文字でない項目/],
    ["allow に空の文字", { permissions: { allow: [" "] } }, /空でない文字でない項目/],
    ["中身が配列", [], /オブジェクトではありません/],
  ]) {
    test(`${name}: ${label} → 止める (終了コード 1・直し方を出す・ファイルは変えない)`, () => {
      const text = JSON.stringify(content);
      const r = run(tools, text);
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, msg);
      assert.match(r.out, /直し方/);
      assert.equal(r.file, text);
    });
  }
  test(`${name}: JSON が壊れている → 止める (Claude Code は壊れた管理設定では起動しないため、配らない)`, () => {
    const r = run(tools, '{"permissions":{"allow":[');
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /JSON として読めません/);
  });
}

test("確かめる道具が無い: 空の許可そのもの (空白は問わない) だけ通し、ほかは止める", () => {
  assert.equal(run([], undefined).code, 0);
  assert.equal(run([], '{ "permissions": { "allow": [ ] } }\n').code, 0);
  const r = run([], JSON.stringify({ permissions: { allow: ["Bash(git fetch origin)"] } }));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /node か python3/);
});
