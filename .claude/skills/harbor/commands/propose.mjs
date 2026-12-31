// harbor.mjs のコマンド
//   node harbor.mjs propose --title T --body B --acceptance A --kind K     作業中に見つけた別の作業を起票する (起票の係の相談では、下書きを作る)
//       [--role R] [--priority N] [--touches a,b] [--depends 81,D1] [--requirements REQ-3,REQ-5] [--model M] [--effort E] [--extra T] [--reason T] [--project 名] [--issue-number N]
//       --issue-number は作るカードの GitHub の課題の番号 (作業の印だけ。無い・閉じた・PR・同じ課題の 2 枚目は断る。設定「カードに課題を必ず付ける」が入で番号が無ければ、カードは起票に置かれ窓口に知らせが行く・HB-993)
//       [--overlap "影響範囲の見込み #12 …" (何度でも)] [--source 番号|HB-番号] [--urgent 理由]   (この 3 つは起票の係だけ)
//   node harbor.mjs propose --update D<n> [項目…]                           下書きを直す (起票の係だけ)
//   node harbor.mjs propose --dest work|answer|here                        頼みの行き先を記録する (「頼む」を受けた会話だけ)
//   node harbor.mjs propose --issue                                        頼みの元の GitHub の課題を読み直す (外の人の文なので、整えて「> 」を付けて出す)
//   node harbor.mjs propose --list                                         下書き (起票の係) か、自分のカードから起票したカードを読む
import { pileText, Stop, mask, parse, refuse, list, number, cardArg, refOf } from "./_base.mjs";
import { needToken, needConv, call } from "./_net.mjs";

const PROPOSE_OPTS = ["title", "body", "acceptance", "kind", "role", "priority", "touches", "depends", "model", "effort", "extra", "reason", "source", "urgent", "project", "requirements", "update", "dest", "issue-number"];

const DESTS = Object.assign(Object.create(null), { work: "作業にする", answer: "答えるだけ", here: "この会話のまま直す" });

// 引数 → 窓口の本文。指定した項目だけを入れる。文は送る前に秘密らしい行を伏せる (影響範囲の見込みは道なので伏せず、窓口の検査に任せる)
function proposeFields(opt, overlap) {
  const f = {};
  for (const k of ["title", "kind", "role", "model", "effort", "project"]) if (opt[k] !== undefined) f[k] = opt[k];
  for (const k of ["body", "acceptance", "extra", "reason", "urgent"]) if (opt[k] !== undefined) f[k] = mask(opt[k]);
  if (opt.touches !== undefined) f.touches = list(opt.touches).join("\n");
  if (opt.depends !== undefined) f.depends = list(opt.depends);
  if (opt.requirements !== undefined) f.requirements = list(opt.requirements).join(",");
  if (opt.priority !== undefined) f.priority = number(opt.priority, "--priority");
  if (opt["issue-number"] !== undefined) f.issue = number(opt["issue-number"], "--issue-number");
  if (opt.source !== undefined) f.source = cardArg(opt.source, "--source").n;
  if (overlap.length) f.overlap = mask(overlap.join("\n"));
  return f;
}

function printDrafts(items) {
  if (!items.length) return console.log("harbor: まだありません");
  const labels = [["project", "プロジェクト"], ["kind", "種類"], ["role", "役"], ["priority", "優先度"], ["touches", "影響範囲の見込み"], ["depends", "依存"], ["requirements", "要件"], ["model", "モデル"], ["effort", "思考の深さ"], ["source", "元のカード"], ["urgent", "急ぐ"], ["overlap", "重なり"], ["reason", "理由"], ["extra", "追加の頼み"], ["humanEdited", "人が直した項目"]];
  const state = { Open: "開いている", Created: "カードにした", Discarded: "捨てた" };
  for (const d of items) {
    // 作業の印: 起票したカード (番号・題・状態だけ)
    if (!/^D[0-9]+$/.test(d.ref)) { console.log(`${d.ref} ${d.title} (${d.state})`); continue; }
    const lines = [`## ${d.ref} ${d.title} (${state[d.state] || d.state}${d.cardNumber ? ` ${d.cardRef ?? d.cardNumber}` : ""})`];
    for (const [k, label] of labels) {
      const v = Array.isArray(d[k]) ? d[k].join(", ") : d[k];
      if (v !== null && v !== undefined && v !== "") lines.push(`- ${label}: ${String(v).replace(/\n/g, " / ")}`);
    }
    lines.push("### 本文", d.body, "### 終わりの条件", d.acceptance, "");
    console.log(lines.join("\n"));
  }
}

