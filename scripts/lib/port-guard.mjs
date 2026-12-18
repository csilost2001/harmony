/**
 * scripts/lib/port-guard.mjs — 開発サーバの二重起動を防ぐ (#1557 の 95)
 *
 * `npm run backend` / `npm run frontend` (scripts/dev/run-dev.mjs) が、起動の前に、その口が使われているかを確かめる。
 * 確かめ方は「その口に接続できるか」だけ (ほかのプロセスは止めない・探さない)。Windows・WSL・開発コンテナで同じに動くよう、
 * lsof / netstat は使わず、node の net で loopback (IPv4・IPv6) へ繋ぐ。
 */
import net from "node:net";

const HOSTS = ["127.0.0.1", "::1"];

/** host:port に接続できるか (できた = 誰かが待ち受けている)。繋がらない・使えない宛先・時間切れは「空き」 */
function canConnect(port, host, timeoutMs) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    const done = (ok) => { socket.destroy(); resolve(ok); };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

/** 口が使われているか (IPv4 / IPv6 の loopback のどちらかに繋がれば、使われている) */
export async function isPortInUse(port, { hosts = HOSTS, timeoutMs = 1000 } = {}) {
  const results = await Promise.all(hosts.map((h) => canConnect(port, h, timeoutMs)));
  return results.some(Boolean);
}

/** 使われていたときの、日本語の案内 */
export function busyPortMessage(which, port) {
  const envName = which === "backend" ? "DESIGNER_MCP_PORT" : "VITE_PORT";
  const label = which === "backend" ? "backend" : "frontend";
  return [
    `[run-dev] ${label} の口 ${port} は、すでに使われています (別の ${label} が動いている可能性があります)。二重には起動しません。`,
    "  - 同じ作業フォルダで動いている回を止めるなら: npm run kill (この作業フォルダの口と、この作業フォルダの中のプロセスだけを止めます)",
    `  - 口を変えて起動するなら: 環境の値 ${envName} で指定します (例: ${envName}=${port + 10} npm run ${label})`,
    ...(which === "frontend" ? ["    frontend の口を変えたときは、backend も同じ VITE_PORT を付けて起動してください (backend は、その口の Origin を許します)。"] : []),
  ].join("\n");
}

/** 起動の前の確かめ。使われていれば案内を出して false (呼び出し側は起動せずに止める) */
export async function guardPort(which, port, { log = console.error, probe = isPortInUse } = {}) {
  if (!(await probe(port))) return true;
  log(busyPortMessage(which, port));
  return false;
}
