// まとめ役の鍵の置き場の読み書き
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { Stop } from "./_base.mjs";

// まとめ役の鍵 (カード 376・375・docs/handwritten/c376-coordinator-key.md)。読む順:
//   1. 環境の HARBOR_COORDINATOR_KEY か、HARBOR_COORDINATOR_KEY_FILE に書いたファイル (あれば、これだけを使う)
//   2. 決まった置き場 ~/.config/harbor/coordinator-p<プロジェクト>-<会話の ID>.key (0600)。
//      **自分の会話の ID (CLAUDE_CODE_SESSION_ID) が名前に入ったファイルだけ**を読む。別の会話のセッションには、鍵が自動では付かない
// 置き場のファイルは、S8 の「まとめ役の PC に置く」のあと、まとめ役の口が断られたときに CLI が 1 回だけ受け取って書く
export const coordinatorKeyFromEnv = () => !!(process.env.HARBOR_COORDINATOR_KEY || process.env.HARBOR_COORDINATOR_KEY_FILE);
export const coordinatorKeyDir = () => path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "harbor");
// 会話の ID は、ファイルの名前に入れられる字だけ (道を辿らせない)
export const safeConv = (conv) => (typeof conv === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(conv) ? conv : null);
export const coordinatorKeyFile = (projectId, conv) => path.join(coordinatorKeyDir(), `coordinator-p${Number(projectId)}-${safeConv(conv)}.key`);
export function coordinatorKey(conv) {
  if (process.env.HARBOR_COORDINATOR_KEY) return process.env.HARBOR_COORDINATOR_KEY.trim();
  const f = process.env.HARBOR_COORDINATOR_KEY_FILE;
  if (f) {
    try { return fs.readFileSync(f, "utf8").trim() || null; } catch { throw new Stop(2, "HARBOR_COORDINATOR_KEY_FILE のファイルを読めません"); }
  }
  const c = safeConv(conv);
  if (!c) return null;
  let names;
  try { names = fs.readdirSync(coordinatorKeyDir()); } catch { return null; }
  const mine = names.filter((n) => n.startsWith("coordinator-p") && n.endsWith(`-${c}.key`) && /^coordinator-p\d+-/.test(n))
    .map((n) => path.join(coordinatorKeyDir(), n))
    .map((f) => { try { return { f, st: fs.statSync(f) }; } catch { return null; } })
    // 持ち主のほかが読み書きできるファイルは使わない (置き場は 0600 で書く)
    .filter((x) => x && x.st.isFile() && (x.st.mode & 0o077) === 0)
    .sort((a, b) => b.st.mtimeMs - a.st.mtimeMs);
  for (const { f } of mine) {
    try { const k = fs.readFileSync(f, "utf8").trim(); if (k) return k; } catch { /* 次へ */ }
  }
  return null;
}
// 置き場に書く (ディレクトリ 0700・ファイル 0600。書いてから名前を変えるので、途中の中身を読ませない)
export function writeCoordinatorKey(projectId, conv, key) {
  const dir = coordinatorKeyDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(dir, 0o700); } catch { /* 持ち主でなければそのまま */ }
  const f = coordinatorKeyFile(projectId, conv);
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${key}\n`, { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, f);
  return f;
}
