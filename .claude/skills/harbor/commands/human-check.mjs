// harbor.mjs のコマンド (カード HB-771)
//   node harbor.mjs human-check add --title "…" --page "<頁>" --press "<押すもの>" --expect "<出れば良いもの>" [--fail "<できなかったときの一言>"]… [--card HB-753] [--ref <重なりの鍵>] [--global]
//   node harbor.mjs human-check add --file <json>   (まとめて足す。{"checks":[{title,page,press,expect,fail:[…],card,ref}]} か、その配列)
//   窓口・全体が、本物の画面でしか確かめられない所を「あなたに頼む確かめ」として S1 に出す。人が [できた] [できなかった] [もう要らない] を押すと、結果は受け箱 (inbox) に notice で届く。
//   node harbor.mjs human-check withdraw <番号> --reason "<要らなくなった理由>" [--global]   (カード HB-967)
//   自分のプロジェクト (全体は --global で全体の分) の、まだ答えの出ていない確かめだけ。人の「あなたの番」から消え、カードに結び付けた確かめは経過に残る。番号が違えば、開いている確かめの番号と題を並べて断る
//   --global は全体の会話だけ。--fail は 5 つまで (人はこの選択肢から選ぶ。文字は打たせない)。同じ --ref でまだ押されていない確かめがあれば足さない
import fs from "node:fs";
import { Stop, parse, refuse } from "./_base.mjs";
import { needToken, needConv, callOnce, takeWaitingKey } from "./_net.mjs";
import { NOT_COORDINATOR } from "./_scope.mjs";

export const usage = 'human-check add --title "…" --page "<頁>" --press "<押すもの>" --expect "<出れば良いもの>" [--fail "<一言>"]… [--card HB-753] [--ref <鍵>] [--global] | human-check add --file <json> | human-check withdraw <番号> --reason "<理由>" [--global]';

/** --fail は何度でも書ける (parse は同じ名前を 1 つにするので、先に抜く) */
export function splitFail(args) {
  const rest = [], fail = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--fail") {
      if (i + 1 >= args.length) throw new Stop(2, "--fail の値がありません");
      fail.push(args[++i]);
    } else rest.push(args[i]);
  }
  return { rest, fail };
}

export function checksFrom(args) {
  const { rest, fail } = splitFail(args);
  const { pos, opt } = parse(rest, ["title", "page", "press", "expect", "card", "ref", "file"], ["global"]);
  if (pos.length) throw new Stop(2, `使い方: harbor.mjs ${usage}`);
  if (opt.file !== undefined) {
    let j;
    try { j = JSON.parse(fs.readFileSync(String(opt.file), "utf8")); } catch (e) { throw new Stop(2, `--file を読めません: ${e.message}`); }
    const checks = Array.isArray(j) ? j : j?.checks;
    if (!Array.isArray(checks)) throw new Stop(2, "--file は {\"checks\":[…]} か配列の JSON");
    return { checks, global: opt.global === true };
  }
  for (const k of ["title", "page", "press", "expect"]) if (typeof opt[k] !== "string" || !opt[k].trim()) throw new Stop(2, `--${k} が要ります。使い方: harbor.mjs ${usage}`);
  return { checks: [{ title: opt.title, page: opt.page, press: opt.press, expect: opt.expect, fail, ...(opt.card ? { card: opt.card } : {}), ...(opt.ref ? { ref: opt.ref } : {}) }], global: opt.global === true };
}

/** 口を呼ぶ。窓口・全体でない会話の断りは、足すときも取り下げるときも同じ文 */
async function send(route, body, global, what) {
  const conv = needConv(), token = needToken();
  await takeWaitingKey(token, conv);
  const r = await callOnce("POST", route, { conversationId: conv, ...body, ...(global ? { global: true } : {}) }, token);
  if (r.status === 404 && r.data?.code === "404-not-coordinator") throw Object.assign(new Stop(4, r.data?.reason ? `${what}: ${r.data.message}。${NOT_COORDINATOR}` : `${what}: ${NOT_COORDINATOR}`), { fatal: true });
  return r;
}

async function withdraw(args) {
  const { pos, opt } = parse(args, ["reason"], ["global"]);
  const id = String(pos[0] ?? "").replace(/^#/, "");
  if (pos.length !== 1 || !/^\d{1,9}$/.test(id) || typeof opt.reason !== "string" || !opt.reason.trim()) throw new Stop(2, `番号と --reason が要ります。使い方: harbor.mjs ${usage}`);
  const what = "確かめを取り下げられません";
  const r = await send(`/api/agent/human-checks/${id}/withdraw`, { reason: opt.reason }, opt.global === true, what);
  if ((r.status === 404 || r.status === 409) && r.data?.message) throw new Stop(4, `${what}: ${r.data.message}`);
  if (r.status !== 200) throw refuse(r.status, what, r.data);
  console.log(`harbor: 確かめ #${r.data.id}「${r.data.title}」を取り下げました。人の「あなたの番」から消えます`);
}

export async function cmdHumanCheck(args) {
  if (args[0] === "withdraw") return withdraw(args.slice(1));
  if (args[0] !== "add") throw new Stop(2, `使い方: harbor.mjs ${usage}`);
  const { checks, global } = checksFrom(args.slice(1));
  const r = await send("/api/agent/human-checks", { checks }, global, "確かめを足せません");
  if (r.status === 404 && r.data?.code === "404-no-card") throw new Stop(4, `確かめを足せません: ${r.data.message}`);
  if (r.status !== 201) throw refuse(r.status, "確かめを足せません", r.data);
  console.log(`harbor: あなたに頼む確かめを ${r.data.ids.length} 件、S1 に足しました (#${r.data.ids.join(", #") || "—"})${r.data.skipped ? `。同じ鍵でまだ押されていない ${r.data.skipped} 件は足していません` : ""}。結果は inbox に届きます`);
}
