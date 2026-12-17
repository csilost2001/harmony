// harbor.mjs のコマンド (カード HB-776)
//   node harbor.mjs flake-result --result ok|ng [--commit <sha>] [--seconds <n>] [--count <落ちた件数>] [--failed <名前を改行で区切った文字列>] [--flaky <揺れた試験の名前を改行で区切った文字列>]
//       全体の会話か harbor の窓口の会話。定期の全部の流しの結果を送る (S1 の「常駐の状態」に出る。tools/orch/flake-run.sh の終わりが呼ぶ)
//   node harbor.mjs flake-result --card HB-772
//       最後の結果に、窓口が起こした直しのカードを結び付ける
import { Stop, refuse, parse } from "./_base.mjs";
import { needToken, needConv, callOnce } from "./_net.mjs";

export const usage = "flake-result (--result ok|ng [--commit <sha>] [--seconds <n>] [--count <落ちた件数>] [--failed <試験の名前を改行で区切る>] [--flaky <揺れた (2 回目で通った) 試験の名前を改行で区切る>] | --card <HB-番号>)";

export async function cmdFlakeResult(args) {
  const { pos, opt } = parse(args, ["result", "commit", "seconds", "card", "failed", "count", "flaky"]);
  if (pos.length || (!opt.result && !opt.card) || (opt.result && opt.card)) throw new Stop(2, `使い方: harbor.mjs ${usage}`);
  const body = { conversationId: needConv() };
  if (opt.card) body.card = String(opt.card).toUpperCase();
  else {
    if (opt.result !== "ok" && opt.result !== "ng") throw new Stop(2, "--result は ok か ng");
    body.result = opt.result;
    if (opt.commit) body.commit = opt.commit;
    if (opt.seconds !== undefined) { if (!/^\d+$/.test(opt.seconds)) throw new Stop(2, "--seconds は整数"); body.seconds = Number(opt.seconds); }
    if (opt.count !== undefined) { if (!/^\d+$/.test(opt.count)) throw new Stop(2, "--count は整数"); body.count = Number(opt.count); }
    body.failed = String(opt.failed ?? "").split("\n").map((x) => x.trim()).filter(Boolean).slice(0, 200);
    body.flaky = String(opt.flaky ?? "").split("\n").map((x) => x.trim()).filter(Boolean).slice(0, 50);
  }
  const r = await callOnce("POST", "/api/agent/flake-result", body, needToken());
  if (r.status === 404 && r.data?.code === "404-not-coordinator") throw new Stop(4, "送れません: この会話は、全体の会話でも harbor の窓口の会話でもありません");
  if (r.status !== 200) throw refuse(r.status, "流しの結果を送れません", r.data);
  console.log(opt.card ? `harbor: 流しの結果に ${body.card} を結び付けました` : "harbor: 流しの結果を送りました");
}
