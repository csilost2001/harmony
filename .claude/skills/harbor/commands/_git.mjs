// git を呼ぶ
import { execFileSync, spawnSync } from "node:child_process";

export function gitIn(dir, ...a) {
  return execFileSync("git", ["-C", dir, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 16 * 1024 * 1024 }).trim();
}
export const gitTry = (dir, ...a) => { try { return gitIn(dir, ...a); } catch { return null; } };

// 失敗しても投げず、出力をそのまま返す (時間の上限・標準入力つき)。origin と話すときに使う: 入力を待って止まらず、文は英語にそろえる (カード HB-1031)
export function gitRun(dir, args, { timeout = 30_000, input, maxBuffer = 8 * 1024 * 1024, env: more = {} } = {}) {
  const env = { ...process.env, LC_ALL: "C", GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", ...more };
  const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", timeout, input: input ?? "", maxBuffer, env });
  return { ok: r.status === 0 && !r.error, late: r.error?.code === "ETIMEDOUT", out: r.stdout ?? "", err: r.stderr ?? "" };
}
