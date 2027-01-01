// 全部の試験で落ちたカードの 2 回目の取り込みで、落ちた試験と直しに関わる試験だけを流すための覚え (課題 #250・docs/handwritten/c1187-again-tests.md)。
// 確かめのコマンドが「harbor-failed: <名前>」を出すプロジェクトだけで働く。出さないプロジェクト・読めないときは、今までどおり全部を流す。
// 選ぶのはプロジェクトの確かめのコマンド。ここは、前に流した版と落ちた名前を覚えて、環境の値で渡すだけ
import fs from "node:fs";
import path from "node:path";
import { mask, cutText } from "./_base.mjs";
import { gitTry } from "./_git.mjs";

const MAX_NAMES = 200;
const NAME = /^[\w./:@+-]{1,300}$/;
const fileOf = (root, number) => {
  const common = gitTry(root, "rev-parse", "--path-format=absolute", "--git-common-dir");
  return common && /^\d+$/.test(String(number)) ? path.join(common, "harbor-verify", `${number}.json`) : null;
};
const linesOf = (log, mark) => { try { return fs.readFileSync(log, "utf8").split("\n").filter((l) => l.startsWith(mark)).map((l) => l.slice(mark.length).trim()); } catch { return []; } };
const countOf = (log) => { const n = Number(linesOf(log, "harbor-tests: ").at(-1)); return Number.isInteger(n) && n > 0 ? n : null; };

/** 前の回の覚え。ブランチが違う・その版がもう無いときは使わない (全部を流す) */
export function readAgain(root, c) {
  try {
    const r = JSON.parse(fs.readFileSync(fileOf(root, c.number), "utf8"));
    const ok = r.branch === c.branch && /^[0-9a-f]{40,64}$/.test(r.sha) && Array.isArray(r.names) && r.names.length > 0 && r.names.every((n) => typeof n === "string" && NAME.test(n));
    return ok && gitTry(root, "cat-file", "-e", `${r.sha}^{commit}`) !== null ? r : null;
  } catch { return null; }
}
export const againEnv = (r) => (r ? { HARBOR_VERIFY_AGAIN: r.names.join(" "), HARBOR_VERIFY_SINCE: r.sha } : {});

/** 確かめが落ちた: 確かめた版と、落ちた名前を覚える。名前が分からなければ消す (次は全部) */
export function saveAgain(root, c, sha, log) {
  const file = fileOf(root, c.number), names = [...new Set(linesOf(log, "harbor-failed: "))];
  if (!file) return;
  if (!sha || !names.length || names.length > MAX_NAMES || !names.every((n) => NAME.test(n))) return dropAgain(root, c);
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify({ branch: c.branch, sha, names, count: countOf(log), at: new Date().toISOString() }) + "\n"); } catch {}
}
export function dropAgain(root, c) { try { fs.rmSync(fileOf(root, c.number), { force: true }); } catch {} }

/** カードの経過に足す文 (「。」から始まる)。2 回目の形で流れたときだけ。前 = 前の回に流れた数 */
export function againNote(r, log) {
  const ran = r && linesOf(log, "harbor-again: ").at(-1);
  if (!ran) return "";
  const n = countOf(log), names = ran.split(" ").filter((x) => x && x !== "step:chk");
  return `。2 回目の確かめ: 落ちた試験と、直しに関わる試験だけを流した (${n ?? "?"} 件${r.count ? `・前の回は ${r.count} 件` : ""})。流したもの: ${cutText(mask(names.join("・")), 500) || "速い点検だけ"}`;
}
