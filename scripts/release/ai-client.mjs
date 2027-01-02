#!/usr/bin/env node
/**
 * release:ai-client — AI を呼ぶ部品 (packages/ai-client) の版を、GitHub Release `ai-client-v<版>` に出す。
 *   npm run release:ai-client               確かめてから Release を作る (main で流す)
 *   npm run release:ai-client -- --dry-run  Release を作る所だけをしない (ほかは全部する)
 *   npm run release:ai-client -- --dry-run --allow-branch
 *                                           main でないブランチでも流す (Release は作らない。PR の確かめ用)
 * 順に: main で作業の変更が無い → 同じ版がまだ無い → 単価を確かめた日が 30 日以内 → 依存・型検査・試験 → npm pack
 *   → 空のフォルダで既定の設定の npm のまま npm install / npm ci → require と import で createFakeAi を使う
 *   → TypeScript 5.6 (module commonjs・skipLibCheck を切る) で型検査 → gh release create (tgz と sha256)
 * どれかが通らなければ、Release を作らずに止まる (終了コード 1)。出した版の tgz は差し替えない (間違えたら次の版)。
 * 記録は .tmp/release/ai-client-<版>.log に残す。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const pkgDir = path.join(root, "packages", "ai-client");
export const MAX_PRICE_AGE_DAYS = 30;
export const CONSUMER_TYPESCRIPT = "5.6";
export const MIN_NPM_MAJOR = 12;

export class ReleaseStop extends Error {}

/** 命令を流す。失敗したら止まる */
export function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: opts.cwd ?? root, encoding: "utf8", env: opts.env ?? process.env, maxBuffer: 64 * 1024 * 1024 });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  if (r.error) throw new ReleaseStop(`${cmd} を流せません (${r.error.code ?? r.error.message})`);
  opts.log?.(`$ ${cmd} ${args.join(" ")}${opts.cwd ? `   (${path.relative(root, opts.cwd) || "."})` : ""}\n${out}`);
  if (r.status !== 0 && !opts.allowFail) throw new ReleaseStop(`${cmd} ${args.join(" ")} が失敗しました (終了コード ${r.status})\n${out.split("\n").slice(-30).join("\n")}`);
  return { status: r.status, out: out.trim(), stdout: (r.stdout ?? "").trim(), stderr: (r.stderr ?? "").trim() };
}

/** 1. main で、作業の変更が無いこと */
export function checkGit({ exec, allowBranch }) {
  const branch = exec("git", ["rev-parse", "--abbrev-ref", "HEAD"]).stdout;
  if (branch !== "main" && !allowBranch) throw new ReleaseStop(`main で流してください (いまは ${branch})`);
  const dirty = exec("git", ["status", "--porcelain"]).stdout;
  if (dirty) throw new ReleaseStop(`作業の変更が残っています。commit するか戻してから流してください:\n${dirty}`);
  const commit = exec("git", ["rev-parse", "HEAD"]).stdout;
  if (!allowBranch) {
    // push していない commit から出さない (gh release create --target が remote に無い commit を指さないように)
    exec("git", ["fetch", "--quiet", "origin", "main"]);
    const remote = exec("git", ["rev-parse", "origin/main"]).stdout;
    if (remote !== commit) throw new ReleaseStop(`HEAD (${commit.slice(0, 8)}) が origin/main (${remote.slice(0, 8)}) と違います。pull か push をしてから流してください`);
  }
  return { branch, commit };
}

/** 2. 同じ版がまだ出ていないこと (Release も tag も) */
export function checkVersionFree({ exec, tag }) {
  const view = exec("gh", ["release", "view", tag, "--json", "tagName"], { allowFail: true });
  if (view.status === 0) throw new ReleaseStop(`${tag} の Release はもうあります。package.json と CHANGELOG の版を上げてください (出した版は差し替えない)`);
  // 「無い」と言えるのは release not found のときだけ (gh の未ログイン・通信の失敗では止める)
  if (!/release not found/i.test(view.out)) throw new ReleaseStop(`${tag} の Release があるかを確かめられません (gh: ${view.out.split("\n")[0] || view.status})`);
  const remote = exec("git", ["ls-remote", "--tags", "origin", `refs/tags/${tag}`]);
  if (remote.stdout) throw new ReleaseStop(`tag ${tag} はもうあります。版を上げてください`);
}

