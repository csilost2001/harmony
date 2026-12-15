// まとめ役 (窓口・全体) の口で共通に使うもの: 断りの文・代理・期限・上書きと回の道具の口
import { cutText, Stop, refuse, cardArg, MAX_REASON } from "./_base.mjs";
import { needToken, needConv, callOnce } from "./_net.mjs";

export const NOT_COORDINATOR = "この会話は、プロジェクトのまとめ役として登録されていません (登録と鍵の発行は、プロジェクトの設定の画面で admin がする)。まとめ役の鍵が無いか古いときは、設定の画面で admin が「まとめ役の PC に置く」を押すと、10 分のうちの次の card 操作で置き場に受け取ります。トークンのプロジェクトも確かめてください";

// 断られたときは null (undo が、この道具の記録でないと分かる 404)
export async function runTool(op, opt, fields, what, orNull = false) {
  const reason = String(opt.reason ?? "").trim();
  if (!reason) throw new Stop(2, "--reason (そうする理由) が要ります。経過に残ります");
  const body = { op, ...fields, ...proxyField(opt), reason: cutText(reason, MAX_REASON), ...(opt.until !== undefined ? { until: untilArg(opt.until) } : {}) };
  const conv = needConv(), token = needToken();
  const r = await callOnce("POST", "/api/agent/run-tools", { conversationId: conv, ...body }, token);
  if (r.status === 200) return r.data;
  if (orNull && r.status === 404 && r.data?.code !== "404-not-coordinator") return null;
  if (r.status === 404 && r.data?.code === "404-not-coordinator") throw new Stop(4, `${what}: ${NOT_COORDINATOR}`);
  if (r.data?.message && [400, 403, 404, 409, 429, 502].includes(r.status)) throw new Stop(4, `${what}: ${r.data.message}`);
  throw refuse(r.status, what, r.data);
}

export const cardFields = (v) => {
  const t = cardArg(v, "カードの番号");
  return { number: t.n, ...(t.ref ? { cardRef: t.ref, ref: t.ref } : {}) };
};

export const overrideAt = (v) => new Date(v).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** --until の時刻: +2h・+30m (今から)、06:00 (次に来る日本時間)、日時 (時差が無ければ日本時間) */
export function untilArg(v, now = Date.now()) {
  const s = String(v).trim();
  const rel = /^\+([0-9]{1,4})([hm])$/.exec(s);
  if (rel) return new Date(now + Number(rel[1]) * (rel[2] === "h" ? 3600_000 : 60_000)).toISOString();
  const clock = /^([01]?[0-9]|2[0-3]):([0-5][0-9])$/.exec(s);
  if (clock) {
    const day = new Date(now + 9 * 3600_000).toISOString().slice(0, 10);
    const at = Date.parse(`${day}T${clock[1].padStart(2, "0")}:${clock[2]}:00+09:00`);
    return new Date(at > now ? at : at + 86400_000).toISOString();
  }
  const full = /^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]+)?)?(Z|[+-][0-9]{2}:?[0-9]{2})?$/.exec(s);
  const at = full ? Date.parse(s.replace(" ", "T") + (full[3] ? "" : "+09:00")) : NaN;
  if (!Number.isFinite(at)) throw new Stop(2, "--until は +2h・+30m・06:00 (日本時間)・2026-12-15T06:00 の形です");
  return new Date(at).toISOString();
}

// 全体が窓口の代理で動かす (--as-proxy)。窓口がいるかは server が確かめる
export const proxyField = (opt) => (opt["as-proxy"] ? { asProxy: true } : {});
export function refusedByScope(r, what) {
  const code = r.data?.code;
  if (r.status === 404 && code === "404-not-coordinator") throw new Stop(4, `${what}: ${NOT_COORDINATOR}`);
  if (r.status === 403 && ["403-coordinator-present", "403-use-proxy", "403-global-question"].includes(code)) throw new Stop(4, `${what}: ${r.data.message}`);
}

export async function override(op, opt, fields, what) {
  const body = { op, ...fields, ...proxyField(opt) };
  if (op !== "list") {
    const reason = String(opt.reason ?? "").trim();
    if (!reason) throw new Stop(2, "--reason (そうする理由) が要ります。経過に残ります");
    // 伏せ字にして送らない。秘密らしい文字は harbor が 400 で断る
    body.reason = cutText(reason, MAX_REASON);
  }
  if (opt.until !== undefined) body.until = untilArg(opt.until);
  const conv = needConv(), token = needToken();
  const r = await callOnce("POST", "/api/agent/overrides", { conversationId: conv, ...body }, token);
  if (r.status === 200) return r.data;
  if (r.status === 404 && r.data?.code === "404-not-coordinator") throw new Stop(4, `${what}: ${NOT_COORDINATOR}`);
  if (r.data?.message && [400, 403, 404, 409, 429].includes(r.status)) throw new Stop(4, `${what}: ${r.data.message}`);
  throw refuse(r.status, what, r.data);
}
