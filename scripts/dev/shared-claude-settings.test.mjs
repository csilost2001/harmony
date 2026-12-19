// 共通の Claude Code の許可 (#1597) の、起動前の確かめ (.devcontainer/scripts/shared-claude-settings.sh) の試験。
// HOME を一時フォルダに向けて流す (ホストの ~/.agent-containers には触らない)。正本の場所は HOME だけで決まる。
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
  for (const t of ["bash", "tr", "mkdir"]) { const p = which(t); if (p) fs.symlinkSync(p, path.join(bin, t)); }
  if (tools.includes("node")) fs.symlinkSync(NODE, path.join(bin, "node"));
  if (tools.includes("python3") && PYTHON) fs.symlinkSync(PYTHON, path.join(bin, "python3"));
  return bin;
}

const TMP = [];
process.on("exit", () => { for (const d of TMP) fs.rmSync(d, { recursive: true, force: true }); });

/** HOME を一時フォルダにして流す。prepare(file) で正本を用意する (書く・リンクにする・フォルダにする) */
function runWith(tools, prepare, extraEnv = {}, bin = binWith(tools)) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "scs-"));
  TMP.push(home, bin);
  const dir = path.join(home, ".agent-containers/.shared/claude");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "managed-settings.json");
  prepare?.(file, home);
  const r = spawnSync(BASH, [SCRIPT], { encoding: "utf8", env: { HOME: home, PATH: bin, ...extraEnv } });
  let after = null;
  try { after = fs.lstatSync(file).isFile() ? fs.readFileSync(file, "utf8") : null; } catch { /* 無い */ }
  return { code: r.status, out: r.stdout + r.stderr, file: after };
}
const run = (tools, content) => runWith(tools, content === undefined ? undefined : (f) => fs.writeFileSync(f, content));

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
  test(`${name}: 同じキーが 2 回ある → 止める (後の値だけが効くとは限らない)`, () => {
    for (const text of ['{"permissions":{"deny":["Bash(rm *)"]},"permissions":{"allow":[]}}', '{"permissions":{"allow":["Bash(x)"],"allow":[]}}']) {
      const r = run(tools, text);
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, /同じキーが 2 回/);
    }
    // 文字の中の \"allow\": は重複に数えない
    assert.equal(run(tools, JSON.stringify({ permissions: { allow: ['Bash(echo "allow": x)'] } })).code, 0);
  });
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

test("正本がシンボリックリンク・フォルダ → 止める (リンクの先を作らない・root 持ちのフォルダの案内を出す)", () => {
  const link = runWith(["node"], (f, home) => fs.symlinkSync(path.join(home, "elsewhere.json"), f));
  assert.equal(link.code, 1, link.out);
  assert.match(link.out, /シンボリックリンク/);
  const dirCase = runWith(["node"], (f) => fs.mkdirSync(f));
  assert.equal(dirCase.code, 1, dirCase.out);
  assert.match(dirCase.out, /ふつうのファイルではありません/);
});

test("HARMONY_SHARED_CLAUDE_DIR などの環境の値では、確かめる場所を変えられない (差し込む方を確かめ損ねない)", () => {
  const other = fs.mkdtempSync(path.join(os.tmpdir(), "scs-other-"));
  TMP.push(other);
  fs.writeFileSync(path.join(other, "managed-settings.json"), EMPTY);
  const r = runWith(["node"], (f) => fs.writeFileSync(f, JSON.stringify({ permissions: { allow: [], deny: ["x"] } })), { HARMONY_SHARED_CLAUDE_DIR: other });
  assert.equal(r.code, 1, r.out);
});

test("確かめ役が何も出さずに 0 で終わっても、通さない (OK と答えたときだけ通す)", () => {
  const bin = binWith([]);
  fs.writeFileSync(path.join(bin, "node"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const r = runWith([], (f) => fs.writeFileSync(f, JSON.stringify({ permissions: { allow: [], deny: ["x"] } })), {}, bin);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /何も答えませんでした/);
});
