#!/usr/bin/env node
/**
 * image-build — 配布 image の「組み立ての段」を、Docker なしで確かめる。
 *
 * Dockerfile の build の段は、要るフォルダだけを COPY して組み立てる。リポジトリの中では動いても、COPY していないファイルを
 * 読む行が 1 つ増えるだけで、image は組み立てられなくなる。開発コンテナには Docker が無く、image を作るまで気づけない。
 *
 * - `--static` (`npm run check` に入っている。1 秒ほど): 組み立てで読むソースの相対の import が、COPY の範囲の外を指していないか
 * - 引数なし (`npm run verify:image-build`。1〜3 分): COPY の対象だけを一時フォルダに並べ、Dockerfile と同じ `npm run build` を流す。
 *   続けて、動かす段と同じ並べ方で backend を起動し、/health・画面・MCP が返るかまで確かめる
 *
 * ここで分からないこと: npm ci・npm prune・alpine での動き・利用者と volume の権限。それは scripts/smoke-harmony-image.sh (Docker のある host で行う)。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isIgnored, parseDockerfile } from "./dockerfile-check.mjs";

/** build の段が、リポジトリから COPY する元 (フォルダかファイル) と、その段で流す `npm run build --workspace=…` */
export function buildStage(dockerfileText, stage = "build") {
  const sources = [];
  const builds = [];
  let on = false;
  for (const { op, args } of parseDockerfile(dockerfileText)) {
    if (op === "FROM") { on = new RegExp(`\\sAS\\s+${stage}$`, "i").test(args.trim()); continue; }
    if (!on) continue;
    if (op === "COPY" && !/--from=/.test(args)) {
      const parts = args.split(/\s+/).filter((p) => !p.startsWith("--"));
      sources.push(...parts.slice(0, -1).map((p) => p.replace(/^\.\//, "").replace(/\/$/, "")));
    }
    if (op === "RUN") builds.push(...[...args.matchAll(/npm run build --workspace=(\S+)/g)].map((m) => m[1]));
  }
  return { sources: [...new Set(sources)], builds };
}

/** 動かす段 (最後の FROM) の COPY: [{ from: "build" | null, src, dest }] (名前つきの段のうち build だけ。リリースノートの段は元のファイルに読み替える) */
export function runtimeCopies(dockerfileText) {
  const ins = parseDockerfile(dockerfileText);
  const last = ins.map((x) => x.op).lastIndexOf("FROM");
  const out = [];
  for (const { op, args } of ins.slice(last + 1)) {
    if (op !== "COPY") continue;
    const stage = /--from=(\S+)/.exec(args)?.[1] ?? null;
    const parts = args.split(/\s+/).filter((p) => !p.startsWith("--"));
    const dest = parts[parts.length - 1];
    for (const raw of parts.slice(0, -1)) {
      const src = stage === "releasenotes" ? "docs/release-notes.md" : raw.replace(/^\/app\//, "").replace(/^\.\//, "").replace(/\/$/, "");
      out.push({ from: stage === "build" ? "build" : null, src, dest: dest.endsWith("/") ? path.posix.join(dest, path.posix.basename(src)) : dest });
    }
  }
  return out;
}

const inside = (rel, dir) => rel === dir || rel.startsWith(`${dir}/`);

/** 組み立てに入るファイル (git にあり、COPY の対象で、.dockerignore で除かれないもの) */
export function contextFiles(files, sources, ignoreText) {
  return files.filter((f) => sources.some((s) => inside(f, s)) && !isIgnored(f, ignoreText));
}

/** 相対の import・export from・動的 import・new URL(…, import.meta.url) の行き先 */
export function relativeSpecifiers(text) {
  const out = [];
  for (const re of [/\b(?:from|import)\s*["'](\.{1,2}\/[^"']+)["']/g, /\bimport\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g, /\bnew URL\(\s*["'](\.{1,2}\/[^"']+)["']\s*,\s*import\.meta\.url/g]) {
    for (const m of text.matchAll(re)) out.push(m[1]);
  }
  return out;
}

/** 組み立てで読まれるソースか (試験と試験の材料は組み立てに入れない。shared・backend の tsconfig と frontend の tsconfig.app.json の exclude と同じ) */
const isBuildSource = (f) => /\.(?:ts|tsx|mts|mjs)$/.test(f) && !/\.test\.[a-z]+$/.test(f) && !/\/(?:__fixtures__|test)\//.test(f)
  && (/^(?:shared|backend|frontend)\/src\//.test(f) || f === "frontend/vite.config.ts" || f.startsWith("scripts/"));

/**
 * COPY の範囲の外を指す import (「ファイル → 行き先」)。files は組み立てに入るファイル、all はリポジトリの全部のファイル。
 * 行き先がリポジトリに無いものは数えない (書き間違いは型検査が見る。生成するコードのひな型の文字列の中の import もここに当たる)
 */
export function outsideImports(files, sources, read, all) {
  const problems = [];
  const known = new Set(all.map((f) => f.replace(/(?:\/index)?\.[a-z]+$/, "")));
  const exists = (t) => known.has(t.replace(/\.[a-z]+$/, "")) || known.has(t) || all.some((f) => f.startsWith(`${t.replace(/\/$/, "")}/`));
  for (const f of files.filter(isBuildSource)) {
    for (const spec of relativeSpecifiers(read(f))) {
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(f), spec.replace(/[?#].*$/, "")));
      if (sources.some((s) => inside(target, s)) || !exists(target)) continue;
      problems.push(`${f} → ${target}`);
    }
  }
  return problems;
}

function run(cmd, args, opts) {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...opts });
  return { ok: r.status === 0, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

/** 動かす段と同じ並べ方で起動し、/health・画面・MCP の initialize が返るか */
async function checkStart(root, ctx, all) {
  const app = path.join(ctx, "zz-runtime/app");
  const ignoreText = fs.readFileSync(path.join(root, ".dockerignore"), "utf8");
  for (const c of runtimeCopies(fs.readFileSync(path.join(root, "Dockerfile"), "utf8"))) {
    const dest = path.join(app, c.dest);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (c.src === "node_modules") { fs.mkdirSync(path.join(dest, "@harmony"), { recursive: true }); for (const n of fs.readdirSync(path.join(ctx, "node_modules"))) if (n !== "@harmony") fs.symlinkSync(fs.realpathSync(path.join(ctx, "node_modules", n)), path.join(dest, n)); fs.symlinkSync("../../shared", path.join(dest, "@harmony/shared")); continue; }
    if (c.from === "build") { fs.cpSync(path.join(ctx, c.src), dest, { recursive: true }); continue; }
    for (const f of all.filter((x) => inside(x, c.src) && !isIgnored(x, ignoreText))) {
      const to = f === c.src ? dest : path.join(dest, path.posix.relative(c.src, f));
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(path.join(root, f), to);
    }
  }
  const port = 20000 + (process.pid % 9000);
  const home = path.join(ctx, "zz-runtime/home");
  fs.mkdirSync(home, { recursive: true });
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:HARMONY|DESIGNER|VITE)_/.test(k)));
  const child = spawn(process.execPath, ["backend/dist/index.js"], {
    cwd: app, stdio: ["ignore", "pipe", "pipe"],
    env: { ...clean, NODE_ENV: "production", HARMONY_HOME: home, HARMONY_STATIC_DIR: path.join(app, "frontend/dist"), DESIGNER_LOG_DIR: home, HARMONY_WORKSPACES_DIR: home, DESIGNER_MCP_PORT: String(port) },
  });
  let log = "";
  child.stdout.on("data", (d) => { log += d; });
  child.stderr.on("data", (d) => { log += d; });
  const base = `http://localhost:${port}`;
  const problems = [];
  try {
    let up = false;
    for (let i = 0; i < 60 && !up && child.exitCode === null; i++) { up = await fetch(`${base}/health`).then((r) => r.ok, () => false); if (!up) await new Promise((r) => setTimeout(r, 500)); }
    if (!up) problems.push("/health が返りません");
    else {
      if (!/<!doctype html/i.test(await (await fetch(`${base}/`)).text())) problems.push("/ が画面の HTML を返しません");
      const mcp = await fetch(`${base}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "image-build", version: "1" } } }) });
      if (!(await mcp.text()).includes("harmony-mcp")) problems.push(`/mcp の initialize が通りません (${mcp.status})`);
    }
  } catch (e) { problems.push(String(e)); } finally { child.kill("SIGTERM"); }
  if (problems.length) { console.error(`${problems.map((p) => `✗ ${p}`).join("\n")}\n${log.split("\n").slice(-30).join("\n")}`); return false; }
  console.log("OK   動かす段と同じ並べ方で起動: /health・画面・MCP が返る");
  return true;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const { sources, builds } = buildStage(fs.readFileSync(path.join(root, "Dockerfile"), "utf8"));
  if (!sources.length || !builds.length) { console.error("Dockerfile の build の段 (COPY と npm run build) を読めませんでした"); process.exit(1); }
  // まだ git に足していないファイルも見る (足し忘れでなく、作業の途中)
  const listed = run("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root });
  if (!listed.ok) { console.error(`git ls-files に失敗しました: ${listed.out}`); process.exit(1); }
  const all = listed.out.split("\0").filter((f) => f && fs.statSync(path.join(root, f), { throwIfNoEntry: false })?.isFile());
  const files = contextFiles(all, sources, fs.readFileSync(path.join(root, ".dockerignore"), "utf8"));

  const outside = outsideImports(files, sources, (f) => fs.readFileSync(path.join(root, f), "utf8"), all);
  if (outside.length) {
    console.error(`配布 image の組み立てに入らないファイルを読んでいます (${outside.length} 件):\n${outside.map((p) => `✗ ${p}`).join("\n")}\n`
      + "Dockerfile の build の段に COPY を足すか、組み立てに入る場所 (同じ作業領域の中) に置いてください");
    process.exit(1);
  }
  if (process.argv.includes("--static")) { console.log(`配布 image の組み立ての検査: OK (${files.length} ファイル。COPY の範囲の外を読む import は 0 件)`); process.exit(0); }

  const ctx = fs.mkdtempSync(path.join(os.tmpdir(), "harmony-image-build-"));
  let ok = true;
  try {
    for (const f of files) {
      fs.mkdirSync(path.dirname(path.join(ctx, f)), { recursive: true });
      fs.copyFileSync(path.join(root, f), path.join(ctx, f));
    }
    // 依存はリポジトリのものを使う (npm ci の代わり)。@harmony/shared だけは、並べたほうを指す
    const nm = path.join(ctx, "node_modules");
    fs.mkdirSync(path.join(nm, "@harmony"), { recursive: true });
    for (const name of fs.readdirSync(path.join(root, "node_modules"))) {
      if (name !== "@harmony") fs.symlinkSync(fs.realpathSync(path.join(root, "node_modules", name)), path.join(nm, name));
    }
    fs.symlinkSync("../../shared", path.join(nm, "@harmony/shared"));
    for (const ws of ["shared", "frontend", "backend"]) {
      const src = path.join(root, ws, "node_modules");
      if (!fs.existsSync(src)) continue;
      fs.mkdirSync(path.join(ctx, ws, "node_modules"), { recursive: true });
      for (const name of fs.readdirSync(src)) if (!name.startsWith(".tmp") && !name.startsWith(".vite")) fs.symlinkSync(fs.realpathSync(path.join(src, name)), path.join(ctx, ws, "node_modules", name));
    }
    for (const ws of builds) {
      const t0 = Date.now();
      const r = run("npm", ["run", "build", `--workspace=${ws}`], { cwd: ctx, env: { ...process.env, VITE_HARMONY_SAME_PORT: "1" } });
      console.log(`${r.ok ? "OK  " : "失敗"} npm run build --workspace=${ws} (${((Date.now() - t0) / 1000).toFixed(0)} 秒)`);
      if (!r.ok) { console.error(r.out.split("\n").slice(-60).join("\n")); ok = false; break; }
    }
    if (ok) for (const out of ["shared/dist", "frontend/dist/index.html", "backend/dist"]) {
      if (!fs.existsSync(path.join(ctx, out))) { console.error(`✗ ${out} ができていません`); ok = false; }
    }
    if (ok) ok = await checkStart(root, ctx, all);
  } finally {
    fs.rmSync(ctx, { recursive: true, force: true });
  }
  console.log(ok ? "配布 image の組み立ての確かめ: OK (npm ci・alpine・権限は scripts/smoke-harmony-image.sh)" : "配布 image の組み立ての確かめ: 失敗");
  process.exit(ok ? 0 : 1);
}