/** 3. 単価を確かめた日 (src/prices.ts の checkedOn) が 30 日以内であること */
export function checkPriceDates(source, now = new Date(), maxDays = MAX_PRICE_AGE_DAYS) {
  const dates = [...source.matchAll(/checkedOn:\s*"(\d{4}-\d{2}-\d{2})"/g)].map((m) => m[1]);
  if (dates.length === 0) throw new ReleaseStop("src/prices.ts に checkedOn がありません");
  const old = dates.filter((d) => {
    const t = Date.parse(`${d}T00:00:00Z`);
    return Number.isNaN(t) || now.getTime() - t > maxDays * 86400000; // 日付として読めないものも古い扱い
  });
  if (old.length > 0) {
    throw new ReleaseStop(`単価を確かめた日が ${maxDays} 日より古いものがあります (${[...new Set(old)].join(", ")})。公式の価格表で確かめ直し、src/prices.ts の単価と checkedOn を直してください`);
  }
  return dates;
}

/** CHANGELOG の、その版の節 (Release の説明に使う) */
export function changelogSection(changelog, version) {
  const lines = changelog.split("\n");
  const start = lines.findIndex((l) => l.startsWith(`## ${version} `) || l === `## ${version}`);
  if (start < 0) return null;
  const end = lines.findIndex((l, i) => i > start && l.startsWith("## "));
  return lines.slice(start + 1, end < 0 ? undefined : end).join("\n").trim();
}

const CJS_SMOKE = `
const { createAiClient, createFakeAi, isAiError } = require("@harmony/ai-client");
(async () => {
  const ai = createAiClient({ getSecret: () => null, providers: { "*": createFakeAi([{ object: { tags: [{ name: "旅行" }] } }, { error: "overloaded" }]) }, maxRetries: 0 });
  const ep = { provider: "anthropic", model: "claude-opus-5-6" };
  const r = await ai.call({ modelEndpoint: ep, messages: [{ role: "user", content: "x" }], responseFormat: { kind: "json" } });
  const e = await ai.call({ modelEndpoint: ep, messages: [{ role: "user", content: "x" }] }).catch((x) => x);
  if (r.object.tags[0].name !== "旅行" || !isAiError(e) || e.code !== "overloaded") throw new Error("require: 答えが違う");
  console.log("require OK", JSON.stringify(r.object), e.code);
})().catch((e) => { console.error(e); process.exit(1); });
`;
const ESM_SMOKE = `
import { createAiClient, createFakeAi, isAiError } from "@harmony/ai-client";
const ai = createAiClient({ getSecret: () => null, providers: { "*": createFakeAi([{ text: "こんにちは" }, { error: "missing_key" }]) } });
const ep = { provider: "openai", model: "gpt-test" };
const r = await ai.call({ modelEndpoint: ep, messages: [{ role: "user", content: "x" }] });
const e = await ai.call({ modelEndpoint: ep, messages: [{ role: "user", content: "x" }] }).catch((x) => x);
if (r.text !== "こんにちは" || !isAiError(e) || e.code !== "missing_key") throw new Error("import: 答えが違う");
console.log("import OK", r.text, e.code);
`;
const TS_SMOKE = `
import { createAiClient, createFakeAi, isAiError, resolveModelEndpoint, checkResponseSchema, BUILTIN_PRICES, estimateCost,
  type AiUsageStore, type AiObjectResult, type AiTextResult, type AiErrorCode, type ModelEndpoint } from "@harmony/ai-client";
const usageStore: AiUsageStore = { check: () => ({ allowed: true }), record: () => {} };
export async function main(signal: AbortSignal): Promise<string> {
  const ai = createAiClient({ getSecret: () => null, usageStore, providers: { "*": createFakeAi({ object: { tags: [{ name: "旅行" }] } }) } });
  const projectCatalog: { modelEndpoints: Record<string, ModelEndpoint> } = { modelEndpoints: { m: { provider: "anthropic", model: "claude-opus-5-6" } } };
  const schema = { type: "object", properties: { tags: { type: "array", items: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } } }, required: ["tags"] };
  try {
    const r: AiObjectResult<{ tags: { name: string }[] }> = await ai.call<{ tags: { name: string }[] }>({
      modelEndpoint: resolveModelEndpoint("m", projectCatalog), messages: [{ role: "user", content: "x" }],
      responseFormat: { kind: "structuredObject", name: "TagSuggestResult", schema }, timeoutMs: 20_000, signal, purpose: "tag-suggest",
    });
    const t: AiTextResult = await ai.call({ modelEndpoint: projectCatalog.modelEndpoints.m, messages: [{ role: "user", content: "x" }] });
    const code: AiErrorCode = "overloaded";
    return r.object.tags[0].name + t.text + code + checkResponseSchema(schema).length + BUILTIN_PRICES.length + String(estimateCost({ provider: "a", model: "b", usage: null }).usd);
  } catch (e) {
    if (isAiError(e)) return e.code;
    throw e;
  }
}
`;

