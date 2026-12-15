/**
 * scripts/kill-ports.mjs
 *
 * この作業フォルダの frontend / backend の口を占有しているプロセスを強制終了する。
 * `npm run kill` (両方)、または `npm run restart:backend` / `npm run restart:frontend`
 * (片方のみ、#1400) の前置ステップとして使用。
 *
 * 口は作業フォルダごとに決まる (#1703、scripts/lib/dev-ports.mjs)。本体の作業ツリーは 5173 / 5179、
 * linked worktree (harbor のカードの作業フォルダ `.claude/worktrees/…` など) は道から決まる別の口。
 *
 * 使い方:
 *   node scripts/kill-ports.mjs                  # この作業フォルダの frontend と backend の口
 *   node scripts/kill-ports.mjs --only backend   # backend の口だけ (backend 再起動用)
 *   node scripts/kill-ports.mjs --only frontend  # frontend の口だけ (frontend 再起動用)
 *   node scripts/kill-ports.mjs --port 5179      # 口を直に指定
 *
 * 止めるのは、その口で待ち受けている (LISTEN) プロセスだけ。口に接続しているだけの
 * プロセス (MCP で backend につないだ Claude Code・ブラウザなど) は止めない。
 * 待ち受けていても、作業の場所 (cwd) がこの作業フォルダの外のものは止めずに知らせる
 * (同じ PC の別の複製・ほかの worktree の backend を巻き込まない)。本体の作業ツリーの下に置いた
 * worktree (`.claude/worktrees/…`・`.tmp/worktrees/…`) の中も「外」として扱う (ほかの回の E2E を止めない)。
 */

import { execSync } from "node:child_process";
import { readlinkSync } from "node:fs";
import { belongsToTree, devPorts, nestedWorkTrees } from "./lib/dev-ports.mjs";

const DEV = devPorts();

function parsePorts() {
  const argv = process.argv.slice(2);
  const only = argv.indexOf("--only");
  if (only !== -1) {
    const which = argv[only + 1];
    if (which === "backend") return [DEV.backend];
    if (which === "frontend") return [DEV.frontend];
    console.error(`\x1b[31m[kill-ports]\x1b[0m 無効な --only 値: ${which} (backend か frontend)`);
    process.exit(1);
  }
  const idx = argv.findIndex((a) => a === "--port");
  if (idx === -1) return [DEV.frontend, DEV.backend];
  const value = argv[idx + 1];
  const port = Number(value);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    console.error(`\x1b[31m[kill-ports]\x1b[0m 無効な --port 値: ${value}`);
    process.exit(1);
  }
  return [port];
}

const PORTS = parsePorts();
// この作業フォルダの根 (本体の作業ツリー、または linked worktree)。見つからなければ cwd
const treeRoot = DEV.root ?? process.cwd();

const otherTrees = nestedWorkTrees(treeRoot);

function execText(command) {
  try {
    return execSync(command, { encoding: "utf8" });
  } catch {
    return "";
  }
}

function readProcessTable() {
  return execText("ps -eo pid=,ppid=,command=")
    .split("\n")
    .map((line) => {
      const match = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/);
      if (!match) return null;
      return {
        pid: Number(match[1]),
        ppid: Number(match[2]),
        command: match[3],
      };
    })
    .filter(Boolean);
}

/** プロセスの作業の場所が、この作業フォルダの中か (下に置いたほかの worktree の中は除く) */
function cwdIsUnderRepo(pid) {
  try {
    return belongsToTree(treeRoot, readlinkSync(`/proc/${pid}/cwd`), otherTrees);
  } catch {
    return false;
  }
}

// 自分と、自分を呼んだ親たち (npm・シェル)。シェルのコマンド文に "tsx watch src/index.ts" が入っていても、呼び出し元を止めない
const selfPids = (() => {
  const parents = new Map(readProcessTable().map((p) => [p.pid, p.ppid]));
  const pids = new Set([process.pid]);
  let pid = process.ppid;
  while (pid && pid > 1 && !pids.has(pid)) {
    pids.add(pid);
    pid = parents.get(pid);
  }
  return pids;
})();

function descendantsOf(seedPids, processes) {
  const all = new Set(seedPids);
  let changed = true;
  while (changed) {
    changed = false;
    for (const proc of processes) {
      if (!all.has(proc.pid) && all.has(proc.ppid)) {
        all.add(proc.pid);
        changed = true;
      }
    }
  }
  return all;
}

function collectBackendProcessPids() {
  const processes = readProcessTable();
  const seedPids = new Set();

  for (const proc of processes) {
    if (selfPids.has(proc.pid)) continue;
    if (!cwdIsUnderRepo(proc.pid)) continue;
    if (proc.command.includes("tsx watch src/index.ts") || proc.command.includes("codex app-server")) {
      seedPids.add(proc.pid);
    }
  }

  return [...descendantsOf(seedPids, processes)].filter((pid) => !selfPids.has(pid));
}

let skippedOutside = false;

function collectPortPids(port) {
  // -sTCP:LISTEN: 待ち受けだけ。付けないと、接続しているだけのプロセスまで拾う
  const listening = execText(`lsof -nP -ti tcp:${port} -sTCP:LISTEN`)
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((pid) => Number(pid))
    .filter((pid) => Number.isInteger(pid) && !selfPids.has(pid));
  const outside = listening.filter((pid) => !cwdIsUnderRepo(pid));
  if (outside.length > 0) {
    skippedOutside = true;
    const commands = new Map(readProcessTable().map((p) => [p.pid, p.command]));
    for (const pid of outside) {
      console.log(`\x1b[33m[kill-ports]\x1b[0m Port ${port} は、この作業フォルダの外のプロセスが使っているので止めません (PID ${pid}: ${commands.get(pid) ?? "?"})`);
    }
  }
  return listening.filter((pid) => !outside.includes(pid));
}

function killPids(pidList, label) {
  const unique = [...new Set(pidList)].filter(Boolean);
  if (unique.length === 0) return false;

  try {
    execSync(`kill ${unique.join(" ")}`, { stdio: "ignore" });
  } catch {
    // すでに終了済みの PID が混ざることがあるため次の確認で吸収する
  }

  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);

  const remaining = unique.filter((pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  });

  if (remaining.length > 0) {
    try {
      execSync(`kill -9 ${remaining.join(" ")}`, { stdio: "ignore" });
    } catch {
      // best effort
    }
  }

  console.log(`\x1b[33m[kill-ports]\x1b[0m ${label} を終了しました (PID: ${unique.join(", ")})`);
  return true;
}

let killed = false;

for (const port of PORTS) {
  const portPids = collectPortPids(port);
  if (killPids(portPids, `Port ${port} のプロセス`)) {
    killed = true;
  }
}

// backend が TypeScript error 等で listen 前に壊れている場合、backend の口は空でも
// tsx watch / codex app-server だけが残ることがある。restart:backend が確実に
// 復旧できるよう、backend kill 時は関連プロセスも掃除する (この作業フォルダの中のものだけ)。
if (PORTS.includes(DEV.backend)) {
  const backendPids = collectBackendProcessPids();
  if (killPids(backendPids, "backend 関連プロセス")) {
    killed = true;
  }
}

if (!killed && !skippedOutside) {
  console.log(`\x1b[32m[kill-ports]\x1b[0m ${PORTS.join(" / ")} は使用中ではありません`);
}
