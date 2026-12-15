/**
 * scripts/lib/dev-ports.mjs — 作業フォルダごとの開発・E2E の待ち受けの口を決める (#1703)
 *
 * - 本体の作業ツリー (`.git` がフォルダ): 今までどおり frontend 5173 / backend 5179 (lockdown の E2E は 5183 / 5189)
 * - linked worktree (`.git` がファイル。harbor のカードの作業フォルダ `.claude/worktrees/…` など):
 *   作業フォルダの道から決まる別の口。frontend = 20000 + 2n、backend = その次 (n は道の hash の 0〜4999)。
 *   lockdown の E2E は 10000 + 2n / その次。どれも Linux の一時の口 (32768〜) より下
 * - 環境変数で上書きできる: frontend は `VITE_PORT`、backend は `DESIGNER_MCP_PORT`
 *
 * 2 つの作業フォルダが同時に E2E を流しても、互いの dev server / backend に繋がらない (playwright は
 * `reuseExistingServer: true` なので、口が同じだと、ほかのフォルダのサーバをそのまま使ってしまう)。
 * `npm run kill` も、この口だけを止める。
 *
 * playwright.config.ts・vite.config.ts・scripts/kill-ports.mjs・scripts/dev/lib/dev-servers.mjs などが読む。
 * git を起動しない (vite / playwright の設定の読み込みのたびに呼ばれるため)。
 */
import fs from "node:fs";
import path from "node:path";

export const MAIN_PORTS = Object.freeze({ frontend: 5173, backend: 5179, lockdownFrontend: 5183, lockdownBackend: 5189 });
const SLOTS = 5000;

/** 文字列の FNV-1a (32 bit)。同じ道からいつも同じ口を出すため */
function fnv1a(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * cwd から上へ `.git` を探し、作業ツリーの根と、linked worktree かどうかを返す。見つからなければ null
 * @returns {{ root: string, linked: boolean } | null}
 */
export function findWorkTree(cwd = process.cwd()) {
  let dir = path.resolve(cwd);
  for (;;) {
    const dotGit = path.join(dir, ".git");
    try {
      const st = fs.statSync(dotGit);
      return { root: dir, linked: st.isFile() };
    } catch {
      // 無ければ上へ
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function envPort(value) {
  if (value === undefined || String(value).trim() === "") return undefined;
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : undefined;
}

/**
 * @param {{ cwd?: string, env?: Record<string, string | undefined> }} [opts]
 * @returns {{ frontend: number, backend: number, lockdownFrontend: number, lockdownBackend: number, root: string | null, linked: boolean }}
 */
export function devPorts({ cwd = process.cwd(), env = process.env } = {}) {
  const tree = findWorkTree(cwd);
  let base = { ...MAIN_PORTS };
  if (tree?.linked) {
    const n = fnv1a(path.resolve(tree.root)) % SLOTS;
    base = { frontend: 20000 + 2 * n, backend: 20001 + 2 * n, lockdownFrontend: 10000 + 2 * n, lockdownBackend: 10001 + 2 * n };
  }
  return {
    ...base,
    frontend: envPort(env.VITE_PORT) ?? base.frontend,
    backend: envPort(env.DESIGNER_MCP_PORT) ?? base.backend,
    root: tree?.root ?? null,
    linked: tree?.linked ?? false,
  };
}

/** target が root の中 (root 自身を含む) か */
export function isUnder(root, target) {
  const relative = path.relative(root, target);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/** 作業フォルダの下に置いた、ほかの作業ツリー (`.git` を持つフォルダ) の根。worktree を置く場所 (`.claude/worktrees`・`.tmp/worktrees`) だけを見る */
export function nestedWorkTrees(root) {
  const found = [];
  for (const rel of [".claude/worktrees", ".tmp/worktrees"]) {
    const dir = path.join(root, rel);
    let names = [];
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (fs.existsSync(path.join(candidate, ".git"))) found.push(candidate);
    }
  }
  return found;
}

/**
 * 作業の場所 cwd が、この作業フォルダ (root) のものか。root の下でも、下に置いたほかの worktree の中なら違う
 * (`npm run kill` が、ほかの回の backend / frontend を止めないため。#1703)
 */
export function belongsToTree(root, cwd, others = nestedWorkTrees(root)) {
  return isUnder(root, cwd) && !others.some((other) => isUnder(other, cwd));
}
