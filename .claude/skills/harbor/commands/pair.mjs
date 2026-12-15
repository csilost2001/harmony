// harbor.mjs のコマンド
//   node harbor.mjs pair [--project 名] [--device 名] [--timeout-min 分]   つなぐ頼みを出し、画面の符号を見せ、承認を待ってトークンを受け取る
import path from "node:path";
import os from "node:os";
import { Stop, parse, refuse } from "./_base.mjs";
import { candidateHelp } from "./_discover.mjs";
import { api, cfgFile, readToken, saveToken, call, callOnce } from "./_net.mjs";

// pair の待ちで取り直す、一時の応答 (0 はつながらない)
const PAIR_TRANSIENT = new Set([0, 502, 503, 504]);
const PAIR_BACKOFF_MAX_MS = 30_000;

export async function cmdPair(args) {
  const { opt } = parse(args, ["project", "device", "timeout-min"]);
  const projectName = opt.project || path.basename(process.cwd());
  const deviceName = opt.device || os.hostname();
  // 既定の待ちは 60 分 (頼みの期限と同じ。スマホの知らせから押す間をとる。カード 330)
  const timeoutMin = Number(opt["timeout-min"] || 60);
  const timeoutMs = timeoutMin * 60_000;
  let r;
  try { r = await call("POST", "/api/agent/pair", { projectName, deviceName }, readToken()); }
  catch (e) {
    if (e instanceof Stop && e.code === 6) throw new Stop(6, `${e.message}\n${await candidateHelp()}`);
    throw e;
  }
  // 401 は、人の印が付かない口 (直の口) に送ったときにも出る
  if (r.status === 401) throw new Stop(4, `${refuse(r.status, "つなぐ頼みを出せません").message}\n${await candidateHelp()}`);
  if (r.status !== 202 || !r.data?.requestId) throw refuse(r.status, "つなぐ頼みを出せません");
  const { requestId, code, approveUrl } = r.data;
  console.log(`harbor: つなぐ頼みを出しました。画面の符号を照らして「承認」を押してください`);
  console.log(`  符号: ${code}`);
  console.log(`  画面: ${/^https?:/.test(approveUrl) ? approveUrl : api() + approveUrl}`);
  console.log(`  待ち: 最長 ${timeoutMin} 分 (頼みは 60 分で切れます)`);
  const interval = Number(process.env.HARBOR_POLL_MS || 2000);
  const until = Date.now() + timeoutMs;
  // 窓口の上げ直し (502・503・504・つながらない) は一時のもの。待ち時間の内は、間を延ばしながら (上限 30 秒) 取り直す (カード 327)
  let wait = interval, told = false;
  while (Date.now() < until) {
    const t = await callOnce("POST", `/api/agent/pair/${encodeURIComponent(requestId)}/token`, {}, readToken(), { netFail: true });
    if (t.status === 200 && t.data?.token) {
      saveToken(t.data.token);
      console.log(`harbor: つながりました。トークンを ${cfgFile()} (0600) に保存しました`);
      return;
    }
    if (PAIR_TRANSIENT.has(t.status)) {
      if (!told) {
        console.log(`harbor: 窓口が一時 ${t.status ? `${t.status} を返しました` : "つながりません"} (上げ直しの途中かもしれません)。待ち時間の内は取り直します`);
        told = true;
      }
      await new Promise((ok) => setTimeout(ok, Math.max(0, Math.min(wait, until - Date.now()))));
      wait = Math.min(wait * 2, PAIR_BACKOFF_MAX_MS);
      continue;
    }
    if (t.status !== 409) throw refuse(t.status, "トークンを受け取れません");
    wait = interval;
    await new Promise((ok) => setTimeout(ok, interval));
  }
  throw new Stop(3, "承認を待つ時間が切れました。もう一度 `pair` を実行してください");
}

export const usage = 'pair';
