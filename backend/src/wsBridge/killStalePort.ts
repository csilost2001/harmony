/**
 * Port を占有している古い backend プロセスを強制終了するユーティリティ (#846)。
 * #1144 Phase-2: wsBridge.ts から責務分離。
 *
 * WSL2 / Linux / macOS / Windows 全対応。
 */
import { execSync } from "child_process";
import { platform } from "node:os";
import { logWarn } from "../serverLog.js";

/** ポートを占有している古い backend プロセスを強制終了 (#846: WSL2/Linux/macOS 対応)。開発のときだけ。止めたら true */
export function killStaleProcessOnPort(port: number): boolean {
  // 配布 image・本番では何も止めない。古い自分が残ることは無く (コンテナごと入れ替わる)、ネットワークを共有する構成では、
  // となりのコンテナのプロセスが同じ口を使っていることがある。口が使われていれば、起動の失敗として知らせる
  if (process.env.NODE_ENV === "production") return false;
  return platform() === "win32"
    ? killStaleProcessOnPortWin32(port)
    : killStaleProcessOnPortPosix(port);
}

/** Windows 経路: netstat + taskkill */
function killStaleProcessOnPortWin32(port: number): boolean {
  try {
    const output = execSync(`netstat -ano -p tcp`, { encoding: "utf8", windowsHide: true });
    const lines = output.split(/\r?\n/);
    const ownPid = process.pid;
    const pids = new Set<number>();

    for (const line of lines) {
      if (!/LISTENING/.test(line)) continue;
      // 127.0.0.1 / 0.0.0.0 / [::] いずれの bind でも検出 (#302 対応で HTTP サーバは既定 0.0.0.0 bind。HARMONY_LISTEN_HOST で 127.0.0.1 / ::1 にもなる)
      const match = line.match(/(?:127\.0\.0\.1|0\.0\.0\.0|\[::\]|\[::1\]):(\d+)\s+\S+\s+LISTENING\s+(\d+)/);
      if (!match) continue;
      if (parseInt(match[1], 10) !== port) continue;
      const pid = parseInt(match[2], 10);
      if (pid !== ownPid) pids.add(pid);
    }

    if (pids.size === 0) return false;

    for (const pid of pids) {
      console.error(`[WsBridge] Killing stale process PID=${pid} on port ${port}`);
      try {
        execSync(`taskkill /F /PID ${pid}`, { windowsHide: true, stdio: "ignore" });
      } catch (e) {
        console.error(`[WsBridge] Failed to kill PID=${pid}:`, e);
      }
    }
    return true;
  } catch (e) {
    console.error("[WsBridge] killStaleProcessOnPort error:", e);
    return false;
  }
}

/**
 * `lsof -t` の返り (1 行に 1 つの番号) を読む。番号だけでない行が 1 つでもあれば null (信用しない)。
 * 簡易版の lsof (配布 image の alpine に入っている busybox) は、口の指定も -t も無視して、動いている全部のプロセスの開いている
 * ファイルを「番号・実行ファイル・道」の行で返す。数字だけを拾うと、口と関係の無いプロセスを止めてしまう
 */
export function parseLsofPids(output: string): number[] | null {
  const lines = output.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.some((l) => !/^\d+$/.test(l))) return null;
  return [...new Set(lines.map(Number))].filter((n) => n > 1);
}

/** 起動の命令が Harmony の backend のものか (`tsx watch src/index.ts`・`node … backend/dist/index.js` など) */
export function looksLikeBackend(command: string): boolean {
  return /(?:^|[\s/])(?:backend\/)?(?:src\/index\.ts|dist\/index\.js)(?=\s|$)/.test(command);
}

/** そのプロセスの起動の命令 (分からなければ null) */
function commandOf(pid: number): string | null {
  try {
    return execSync(`ps -o args= -p ${pid}`, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch { return null; }
}

/** POSIX 経路 (Linux / macOS / WSL2): lsof + kill -9。Harmony の backend と確かめられた相手だけを止める */
function killStaleProcessOnPortPosix(port: number): boolean {
  // -sTCP:LISTEN は重要: これが無いと当該 port に接続中のクライアント PID も返り、
  // 無関係なプロセス (例: HTTP MCP client) を巻き添えで kill してしまう。
  let output: string;
  try {
    output = execSync(`lsof -ti tcp:${port} -sTCP:LISTEN`, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch (e) {
    // execSync は shell 経由のため lsof 未導入は shell exit status 127、
    // 該当プロセス無しは lsof 自身が exit 1。前者のみ warn で可視化する。
    const status = (e as { status?: number }).status;
    if (status === 127) {
      console.warn(`[WsBridge] lsof not found; stale process kill on port ${port} skipped`);
    }
    return false;
  }

  const found = parseLsofPids(output);
  if (found === null) {
    logWarn("ws-bridge", "この環境の lsof は口の指定に対応していないため、古いプロセスを探しません", { port });
    return false;
  }

  let killed = false;
  for (const pid of found) {
    if (pid === process.pid) continue;
    const command = commandOf(pid);
    if (!command || !looksLikeBackend(command)) {
      logWarn("ws-bridge", "口を、Harmony の backend でないプロセスが使っています。止めません", { port, pid, command: command?.slice(0, 120) });
      continue;
    }
    console.error(`[WsBridge] Killing stale process PID=${pid} on port ${port}`);
    try {
      execSync(`kill -9 ${pid}`, { stdio: "ignore" });
      killed = true;
    } catch (e) {
      console.error(`[WsBridge] Failed to kill PID=${pid}:`, e);
    }
  }
  return killed;
}
