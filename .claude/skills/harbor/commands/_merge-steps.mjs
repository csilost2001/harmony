// 取り込みの確かめの「いまの段」を harbor に知らせる (課題 #246)。確かめのコマンドが出力に書く「harbor-step: <wait|start|ok|ng|skip> <段> <名前>」を記録から読む。
// 段を書かないプロジェクトでも、始まりと終わりだけは知らせる (経過と、前の回からの目安が出る)。知らせるだけで、届かなくても・口の無い古い server でも、取り込みは止めない
import fs from "node:fs";
import { mask, cutText } from "./_base.mjs";
import { callOnce } from "./_net.mjs";

export const STEP_MARK = "harbor-step: ";
const STATES = ["wait", "start", "ok", "ng", "skip"];
/** 記録の文から、段の並びと今の様子 (同じ段は、最後の様子)。skip は並べない */
export function readSteps(text) {
  const steps = new Map();
  for (const line of text.split("\n")) {
    const at = line.startsWith(STEP_MARK) ? /^(\S+) ([a-z0-9-]{1,20}) (.+)$/.exec(line.slice(STEP_MARK.length).trim()) : null;
    if (at && STATES.includes(at[1]) && (steps.has(at[2]) || steps.size < 20)) steps.set(at[2], { key: at[2], name: cutText(mask(at[3]), 40), state: at[1] });
  }
  return [...steps.values()].filter((s) => s.state !== "skip");
}

/** 1 つの取り込みの回の知らせ係。start: 確かめを始めた・end: 終わった・fail: そのカードを落とした段 */
export function stepReporter(conversationId, token, post = callOnce) {
  let off = false, log = null, sent = "", busy = Promise.resolve(), waiting = null, timer = null;
  const failed = {};
  const send = (body) => {
    if (off) return;
    waiting = { ...waiting, ...body };
    busy = busy.then(async () => {
      if (off || !waiting) return;
      const now = waiting;
      waiting = null;
      const r = await post("POST", "/api/agent/merge-test", { conversationId, ...now }, token, { netFail: true }).catch(() => ({ status: 0 }));
      if (r.status === 404 || r.status === 400) off = true;
    });
  };
  // 届かない・混んでいるときに、取り込みを待たせない
  const soon = async () => { let t; await Promise.race([busy, new Promise((done) => { t = setTimeout(done, 5000); })]); clearTimeout(t); };
  const steps = () => { try { return readSteps(fs.readFileSync(log, "utf8")); } catch { return []; } };
  const look = () => { const now = steps(), text = JSON.stringify(now); if (text !== sent) { sent = text; send({ steps: now }); } };
  return {
    start(file) { log = file; sent = "[]"; send({ start: true, steps: [] }); clearInterval(timer); timer = setInterval(look, Number(process.env.HARBOR_STEP_MS || 3000)); timer.unref?.(); },
    /** 終わった。落ちた段の名前を返す */
    async end(ok) {
      clearInterval(timer);
      const now = steps();
      send({ steps: now, ended: true, ok, failed });
      await soon();
      return now.filter((s) => s.state === "ng").map((s) => s.name);
    },
    /** 落ちたカードが決まった。まとめた取り込みでは、分け直したあとに決まる */
    async fail(number, names) { failed[number] = names; send({ steps: steps(), ended: true, ok: false, failed }); await soon(); },
  };
}
