// 取り込みの確かめが落ちたとき、落ちた段・落ちた試験の名前・中身の記録の場所を、担当に渡す文にする (カード HB-879)
// 確かめ (tools/orch/review.sh) は、結果の行の前に「落ちた試験 [段]: ファイル:行 名前」と「落ちた試験の記録: <道>」を出す
import fs from "node:fs";
import path from "node:path";
import { mask, cutText } from "./_base.mjs";

export const KEEP_LOGS = 20;
export const MAX_LOG_BYTES = 60000;
export const REPRODUCE = "落ちた試験を自分の作業場所で流して再現してください。その試験を流さずに、一時の失敗と決めないでください";

// 確かめの出力の行から、落ちた段を決める。「通った形」の行 (fail 0 など) には当たらないようにする
const STAGES = [
  [/^server tsc NG/, "型 (server tsc)"],
  [/^web tsc NG/, "型 (web tsc)"],
  [/^server unit: (?!.*fail 0)/, "単体 (server unit)"],
  [/^生成の道具の試験: (?!.*fail 0)/, "単体 (生成の道具)"],
  [/^移行と schema: (差あり|確かめられない)/, "移行と schema"],
  [/^server e2e \d+: (?!流さない)(?!.*fail 0)/, "server"],
  [/^cli: (?!.*fail 0 飛ばした 0 本)/, "CLI"],
  [/^契約の試験: NG \(ランナーの複写が無い/, "契約の試験 (ランナーの複写が無い)"],
  [/^契約の試験: NG \(DB の/, "契約の試験 (DB を作れない)"],
  [/^契約の試験: (?!流さない|NG \()(?!.*pass [1-9]\d* .*fail 0 )/, "契約の試験"],
  [/^道具の試験: (?=.*fail [1-9]|(?!.*台本 \d+ 本 fail 0 ))/, "道具の試験"],
  [/^画面: .*(NG|結果なし|failed|did not run)/, "画面"],
  [/^作り直しの差分 [1-9]/, "作り直しの差分"],
  [/^手で書く所の(章|目次): (?!.*合わない 0)/, "目次"],
  [/^目次・validate・点検: 結果なし/, "目次・validate・点検"],
  [/^validate: (?!.*合わない 0)/, "validate"],
  [/^画面の言葉: (?!.*使わない言葉 0)/, "画面の言葉"],
  [/^点検: (?!問題なし)/, "点検"],
  [/^結果: 衝突/, "衝突"],
  [/^結果: 生成が動かない/, "生成が動かない"],
  [/^結果: NG \(確かめの DB/, "確かめの DB"],
];

// review.sh が「落ちた段の印: <名前>」で出す、並べて流した段の名前。行の形から段が分からなかったときに、ここの初めの名前を出す
const GROUPS = {
  chk: ["目次・validate・点検", "目次", "validate", "画面の言葉", "点検"],
  unit: ["単体 (server unit)"], gen: ["単体 (生成の道具)"], cli: ["CLI"], tools: ["道具の試験"],
  contract: ["契約の試験", "契約の試験 (ランナーの複写が無い)", "契約の試験 (DB を作れない)"], web: ["画面", "型 (web tsc)"],
};

// 「fail 0」でも落ちる形: 全部を流す回で、画面が全部飛ばした・server の e2e の数が足りない (review.sh の決まりと同じ。関わる試験だけの回は、画面は飛ばしただけでも通り・server は 1 本から)
function shortRuns(lines) {
  const touched = lines.some((l) => /^試験の範囲: (関わる試験|落ちた)/.test(l));
  const out = [];
  if (lines.some((l) => { const n = l.match(/^server e2e \d+: .*tests (\d+)/); return n && Number(n[1]) < (touched ? 1 : 10); })) out.push("server");
  if (!touched && lines.some((l) => /^画面: .*skipped/.test(l) && !/passed/.test(l))) out.push("画面");
  return out;
}

// 確かめの出力 (全文) から、{ stages, tests, record }
export function parseVerifyOutput(text) {
  const lines = String(text || "").split("\n").map((l) => l.trim());
  const stages = STAGES.filter(([re]) => lines.some((l) => re.test(l))).map(([, n]) => n);
  for (const n of shortRuns(lines)) if (!stages.includes(n)) stages.push(n);
  for (const l of lines) {
    const names = GROUPS[l.match(/^落ちた段の印: (\w+)$/)?.[1]];
    if (names && !names.some((n) => stages.includes(n))) stages.push(names[0]);
  }
  const tests = lines.filter((l) => l.startsWith("落ちた試験 [") || /^落ちた試験: ほか/.test(l)).map((l) => l.replace(/^落ちた試験 /, "").replace(/^落ちた試験: /, ""));
  const rec = lines.find((l) => l.startsWith("落ちた試験の記録: "));
  return { stages, tests, record: rec ? rec.slice("落ちた試験の記録: ".length) : null };
}

// 元の記録を、秘密らしい文字を伏せて <root>/.tmp/orch/merge-ng/<名前>-<時刻>.log に写し、元を消す。新しい KEEP_LOGS 個だけ残す。返す値: 写した道 (無ければ null)
export function keepRecord(root, label, record) {
  if (!record || !fs.existsSync(record)) return null;
  const dir = path.join(root, ".tmp", "orch", "merge-ng");
  try {
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-");
    const dest = path.join(dir, `${String(label).replace(/[^A-Za-z0-9_-]/g, "_")}-${stamp}-${process.pid}.log`);
    // 全文で渡す (1 行ずつだと、複数行の秘密鍵や折り返した鍵が残る)
    const body = mask(fs.readFileSync(record, "utf8"));
    fs.writeFileSync(dest, cutText(body, MAX_LOG_BYTES));
    try { fs.rmSync(record, { force: true }); } catch {}
    const olds = fs.readdirSync(dir).filter((f) => f.endsWith(".log") && f !== path.basename(dest)).map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.t - a.t).slice(KEEP_LOGS - 1);
    for (const o of olds) try { fs.rmSync(path.join(dir, o.f), { force: true }); } catch {}
    return dest;
  } catch { return null; }
}

// 落ちたときの文の足し (「。」から始まる)。log = 確かめの出力の記録のファイル。報告の上限 (2000 文字) で切れても、段・記録の場所・再現の行は残るよう、
// その順に先に置き、落ちた試験 (1 本 100 文字・合わせて 900 文字まで) を最後に置く
export function failureNote(root, label, log) {
  let text = "";
  try { text = fs.readFileSync(log, "utf8"); } catch {}
  const p = parseVerifyOutput(text);
  const parts = [`落ちた段: ${p.stages.length ? p.stages.join("・") : "確かめの出力から分からない"}`];
  const kept = keepRecord(root, label, p.record);
  if (kept) parts.push(`試験の中身 (期待と実際): ${kept}`);
  parts.push(`確かめの出力: ${log}`);
  parts.push(REPRODUCE);
  if (p.tests.length) parts.push(`落ちた試験: ${cutText(p.tests.map((t) => cutText(mask(t), 100)).join(" / "), 900)}`);
  return `。${parts.join("。")}`;
}