export async function cmdPropose(args) {
  // propose の --issue は頼みの元の課題を読む命令。番号を付けて打ったら、作るカードの課題の番号 --issue-number を案内して断る (HB-993)
  const issueAt = args.findIndex((a) => a === "--issue" || a.startsWith("--issue="));
  if (issueAt >= 0) {
    const v = args[issueAt].startsWith("--issue=") ? args[issueAt].slice("--issue=".length) : args[issueAt + 1];
    if (v !== undefined && /^#?[0-9]+$/.test(v)) throw new Stop(2, `propose の --issue は、頼みの元の課題を読む命令です (番号は付けません)。作るカードに GitHub の課題の番号を付けるときは --issue-number ${v.replace(/^#/, "")} を使ってください (card new・card edit は --issue のままです)`);
  }
  // --overlap は何度でも並べられる (parse は最後の 1 つだけを持つので、先に抜き出す)
  const overlap = [], rest = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] !== "--overlap") { rest.push(args[i]); continue; }
    if (i + 1 >= args.length) throw new Stop(2, "--overlap の値がありません");
    overlap.push(args[++i]);
  }
  const { pos, opt } = parse(rest, PROPOSE_OPTS, ["list", "issue"]);
  if (pos.length) throw new Stop(2, `知らない引数です: ${pos[0]}`);

  if (opt.list) {
    if (Object.keys(opt).length > 1 || overlap.length) throw new Stop(2, "--list は、ほかの引数と一緒に使えません");
    const conv = needConv(), token = needToken();
    const r = await call("GET", `/api/agent/propose?conversationId=${encodeURIComponent(conv)}`, undefined, token);
    if (r.status !== 200) throw refuse(r.status, "読めません", r.data);
    return printDrafts(r.data);
  }

  if (opt.issue) {
    if (Object.keys(opt).length > 1 || overlap.length) throw new Stop(2, "--issue は、ほかの引数と一緒に使えません (読めるのは、自分の頼みの元の課題だけです)");
    const conv = needConv(), token = needToken();
    const r = await call("GET", `/api/agent/ask-issue?conversationId=${encodeURIComponent(conv)}`, undefined, token);
    if (r.status !== 200) throw refuse(r.status, "課題を読めません", r.data);
    return console.log(r.data.text);
  }

  if (opt.dest !== undefined) {
    if (Object.keys(opt).length > 1 || overlap.length) throw new Stop(2, "--dest は、ほかの引数と一緒に使えません");
    if (!(opt.dest in DESTS)) throw new Stop(2, "--dest は work (作業にする)・answer (答えるだけ)・here (この会話のまま直す) のどれかです");
    const conv = needConv(), token = needToken();
    const r = await call("POST", "/api/agent/ask-dest", { conversationId: conv, dest: opt.dest }, token);
    if (r.status !== 200) throw refuse(r.status, "行き先を記録できません", r.data);
    if (r.data?.by === "human") return console.log(`harbor: 行き先は、人が「${DESTS[r.data.dest]}」に決めています。それに従ってください`);
    return console.log(`harbor: 行き先を「${DESTS[opt.dest]}」と記録しました (人が変えることがあります)`);
  }

  if (opt.update !== undefined) {
    const m = /^[Dd]?([0-9]{1,6})$/.exec(opt.update);
    if (!m) throw new Stop(2, "--update は下書きの番号です (例 D3)");
    if (opt.project !== undefined) throw new Stop(2, "--project は --update で変えられません (出し直してください)");
    if (opt["issue-number"] !== undefined) throw new Stop(2, "--issue-number は下書きに付けられません (カードにしたあと、窓口が card edit --issue で付けます)");
    const fields = proposeFields(opt, overlap);
    if (!Object.keys(fields).length) throw new Stop(2, "直す項目がありません");
    const conv = needConv(), token = needToken();
    const r = await call("PATCH", `/api/agent/propose/${m[1]}`, { conversationId: conv, ...fields }, token);
    if (r.status === 409) throw new Stop(4, `下書きを直せません: D${m[1]} が無いか、もうカードにした・捨てた下書きです`);
    if (r.status !== 200) throw refuse(r.status, "下書きを直せません", r.data);
    console.log(`harbor: 下書き D${m[1]} を直しました`);
    if (r.data?.kept?.length) console.log(`  人が直した項目は変えていません: ${r.data.kept.join(", ")} (こちらの案は会話の流れに残しました。人に選んでもらってください)`);
    return;
  }

  for (const k of ["title", "body", "acceptance", "kind"]) if (!opt[k]) throw new Stop(2, `--${k} が要ります`);
  const fields = proposeFields(opt, overlap);
  const conv = needConv(), token = needToken();
  const r = await call("POST", "/api/agent/propose", { conversationId: conv, ...fields }, token);
  if (r.status === 400 && r.data?.code === "400-issue") throw new Stop(4, `起票できません: ${r.data.message}`);
  if (r.status !== 201) throw refuse(r.status, "起票できません", r.data);
  if (r.data?.draft) return console.log(`harbor: 下書き ${r.data.draft} を出しました (カードにするのは人です)`);
  console.log(`harbor: ${pileText(r.data, `カード ${refOf(r.data)}`) ?? `起票しました${r.data?.number ? ` (カード ${refOf(r.data)})` : ""}`}`);
  // 設定「カードに課題を必ず付ける」が入のプロジェクトで、番号の無いカードは起票に置かれる (HB-993)
  if (r.data?.issueHeld) console.log(`  ${r.data.issueNote ?? "課題の番号が無いので、カードは起票に置かれました。課題の番号を付けると対応待ちに進みます (付けるのは窓口か人。窓口には知らせました)"}`);
}

export const usage = 'propose --title … --body … --acceptance … --kind … [--touches …] [--depends …] [--issue-number N] / propose --update D<n> … / propose --list / propose --dest <work|answer|here> / propose --issue';
