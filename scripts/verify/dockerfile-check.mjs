#!/usr/bin/env node
/**
 * dockerfile-check — 配布 image の Dockerfile の簡易検査 (image を作らずに分かる誤り)。
 *
 * image の build は時間がかかり、開発コンテナの中ではできないので、`npm run check` では、文面から分かることだけを確かめる:
 * - 実行の段 (最後の FROM) が、root のまま動かない (USER が root 以外)
 * - 生きているかの確認 (HEALTHCHECK) がある
 * - 土台の image の Node の版が、package.json の engines と合っている。`latest` のような動くタグを使っていない
 * - COPY の元 (リポジトリの中のファイル・フォルダ) が実在し、.dockerignore で除かれていない
 * - 秘密らしい値を ENV / ARG の既定値に書いていない
 * 実際に image を作って動かす確認は scripts/smoke-harmony-image.sh (maintainer が、host で行う)。
 *
 * 使い方: node scripts/verify/dockerfile-check.mjs [Dockerfile の場所]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** 行の継続 (\) をつなげ、コメントと空行を除いた命令の一覧 */
export function parseDockerfile(text) {
  const out = [];
  let cur = "";
  for (const raw of text.split("\n")) {
    const line = raw.trimEnd();
    if (/^\s*#/.test(line)) continue; // コメントの行は、行の継続の途中でも読み飛ばす (Docker と同じ)
    if (!cur && /^\s*$/.test(line)) continue;
    if (/\\\s*$/.test(line)) { cur += `${line.replace(/\\\s*$/, "")} `; continue; }
    cur += line;
    const m = /^\s*([A-Za-z]+)\s+([\s\S]*)$/.exec(cur);
    if (m) out.push({ op: m[1].toUpperCase(), args: m[2].trim() });
    cur = "";
  }
  return out;
}

/** .dockerignore の単純な規則 (フォルダ名・「どの階層でも」の二重の星・「!」で戻す) で、その道が除かれるか */
export function isIgnored(rel, ignoreText) {
  let ignored = false;
  const norm = rel.replace(/^\.\//, "").replace(/\/$/, "");
  for (const raw of ignoreText.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const neg = line.startsWith("!");
    const pat = (neg ? line.slice(1) : line).replace(/^\//, "").replace(/\/$/, "");
    const re = new RegExp(`^${pat.split("**/").map((part) => part.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]")).join("(?:.*/)?")}(?:/.*)?$`);
    if (re.test(norm)) ignored = !neg;
  }
  return ignored;
}

export function checkDockerfile(text, { engineNodeMajor, exists = () => true, ignoreText = "" } = {}) {
  const problems = [];
  const ins = parseDockerfile(text);
  const froms = ins.map((x, i) => ({ ...x, i })).filter((x) => x.op === "FROM");
  if (froms.length === 0) return ["FROM がありません"];
  const stageNames = new Set(froms.map((f) => / AS (\S+)/i.exec(f.args)?.[1]).filter(Boolean));
  for (const f of froms) {
    const image = f.args.split(/\s+/)[0];
    if (image === "scratch" || stageNames.has(image)) continue;
    const tag = image.includes(":") ? image.split(":").pop() : "";
    if (!tag || tag === "latest") problems.push(`FROM ${image}: 版の決まったタグを使ってください (タグなし・latest は、作るたびに中身が変わります)`);
    const node = /^node:(\d+)/.exec(image);
    // engines は「>= その版」。土台がそれより古いと、動かない
    if (node && engineNodeMajor && Number(node[1]) < engineNodeMajor) problems.push(`FROM ${image}: Node の版が、package.json の engines (>=${engineNodeMajor}) と合っていません`);
  }
  // 実行の段 = 最後の FROM より後ろ
  const runtime = ins.slice(froms[froms.length - 1].i + 1);
  const users = runtime.filter((x) => x.op === "USER");
  // USER <名前>[:<グループ>]。root:root・0:0 も root
  const lastUser = users[users.length - 1]?.args.split(/\s+/)[0].split(":")[0];
  if (!lastUser || lastUser === "root" || lastUser === "0") problems.push("実行の段が root のまま動きます。CMD の前に USER で root 以外にしてください");
  if (!runtime.some((x) => x.op === "HEALTHCHECK" && !/^NONE\b/i.test(x.args))) problems.push("HEALTHCHECK がありません (止まったまま「起動中」に見えます)");
  if (!runtime.some((x) => x.op === "CMD" || x.op === "ENTRYPOINT")) problems.push("実行の段に CMD / ENTRYPOINT がありません");
  for (const x of ins) {
    if (x.op === "ADD" && /https?:\/\//.test(x.args)) problems.push(`ADD ${x.args.slice(0, 60)}: URL から取り込まないでください (中身が変わっても気づけません)`);
    // `ENV NAME=value` と、古い書き方の `ENV NAME value` の両方
    if ((x.op === "ENV" || x.op === "ARG") && /(TOKEN|SECRET|PASSWORD|API_?KEY)\w*(?:\s*=\s*|\s+)["']?[^\s"'$=]{8,}/i.test(x.args)) problems.push(`${x.op} ${x.args.split("=")[0]}: 秘密らしい値を、image に書かないでください`);
    if (x.op === "COPY" && !/--from=/.test(x.args)) {
      // JSON の形 (COPY ["a", "b"]) も読む
      let parts;
      try { parts = x.args.trim().startsWith("[") ? JSON.parse(x.args.trim()).map(String) : null; } catch { parts = null; }
      parts ??= x.args.split(/\s+/).filter((p) => !p.startsWith("--"));
      for (const src of parts.slice(0, -1)) {
        if (/[*?]/.test(src)) continue;
        if (!exists(src)) problems.push(`COPY ${src}: リポジトリにありません`);
        else if (isIgnored(src, ignoreText)) problems.push(`COPY ${src}: .dockerignore で除かれています (build が「見つからない」で失敗します)`);
      }
    }
  }
  return problems;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const file = path.resolve(root, process.argv[2] ?? "Dockerfile");
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const engineNodeMajor = Number(/(\d+)/.exec(pkg.engines?.node ?? "")?.[1]) || undefined;
  const ignoreFile = path.join(path.dirname(file), ".dockerignore");
  const problems = checkDockerfile(fs.readFileSync(file, "utf8"), {
    engineNodeMajor,
    exists: (rel) => fs.existsSync(path.join(path.dirname(file), rel)),
    ignoreText: fs.existsSync(ignoreFile) ? fs.readFileSync(ignoreFile, "utf8") : "",
  });
  if (problems.length) { console.error(`Dockerfile の検査: ${problems.length} 件\n${problems.map((p) => `✗ ${p}`).join("\n")}`); process.exit(1); }
  console.log("Dockerfile の検査: OK (root 以外で実行・HEALTHCHECK あり・土台の版・COPY の元)");
}
