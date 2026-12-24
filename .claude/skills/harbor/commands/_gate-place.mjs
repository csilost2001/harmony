// この会話の場所に入っている門番 (PreToolUse のフック) を見つけ、承認の使い方を、聞く前に 1 通りに決める (カード HB-1097)。
//   門番がその命令を止める → 承認のあと、門番が自分で harbor に確かめて通す (同じ命令をそのまま 1 回打つ)
//   門番が無い・門番がその命令を止めない → approval use で使う
//   押しても使えないと分かる形 → 利用者に出す前に断り、通る形を出す
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { gitTry } from "./_git.mjs";
import { Stop } from "./_base.mjs";

const COPY = /\.claude\/(?:hooks\/[\w.-]*gate[\w.-]*\.mjs|harbor-gate\/gate\.mjs)/;
export const ASK_FORM = 'report ask --approve --scope "<何を・どこに>" --command "<これから打つ命令 1 つの全文>" --question "<なぜ要るか>" --change "…" --benefit "…" --risk "…" --undo "…"';

// フックの設定と門番の写しを探す所: 会話を開いたフォルダ・今の作業場所・元のリポジトリ (worktree の会話にも、元のフォルダの設定が効く)
function roots() {
  const cwd = process.cwd(), common = gitTry(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir");
  return [...new Set([process.env.CLAUDE_PROJECT_DIR, gitTry(cwd, "rev-parse", "--show-toplevel") ?? cwd, common && path.basename(common) === ".git" ? path.dirname(common) : null].filter(Boolean).map((d) => path.resolve(d)))];
}

/** 入っている門番の並び { manager, file (写し。見つからなければ null) }。無ければ空 */
export function gatesHere(places = roots()) {
  const found = new Map();
  for (const root of places) for (const name of ["settings.json", "settings.local.json"]) {
    let json; try { json = JSON.parse(fs.readFileSync(path.join(root, ".claude", name), "utf8")); } catch { continue; }
    for (const h of (Array.isArray(json?.hooks?.PreToolUse) ? json.hooks.PreToolUse : []).flatMap((m) => m?.hooks ?? [])) {
      const rel = COPY.exec(String(h?.command ?? ""))?.[0];
      if (!rel || found.has(rel)) continue;
      found.set(rel, { manager: /\bHARBOR_GATE_PROFILE=manager\b/.test(h.command), file: places.map((d) => path.join(d, rel)).find((f) => fs.existsSync(f)) ?? null });
    }
  }
  return [...found.values()];
}

/** この場所の門番に当てて、門番が自分で使う承認なら true・approval use で使うなら false。押しても使えない形なら断る */
export async function decideByGate(command) {
  const gates = gatesHere();
  if (!gates.length) return false;
  if (command === undefined) throw new Stop(2, `このフォルダには門番があります。命令の全文が無い承認は、押されても門番が通せないので、出しませんでした。これから打つ命令 1 つの全文を --command に付けて聞き直してください: ${ASK_FORM}`);
  let byGate = false;
  for (const g of gates) {
    if (!g.file) throw new Stop(2, "門番の写しが見つからず、命令を通せません。承認を聞いても使えないので、出しませんでした。全体に tools/gate/deploy.mjs deploy を頼んでください (report blocked で知らせる)");
    const gate = await load(g);
    const why = gate.judge({ tool_name: "Bash", tool_input: { command }, cwd: process.cwd() });
    if (!why) continue;
    if (why === gate.SELF_WHY) throw new Stop(2, "門番の設定・許しのファイルに触れる命令は、承認されても門番が通しません。出しませんでした。その部分を外した命令にするか、report blocked で知らせてください");
    if (g.manager && gate.RUN_APPROVAL !== true) throw new Stop(2, "このフォルダの門番の写しが古く、担当の承認を使えません。押されても使えないので、出しませんでした。全体に tools/gate/deploy.mjs deploy を頼んでください (report blocked で知らせる)");
    if (g.manager && !process.env.HARBOR_RUN_KEY) throw new Stop(2, "この会話に回の鍵 (HARBOR_RUN_KEY) が無いので、門番が承認を確かめられません。押されても使えないので、出しませんでした。report blocked で知らせてください");
    byGate = true;
  }
  return byGate;
}

// 門番の型 (HARBOR_GATE_PROFILE) は読み込むときに決まるので、フックと同じ値にしてから読む
async function load({ manager, file }) {
  const before = process.env.HARBOR_GATE_PROFILE;
  if (manager) process.env.HARBOR_GATE_PROFILE = "manager"; else delete process.env.HARBOR_GATE_PROFILE;
  try {
    const gate = await import(pathToFileURL(file).href);
    if (typeof gate.judge !== "function") throw new Error("judge が無い");
    return gate;
  } catch (e) {
    throw new Stop(2, `門番の写しが読めません (${String(e?.message ?? e).slice(0, 120)})。承認を聞いても使えないので、出しませんでした。全体に tools/gate/deploy.mjs deploy を頼んでください (report blocked で知らせる)`);
  } finally {
    if (before === undefined) delete process.env.HARBOR_GATE_PROFILE; else process.env.HARBOR_GATE_PROFILE = before;
  }
}