/** 空のフォルダで、使う側と同じ形で入れて動かす。既定の設定の npm のまま (利用者の .npmrc を読まない) */
export function consumerCheck({ tgzPath, log }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-client-consumer-"));
  const userRc = path.join(dir, ".empty-user-npmrc");
  const globalRc = path.join(dir, ".empty-global-npmrc");
  fs.writeFileSync(userRc, "");
  fs.writeFileSync(globalRc, "");
  const env = { ...process.env };
  const cache = env.npm_config_cache ?? env.NPM_CONFIG_CACHE;
  for (const k of Object.keys(env)) if (/^npm_config_/i.test(k)) delete env[k];
  Object.assign(env, { npm_config_userconfig: userRc, npm_config_globalconfig: globalRc }, cache ? { npm_config_cache: cache } : {});
  const exec = (cmd, args) => run(cmd, args, { cwd: dir, env, log });
  try {
    fs.mkdirSync(path.join(dir, "vendor"));
    const tgzName = path.basename(tgzPath);
    fs.copyFileSync(tgzPath, path.join(dir, "vendor", tgzName));
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "consumer", version: "1.0.0", private: true }, null, 2));
    const npmVersion = exec("npm", ["--version"]).stdout;
    // 課題の条件は npm 12 (URL の依存を既定で断る版) の既定のままで入ること
    if (Number(npmVersion.split(".")[0]) < MIN_NPM_MAJOR) throw new ReleaseStop(`npm ${npmVersion} では確かめになりません (npm ${MIN_NPM_MAJOR} 以上で流してください)`);
    exec("npm", ["install", "--no-audit", "--no-fund", `./vendor/${tgzName}`]);
    const dep = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).dependencies?.["@harmony/ai-client"];
    if (!dep?.startsWith("file:vendor/")) throw new ReleaseStop(`package.json の依存が file:vendor/… になっていません (${dep})`);
    fs.rmSync(path.join(dir, "node_modules"), { recursive: true, force: true });
    exec("npm", ["ci", "--no-audit", "--no-fund"]);
    fs.writeFileSync(path.join(dir, "smoke.cjs"), CJS_SMOKE);
    fs.writeFileSync(path.join(dir, "smoke.mjs"), ESM_SMOKE);
    const cjs = exec("node", ["smoke.cjs"]).stdout;
    const esm = exec("node", ["smoke.mjs"]).stdout;
    // 型: TypeScript 5.6・module commonjs・strict・skipLibCheck を切る
    exec("npm", ["install", "--no-audit", "--no-fund", "--no-save", `typescript@${CONSUMER_TYPESCRIPT}`, "@types/node@22"]);
    fs.writeFileSync(path.join(dir, "smoke.ts"), TS_SMOKE);
    fs.writeFileSync(
      path.join(dir, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { module: "commonjs", target: "ES2022", strict: true, skipLibCheck: false, noEmit: true, types: ["node"] }, files: ["smoke.ts"] }, null, 2),
    );
    const tsVersion = exec(path.join(dir, "node_modules", ".bin", "tsc"), ["--version"]).stdout;
    exec(path.join(dir, "node_modules", ".bin", "tsc"), ["-p", "tsconfig.json"]);
    return { npmVersion, tsVersion, dependency: dep, cjs, esm };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export async function main(argv = process.argv.slice(2)) {
  const dryRun = argv.includes("--dry-run") || argv.includes("--allow-branch");
  const allowBranch = argv.includes("--allow-branch");
  const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8"));
  const version = pkg.version;
  const tag = `ai-client-v${version}`;
  const outDir = path.join(root, ".tmp", "release");
  fs.mkdirSync(outDir, { recursive: true });
  const logFile = path.join(outDir, `ai-client-${version}.log`);
  fs.writeFileSync(logFile, `release:ai-client ${tag} ${new Date().toISOString()}${dryRun ? " (dry-run)" : ""}\n`);
  const log = (s) => fs.appendFileSync(logFile, `${s}\n`);
  const step = (s) => {
    console.log(`・${s}`);
    log(`\n## ${s}`);
  };
  const exec = (cmd, args, o = {}) => run(cmd, args, { log, ...o });

  step("main で、作業の変更が無いこと");
  const { commit } = checkGit({ exec, allowBranch });
  step(`同じ版 (${tag}) がまだ無いこと`);
  checkVersionFree({ exec, tag });
  step(`単価を確かめた日が ${MAX_PRICE_AGE_DAYS} 日以内であること`);
  const dates = checkPriceDates(fs.readFileSync(path.join(pkgDir, "src", "prices.ts"), "utf8"));
  const notes = changelogSection(fs.readFileSync(path.join(pkgDir, "CHANGELOG.md"), "utf8"), version);
  if (!notes) throw new ReleaseStop(`CHANGELOG.md に「## ${version}」の節がありません`);
  if (!/使う側で直すこと/.test(notes)) throw new ReleaseStop(`CHANGELOG.md の ${version} に「使う側で直すこと」がありません (無ければ「無し」と書く)`);
  step("依存・型検査・試験");
  exec("npm", ["ci", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: pkgDir });
  exec("npx", ["tsc", "--noEmit", "-p", "tsconfig.json"], { cwd: pkgDir });
  exec("npx", ["vitest", "run", "--reporter=dot"], { cwd: pkgDir });
  step("npm pack");
  for (const f of fs.readdirSync(pkgDir)) if (f.endsWith(".tgz")) fs.rmSync(path.join(pkgDir, f));
  exec("npm", ["run", "build"], { cwd: pkgDir });
  const packJson = JSON.parse(exec("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", outDir], { cwd: pkgDir }).stdout);
  // npm 10 は配列、npm 12 は名前をキーにした object で返す
  const packed = Array.isArray(packJson) ? packJson[0] : packJson[pkg.name] ?? Object.values(packJson)[0];
  const tgzPath = path.join(outDir, packed.filename);
  const files = packed.files.map((f) => f.path);
  if (files.some((f) => f.startsWith("src/") || f.startsWith("test/") || f.includes("node_modules"))) throw new ReleaseStop(`tgz に要らないファイルが入っています: ${files.join(", ")}`);
  for (const need of ["dist/index.js", "dist/index.d.ts", "README.md", "CHANGELOG.md"]) {
    if (!files.includes(need)) throw new ReleaseStop(`tgz に ${need} がありません`);
  }
  const sha = crypto.createHash("sha256").update(fs.readFileSync(tgzPath)).digest("hex");
  const shaPath = `${tgzPath}.sha256`;
  fs.writeFileSync(shaPath, `${sha}  ${path.basename(tgzPath)}\n`);
  step("空のフォルダで入れて動かす (npm install / npm ci / require / import / TypeScript 5.6)");
  const consumer = consumerCheck({ tgzPath, log });
  const summary = [
    `版: ${tag} (commit ${commit})`,
    `tgz: ${path.relative(root, tgzPath)} (${packed.size} bytes, ${files.length} files)`,
    `sha256: ${sha}`,
    `単価を確かめた日: ${[...new Set(dates)].join(", ")}`,
    `npm ${consumer.npmVersion}: npm install → ${consumer.dependency} / npm ci OK`,
    consumer.cjs,
    consumer.esm,
    `${consumer.tsVersion} (module commonjs・strict・skipLibCheck: false): 型検査 OK`,
  ];
  log(`\n## まとめ\n${summary.join("\n")}`);
  for (const s of summary) console.log(`  ${s}`);
  if (dryRun) {
    console.log(`\n--dry-run のため Release は作りません。記録: ${path.relative(root, logFile)}`);
    return { tag, tgzPath, sha, consumer, released: false };
  }
  step(`gh release create ${tag}`);
  const body = `${notes}\n\n## 入れ方\n\n\`\`\`bash\nmkdir -p vendor\ncurl -fsSLo vendor/${path.basename(tgzPath)} \\\n  https://github.com/csilost2001/harmony/releases/download/${tag}/${path.basename(tgzPath)}\nnpm install ./vendor/${path.basename(tgzPath)}\n\`\`\`\n\nsha256: \`${sha}\`\n\n手順の全文: packages/ai-client/README.md`;
  const notesFile = path.join(outDir, `ai-client-${version}-notes.md`);
  fs.writeFileSync(notesFile, body);
  exec("gh", ["release", "create", tag, tgzPath, shaPath, "--target", commit, "--title", `@harmony/ai-client ${version}`, "--notes-file", notesFile]);
  console.log(`\nRelease ${tag} を作りました。記録: ${path.relative(root, logFile)}`);
  return { tag, tgzPath, sha, consumer, released: true };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((e) => {
    if (e instanceof ReleaseStop) {
      console.error(`\n✗ 止めました (Release は作っていません): ${e.message}`);
      process.exit(1);
    }
    console.error(e);
    process.exit(1);
  });
}
