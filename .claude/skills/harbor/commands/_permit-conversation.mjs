// permit show・result を、harbor につないでいない会話が、自分が使う相手の許可 1 件だけに使う (カード HB-1067・docs/handwritten/c1067-permit-conversation.md)。
// トークンも鍵も要らない。1 度目は符号だけが返る。同じ命令に --code を足し、決まった文を Bash の説明に書いて打つと、harbor がこの会話の記録で確かめて通す。手元には何も残さない
import path from "node:path";
import { Stop } from "./_base.mjs";
import { api, callOnce, DEFAULT_API, needConv, readToken } from "./_net.mjs";

const quote = (s) => (/^[\w@%+=:,./#-]+$/.test(s) ? s : `'${String(s).replaceAll("'", "'\\''")}'`);
/** この CLI を、どのフォルダからでも同じ窓口に届く形で呼ぶ命令 */
export const commandOf = (args) => [...(api() === DEFAULT_API ? [] : [`HARBOR_API=${quote(api())}`]), "node", quote(path.resolve(process.argv[1])), ...args.map((a) => quote(String(a)))].join(" ");

/** 頼んだ側に出す、相手の会話へ伝える命令 */
export const tellTarget = (id, scope) => `許可の知らせが届いたら、相手の会話に次の命令を伝えてください (相手は harbor につながっていなくてよい。許可から 2 時間まで)。打つと、続きの打ち方が出ます\n  ${commandOf(["permit", "show", id, "--scope", scope, "--use"])}\n実行したら、相手が結果を書きます\n  ${commandOf(["permit", "result", id, "--done", "--summary", "<結果>"])}`;

/**
 * つないである会話は今までの口 (normal) で聞く。トークンが無いか、今までの口では見つからないときだけ、使う相手としての口で聞く。
 * args は、符号を付けて打ち直してもらう命令 (permit の後ろ。番号まで) と残り
 */
export async function asCaller(n, code, body, { head, rest }, normal) {
  const first = code === undefined && readToken() ? await normal() : null;
  if (first && first.status !== 404) return first;
  const r = await callOnce("POST", `/api/agent/permits/${n}/conversation`, { conversationId: needConv(), ...body, ...(code === undefined ? {} : { code: String(code) }) }, null);
  if (r.status === 404) {
    if (first) return first;
    throw new Stop(4, "許可の依頼が無い (harbor につながっていない会話が使えるのは、自分が使う相手に指定された許可だけ。番号と、頼んだ側が指定した会話の ID を確かめてください)");
  }
  if (r.status === 200 && r.data?.phrase) {
    console.log(`harbor: まだ何もしていません。呼んだのがこの会話だと確かめるため、${r.data.minutes} 分のうちに、次の命令を、Bash の説明 (description) に次の文をそのまま書いて打ってください\n  説明: ${r.data.phrase}\n  命令: ${commandOf(["permit", ...head, "--code", r.data.code, ...rest])}`);
    throw new Stop(1, "まだ確かめが済んでいません (実行しないでください)");
  }
  return r;
}
