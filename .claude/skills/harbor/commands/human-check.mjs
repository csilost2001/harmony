// harbor.mjs のコマンド (カード HB-771)
//   node harbor.mjs human-check add --title "…" --page "<頁>" --press "<押すもの>" --expect "<出れば良いもの>" [--fail "<できなかったときの一言>"]… [--card HB-753] [--ref <重なりの鍵>] [--global]
//   node harbor.mjs human-check add --file <json>   (まとめて足す。{"checks":[{title,page,press,expect,fail:[…],card,ref}]} か、その配列)
//   窓口・全体が、本物の画面でしか確かめられない所を「あなたに頼む確かめ」として S1 に出す。人が [できた] [できなかった] を押すと、結果は受け箱 (inbox) に notice で届く。
//   --global は全体の会話だけ。--fail は 5 つまで (人はこの選択肢から選ぶ。文字は打たせない)。同じ --ref でまだ押されていない確かめがあれば足さない
import fs from "node:fs";
import { Stop, parse, refuse } from "./_base.mjs";
import { needToken, needConv, callOnce, takeWaitingKey } from "./_net.mjs";
import { NOT_COORDINATOR } from "./_scope.mjs";

export const usage = 'human-check add --title "…" --page "<頁>" --press "<押すもの>" --expect "<出れば良いもの>" [--fail "<一言>"]… [--card HB-753] [--ref <鍵>] [--global] | human-check add --file <json>';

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

export async function cmdHumanCheck(args) {
  if (args[0] !== "add") throw new Stop(2, `使い方: harbor.mjs ${usage}`);
  const { checks, global } = checksFrom(args.slice(1));
  const conv = needConv(), token = needToken();
  await takeWaitingKey(token, conv);
  const r = await callOnce("POST", "/api/agent/human-checks", { conversationId: conv, checks, ...(global ? { global: true } : {}) }, token);
  if (r.status === 404 && r.data?.code === "404-not-coordinator") throw Object.assign(new Stop(4, r.data?.reason ? `確かめを足せません: ${r.data.message}。${NOT_COORDINATOR}` : `確かめを足せません: ${NOT_COORDINATOR}`), { fatal: true });
  if (r.status === 404 && r.data?.code === "404-no-card") throw new Stop(4, `確かめを足せません: ${r.data.message}`);
  if (r.status !== 201) throw refuse(r.status, "確かめを足せません", r.data);
  console.log(`harbor: あなたに頼む確かめを ${r.data.ids.length} 件、S1 に足しました (#${r.data.ids.join(", #") || "—"})${r.data.skipped ? `。同じ鍵でまだ押されていない ${r.data.skipped} 件は足していません` : ""}。結果は inbox に届きます`);
}
