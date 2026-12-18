#!/usr/bin/env node
/**
 * scripts/dev/run-dev.mjs — `npm run backend` / `npm run frontend` の入口 (#1703)
 *
 * この作業フォルダの口 (scripts/lib/dev-ports.mjs) を環境変数に入れてから、各 workspace の `npm run dev` を起動する。
 * 本体の作業ツリーでは今までどおり backend 5179 / frontend 5173。linked worktree (harbor のカードの作業フォルダなど) では
 * 道から決まる別の口になり、本体やほかの worktree の backend / frontend とぶつからない。
 *   - DESIGNER_MCP_PORT: backend が待ち受ける口
 *   - VITE_PORT: frontend の口 (backend は、この口の Origin を許す。backend/src/security/originCheck.ts)
 *   - VITE_DESIGNER_MCP_PORT: 画面が繋ぐ backend の口 (frontend/src/mcp/backendEndpoint.ts)
 * すでに環境変数が入っていれば、そちらを使う。
 * 起動の前に、その口に接続できるか (すでに回が動いていないか) を確かめ、使われていれば、起動せずに案内して終了コード 1 で止まる
 * (二重起動で、backend / Vite が分かりにくく落ちる・Vite が別の口へ逃げて backend とずれるのを防ぐ。Vite は strictPort: true で、口が取れなければ止まる)。
 *
 * 使い方: node scripts/dev/run-dev.mjs backend|frontend
 */
import { spawn } from "node:child_process";
import { devPorts } from "../lib/dev-ports.mjs";
import { guardPort } from "../lib/port-guard.mjs";

const which = process.argv[2];
if (which !== "backend" && which !== "frontend") {
  console.error("使い方: node scripts/dev/run-dev.mjs backend|frontend");
  process.exit(1);
}

const ports = devPorts();
const env = {
  ...process.env,
  DESIGNER_MCP_PORT: String(ports.backend),
  VITE_PORT: String(ports.frontend),
  VITE_DESIGNER_MCP_PORT: process.env.VITE_DESIGNER_MCP_PORT || String(ports.backend),
};
if (ports.linked) {
  console.log(`[run-dev] この作業フォルダ (worktree) の口: frontend ${ports.frontend} / backend ${ports.backend} (scripts/lib/dev-ports.mjs)`);
}

if (!(await guardPort(which, which === "backend" ? ports.backend : ports.frontend))) process.exit(1);

const child = spawn("npm", ["run", "dev", `--workspace=${which}`], { stdio: "inherit", env });
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
