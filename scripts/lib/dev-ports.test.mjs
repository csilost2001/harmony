// scripts/lib/dev-ports.mjs の試験 (#1703)。node --test scripts/lib/dev-ports.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { belongsToTree, devPorts, findWorkTree, MAIN_PORTS, nestedWorkTrees } from "./dev-ports.mjs";

function tempTree() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dev-ports-"));
  fs.mkdirSync(path.join(root, ".git"));
  const wtA = path.join(root, ".claude", "worktrees", "harbor-c1-a");
  const wtB = path.join(root, ".claude", "worktrees", "harbor-c2-b");
  for (const wt of [wtA, wtB]) {
    fs.mkdirSync(path.join(wt, "frontend"), { recursive: true });
    fs.writeFileSync(path.join(wt, ".git"), "gitdir: /nowhere\n");
  }
  fs.mkdirSync(path.join(root, "frontend"));
  return { root, wtA, wtB, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test("本体の作業ツリーは今までどおり 5173 / 5179 (lockdown は 5183 / 5189)", () => {
  const t = tempTree();
  try {
    const p = devPorts({ cwd: path.join(t.root, "frontend"), env: {} });
    assert.equal(p.frontend, 5173);
    assert.equal(p.backend, 5179);
    assert.equal(p.lockdownFrontend, MAIN_PORTS.lockdownFrontend);
    assert.equal(p.lockdownBackend, MAIN_PORTS.lockdownBackend);
    assert.equal(p.linked, false);
    assert.equal(p.root, t.root);
  } finally { t.cleanup(); }
});

test("linked worktree は道から決まる別の口。同じ道ならいつも同じ、別の worktree とは違う", () => {
  const t = tempTree();
  try {
    const a1 = devPorts({ cwd: path.join(t.wtA, "frontend"), env: {} });
    const a2 = devPorts({ cwd: t.wtA, env: {} });
    const b = devPorts({ cwd: t.wtB, env: {} });
    assert.equal(a1.linked, true);
    assert.equal(a1.root, t.wtA);
    assert.deepEqual([a1.frontend, a1.backend], [a2.frontend, a2.backend]);
    assert.notEqual(a1.frontend, b.frontend);
    for (const p of [a1, b]) {
      assert.ok(p.frontend >= 20000 && p.frontend < 30000 && p.frontend % 2 === 0, `frontend ${p.frontend}`);
      assert.equal(p.backend, p.frontend + 1);
      assert.ok(p.lockdownFrontend >= 10000 && p.lockdownFrontend < 20000);
      assert.equal(p.lockdownBackend, p.lockdownFrontend + 1);
      assert.ok(p.backend < 32768, "Linux の一時の口より下");
    }
  } finally { t.cleanup(); }
});

test("環境変数 (VITE_PORT / DESIGNER_MCP_PORT) で上書きできる。数でない値は無視する", () => {
  const t = tempTree();
  try {
    const p = devPorts({ cwd: t.wtA, env: { VITE_PORT: "6000", DESIGNER_MCP_PORT: "6001" } });
    assert.deepEqual([p.frontend, p.backend], [6000, 6001]);
    const q = devPorts({ cwd: t.root, env: { VITE_PORT: "abc", DESIGNER_MCP_PORT: "" } });
    assert.deepEqual([q.frontend, q.backend], [5173, 5179]);
  } finally { t.cleanup(); }
});

test("作業ツリーの外では本体と同じ口 (root は null)", () => {
  assert.equal(findWorkTree("/"), null);
  const p = devPorts({ cwd: "/", env: {} });
  assert.deepEqual([p.frontend, p.backend, p.root], [5173, 5179, null]);
});

test("belongsToTree: 本体の作業ツリーの下でも、下に置いた worktree の中は本体のものではない (npm run kill が止めない)", () => {
  const t = tempTree();
  try {
    const others = nestedWorkTrees(t.root);
    assert.deepEqual(others.sort(), [t.wtA, t.wtB].sort());
    assert.equal(belongsToTree(t.root, path.join(t.root, "backend")), true);
    assert.equal(belongsToTree(t.root, t.root), true);
    assert.equal(belongsToTree(t.root, path.join(t.wtA, "backend")), false);
    assert.equal(belongsToTree(t.root, "/elsewhere"), false);
    // worktree から見ると、自分の中だけが自分のもの
    assert.equal(belongsToTree(t.wtA, path.join(t.wtA, "backend")), true);
    assert.equal(belongsToTree(t.wtA, path.join(t.wtB, "backend")), false);
    assert.equal(belongsToTree(t.wtA, path.join(t.root, "backend")), false);
  } finally { t.cleanup(); }
});
