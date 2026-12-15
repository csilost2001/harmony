// git を呼ぶ
import { execFileSync } from "node:child_process";

export function gitIn(dir, ...a) {
  return execFileSync("git", ["-C", dir, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 16 * 1024 * 1024 }).trim();
}
export const gitTry = (dir, ...a) => { try { return gitIn(dir, ...a); } catch { return null; } };
