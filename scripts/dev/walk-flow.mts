#!/usr/bin/env tsx
/**
 * walk-flow — 処理フローの机上演習を、コマンドから行う (MCP の designer__walk_flow と同じ。#1805)。
 * CI やコマンドから、内部の関数を直に呼ばずに、決まった道で処理フローを辿れる。
 *
 * 使い方: npm run walk:flow -- <ワークスペース> <処理フローの id> [--action <アクションの id>] [--choose <選ぶ道>]... [--json]
 *   --choose  分岐・繰り返しで選ぶ道。順に使う (番号 1 始まり・選択肢の id (b0 / else / enter / skip / again / exit)・道のラベルの先頭)。
 *             カンマ区切りでも渡せる (--choose 1,else,exit)
 *   --json    MCP の返りと同じ JSON を出す
 *
 * 条件は評価しない (人や AI が選ぶ道を並べる)。選ぶ道が足りないときは、そこで止まり、選べる道を出す。
 * 終了コード: 0 = 終わりまで辿れた / 1 = 選ぶ道が足りない (awaiting)・工程が多すぎて止めた / 2 = 使い方・読み込み・選べない値の誤り
 * 仕様: docs/spec/mcp-design-access.md (designer__walk_flow)
 */
import fs from "node:fs";
import path from "node:path";
import { handleDesignInsightTool } from "../../backend/src/handlers/designInsight.js";

const args = process.argv.slice(2);
const VALUE = new Set(["--action", "--choose"]);
const KNOWN = new Set([...VALUE, "--json"]);
const USAGE = "使い方: npm run walk:flow -- <ワークスペース> <処理フローの id> [--action <アクションの id>] [--choose <選ぶ道>]... [--json]";
const unknown = args.filter((a) => a.startsWith("--") && !KNOWN.has(a));
if (unknown.length) { console.error(`知らない指定です: ${unknown.join(" ")}\n${USAGE}`); process.exit(2); }
const positional = args.filter((a, i) => !a.startsWith("--") && !VALUE.has(args[i - 1]));
const valuesOf = (name: string) => args.flatMap((a, i) => (a === name && args[i + 1] !== undefined ? [args[i + 1]] : []));
const [dir, flowId] = positional;
if (!dir || !flowId || !fs.existsSync(path.join(path.resolve(dir), "harmony.json"))) { console.error(USAGE); process.exit(2); }
const actionId = valuesOf("--action").at(-1);
const choices = valuesOf("--choose").flatMap((v) => v.split(",")).map((v) => v.trim()).filter(Boolean);

type Walk = { processFlowId: string; actionId: string; status: "awaiting" | "ended" | "stopped"; endReason?: string; steps: number; defined: string[]; log: Array<{ kind: string; text: string }>; awaiting?: { stepId: string; text: string; choices: Array<{ n: number; id: string; label: string }> }; unusedChoices?: number; notes: string[] };

let res: Walk;
// サーバの記録 (ブラウザが無いのでファイルを読む、など) は、コマンドの出力に混ぜない
const quiet = { log: console.log, info: console.info, warn: console.warn, error: console.error };
const mute = () => { console.log = console.info = console.warn = console.error = () => undefined; };
const unmute = () => Object.assign(console, quiet);
try {
  mute();
  const out = await handleDesignInsightTool("designer__walk_flow", { processFlowId: flowId, ...(actionId ? { actionId } : {}), choices }, path.resolve(dir), "cli");
  const textOf = (out as { content?: Array<{ text?: string }> } | undefined)?.content?.[0]?.text ?? "{}";
  unmute();
  res = JSON.parse(textOf) as Walk;
} catch (e) {
  unmute();
  console.error((e as Error).message.replace(/^MCP error -?\d+: /, ""));
  process.exit(2);
}

if (args.includes("--json")) {
  console.log(JSON.stringify(res, null, 2));
} else {
  console.log(`処理フロー ${res.processFlowId} / アクション ${res.actionId}: ${res.status === "ended" ? `終わり (${res.endReason ?? "最後の工程"})` : res.status === "awaiting" ? "選ぶ道が足りないため止まりました" : "途中で止めました"}・通った工程 ${res.steps}`);
  for (const l of res.log) console.log(`  ${l.kind === "step" ? "・" : l.kind === "choice" ? "→" : " "} ${l.text}`);
  if (res.defined.length) console.log(`  定義された変数: ${res.defined.join(", ")}`);
  if (res.awaiting) {
    console.log(`  次に選ぶ道 (工程 ${res.awaiting.stepId}: ${res.awaiting.text}):`);
    for (const c of res.awaiting.choices) console.log(`    ${c.n}=${c.id}「${c.label}」`);
    console.log(`  → --choose に足して、もう一度流してください`);
  }
  if (res.unusedChoices) console.log(`  使わなかった選ぶ道: ${res.unusedChoices} 件`);
}
process.exit(res.status === "ended" ? 0 : 1);
