/** npm run setup の、判断の部分 (副作用なし)。scripts/setup.mjs が使う。試験: scripts/verify/test.mjs */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** "v22.3.1" → [22, 3, 1] */
export const parseVersion = (v) => String(v).replace(/^v/, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
export function versionAtLeast(actual, min) {
  const a = parseVersion(actual), b = parseVersion(min);
  for (let i = 0; i < 3; i++) { if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0); }
  return true;
}

/** 必要な Node の版 (package.json の engines。無ければ 26。.nvmrc と engines を置いた今は、この既定はほぼ使われない) */
export function requiredNode(pkg) {
  const m = /(\d+(?:\.\d+){0,2})/.exec(pkg?.engines?.node ?? "");
  return m ? m[1] : "26";
}

/** やることの計画: 何がそろっていて、何をするか */
export function planSetup({ root, nodeVersion, pkg, has, sample, skipInstall }) {
  const steps = [];
  const problems = [];
  const need = requiredNode(pkg);
  if (!versionAtLeast(nodeVersion, need)) problems.push(`Node.js ${need} 以上が必要です (いま: ${nodeVersion})`);
  if (!has("node_modules") && !skipInstall) steps.push({ id: "install", label: "依存パッケージを入れる (npm install)" });
  else if (!has("node_modules")) problems.push("node_modules がありません (npm install が必要です)");
  if (!has("shared/dist/index.js")) steps.push({ id: "build-shared", label: "共有パッケージをビルドする (@harmony/shared)" });
  if (!has("workspaces")) steps.push({ id: "mkdir-workspaces", label: "workspaces/ フォルダを作る (利用者の設計の置き場所)" });
  if (sample) {
    if (!has(`examples/${sample}/harmony.json`)) problems.push(`サンプル「${sample}」が、examples/ にありません`);
    else if (!has(`workspaces/${sample}`)) steps.push({ id: "copy-sample", label: `サンプル「${sample}」を workspaces/${sample} に複製する` });
  }
  return { steps, problems, root: path.resolve(root) };
}

export function fileExists(root) { return (rel) => fs.existsSync(path.join(root, rel)); }

/** engines の下限 (">=26" → "26"。"^22.22.2 || >=26" のように複数ならいちばん小さい数。読めなければ null) */
export function requiredEngine(pkg, name) {
  const nums = [...String(pkg?.engines?.[name] ?? "").matchAll(/(\d+(?:\.\d+){0,2})/g)].map((m) => m[1]);
  if (nums.length === 0) return null;
  return nums.reduce((lo, n) => (versionAtLeast(lo, n) ? n : lo));
}

/** .nvmrc の中身 ("26"・"v26.1.0") から Node のメジャーを取る。"lts/*"・"node" のように数字で決まらないものは null */
export function nvmrcMajor(nvmrc) {
  const m = /^v?(\d+)(?:\.|$)/.exec(String(nvmrc ?? "").trim());
  return m ? Number(m[1]) : null;
}

const majorOf = (v) => parseVersion(v)[0];

/** 同じメジャーの新しいパッチが出てから、失敗にせず知らせにとどめる日数 (上流の image が追いつくまで) */
export const PATCH_GRACE_DAYS = 14;

/**
 * 動かしている Node と npm が、そろっているかの判定 (副作用なし)。
 *   nodeVersion / npmVersion  いま動いている版 ("v26.13.0" / "12.2.1")
 *   nvmrc                     .nvmrc の中身 (無ければ省略)
 *   pkg                       ルートの package.json (engines を見る)
 *   releases                  https://nodejs.org/dist/index.json の配列 ({ version, lts, npm })。ネットワークを使わない検査では省略
 *   latestNpm                 `npm view npm version` の結果。同上
 *   includeNodeEngines        false なら「Node が engines 未満」を出さない (planSetup が先に言うので、重複させないため)
 *   nvmrcAsProblem            true なら「Node のメジャーが .nvmrc と違う」を知らせでなく問題にする (npm run check:deps -- runtime 用)
 *   now                       いまの時刻 (ミリ秒。試験用)。同じメジャーの新しいパッチが出てから PATCH_GRACE_DAYS 日までは、
 *                             上流の image (typescript-node など) が追いついていないことがあるので、知らせにとどめる
 * 戻り値: { problems: 直すべきこと, notices: 知らせ }
 */
export function runtimeFindings({ nodeVersion, npmVersion, nvmrc, pkg, releases, latestNpm, includeNodeEngines = true, nvmrcAsProblem = false, now = Date.now() }) {
  const problems = [];
  const notices = [];
  const needNode = requiredEngine(pkg, "node");
  const needNpm = requiredEngine(pkg, "npm");
  if (includeNodeEngines && needNode && !versionAtLeast(nodeVersion, needNode)) {
    problems.push(`Node.js ${needNode} 以上が必要です (いま: ${nodeVersion})`);
  }
  if (npmVersion && needNpm && !versionAtLeast(npmVersion, needNpm)) {
    problems.push(`npm ${needNpm} 以上が必要です (いま: ${npmVersion})。npm install -g npm@latest で上げてください。古い npm で npm install すると、package-lock.json の libc の欄が消えるなど、lock が書き換わります`);
  }
  const want = nvmrcMajor(nvmrc);
  if (want !== null && majorOf(nodeVersion) !== want) {
    (nvmrcAsProblem ? problems : notices).push(`動いている Node (${nodeVersion}) が、.nvmrc (${want}) と違います。nvm use で合わせてください。VS Code から開いた端末は VS Code を起動したときの環境を引き継ぐので、直らなければ VS Code を開き直してください`);
  }
  if (Array.isArray(releases) && releases.length > 0) {
    const lts = releases.filter((r) => r.lts).map((r) => majorOf(r.version));
    const newestLts = lts.length ? Math.max(...lts) : null;
    if (want !== null && newestLts !== null && newestLts > want) {
      problems.push(`新しい LTS のメジャー (Node ${newestLts}) が出ています (.nvmrc は ${want})。docs/setup/dev-containers.md の「Node のメジャーを上げる手順」に沿って上げてください`);
    }
    const same = releases.filter((r) => majorOf(r.version) === majorOf(nodeVersion));
    const newest = same.map((r) => r.version).reduce((hi, v) => (hi === null || !versionAtLeast(hi, v) ? v : hi), null);
    if (newest && !versionAtLeast(nodeVersion, newest)) {
      // いまの版より新しいパッチのうち、いちばん早く出たものからの日数 (日付が無ければ猶予なし)
      const firstNewer = same.filter((r) => !versionAtLeast(nodeVersion, r.version)).map((r) => Date.parse(r.date)).filter(Number.isFinite);
      const days = firstNewer.length ? (now - Math.min(...firstNewer)) / 86400000 : Infinity;
      const msg = `動いている Node (${nodeVersion}) が、同じメジャーの最新 (${newest}) より古いです。ホストは nvm install ${majorOf(nodeVersion)} で入れ直し、Dev Containers は Rebuild Container (Without Cache) してください`;
      if (days <= PATCH_GRACE_DAYS) notices.push(`${msg} (新しいパッチが出て ${Math.floor(days)} 日。Dev Containers の元の image が追いつくまで、${PATCH_GRACE_DAYS} 日は知らせにとどめます)`);
      else problems.push(msg);
    }
  }
  if (latestNpm && npmVersion && !versionAtLeast(npmVersion, latestNpm)) {
    problems.push(`npm (${npmVersion}) が最新 (${latestNpm}) より古いです。npm install -g npm@latest で上げてください (Dev Containers は Rebuild Without Cache)`);
  }
  return { problems, notices };
}

/** package.json の engines (node / npm) を、動かしている版が満たすか。npm run check:deps の engines 項目が使う。{ ok, lines } */
export function enginesCheck({ nodeVersion, npmVersion, pkg }) {
  const needNode = requiredEngine(pkg, "node");
  const needNpm = requiredEngine(pkg, "npm");
  const lines = [needNode ? `engines.node = ${pkg.engines.node}、動かしている Node = ${String(nodeVersion).replace(/^v/, "")}` : "package.json に engines.node がありません"];
  if (needNpm) lines.push(`engines.npm = ${pkg.engines.npm}、動かしている npm = ${npmVersion ?? "(読めません)"}`);
  const nodeOk = !!needNode && versionAtLeast(nodeVersion, needNode);
  const npmOk = !needNpm || (!!npmVersion && versionAtLeast(npmVersion, needNpm));
  return { ok: nodeOk && npmOk, lines };
}

// ─── 診断の拡張 (#1557 の 96): 依存のそろい・作業フォルダごとの口・ディスクの空き ───────────────
// どれも読むだけ (ネットワークは使わない)。判断の部分は副作用なし、読み出しは collectDependencyFacts / freeBytesOf。

/** ディスクの空きの目安 (これ未満なら知らせる) */
export const MIN_FREE_BYTES = 2 * 1024 ** 3;

/** shared/src の中でいちばん新しい更新時刻 (試験用の *.test.ts は dist に出ないので数えない)。無ければ 0 */
function newestSourceMs(dir) {
  let newest = 0;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) newest = Math.max(newest, newestSourceMs(full));
    else if (e.name.endsWith(".ts") && !e.name.endsWith(".test.ts")) {
      try { newest = Math.max(newest, fs.statSync(full).mtimeMs); } catch { /* 読めなければ飛ばす */ }
    }
  }
  return newest;
}

/** Playwright の、ブラウザの置き場 (PLAYWRIGHT_BROWSERS_PATH があればそこ。無ければ OS ごとの既定) */
export function playwrightBrowsersDir({ env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  const custom = env.PLAYWRIGHT_BROWSERS_PATH;
  if (custom && custom !== "0") return custom;
  if (platform === "win32") return path.join(env.LOCALAPPDATA || path.join(home, "AppData", "Local"), "ms-playwright");
  if (platform === "darwin") return path.join(home, "Library", "Caches", "ms-playwright");
  return path.join(env.XDG_CACHE_HOME || path.join(home, ".cache"), "ms-playwright");
}

/**
 * 依存の事実を、ファイルから読む (読めないものは null / 0)。
 * playwright: 入っている playwright-core が要る chromium の revision (browsers.json) と、置き場にあるフォルダの名前
 */
export function collectDependencyFacts(root, { env, platform, home } = {}) {
  const exists = (rel) => fs.existsSync(path.join(root, rel));
  const mtime = (rel) => { try { return fs.statSync(path.join(root, rel)).mtimeMs; } catch { return 0; } };
  let playwright = null;
  for (const dir of [path.join(root, "node_modules", "playwright-core"), path.join(root, "frontend", "node_modules", "playwright-core")]) {
    try {
      const list = JSON.parse(fs.readFileSync(path.join(dir, "browsers.json"), "utf8")).browsers ?? [];
      const revision = list.find((b) => b.name === "chromium")?.revision;
      const version = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).version;
      let installed = [];
      try { installed = fs.readdirSync(playwrightBrowsersDir({ env, platform, home })); } catch { /* 置き場が無い = 何も入っていない */ }
      if (revision) { playwright = { version, revision: String(revision), installed }; break; }
    } catch { /* 次の場所へ */ }
  }
  return {
    hasNodeModules: exists("node_modules"),
    sharedDistMs: mtime("shared/dist/index.js"),
    sharedSrcMs: newestSourceMs(path.join(root, "shared", "src")),
    playwright,
  };
}

/**
 * 依存のそろいの判定 (副作用なし)。戻り値の problems は、それぞれ「何が・どう直すか」を 1 文にしたもの。
 *   { id, text } id: node-modules / shared-dist / shared-stale / playwright-browser
 */
export function dependencyFindings({ hasNodeModules, sharedDistMs, sharedSrcMs, playwright }) {
  const problems = [];
  if (!hasNodeModules) {
    problems.push({ id: "node-modules", text: "node_modules がありません。直し方: npm ci (または npm install)" });
    return problems; // 入っていなければ、ほかは見られない
  }
  if (!sharedDistMs) {
    problems.push({ id: "shared-dist", text: "shared/dist (@harmony/shared のビルド) がありません。直し方: npm run build --workspace=@harmony/shared" });
  } else if (sharedSrcMs > sharedDistMs) {
    problems.push({ id: "shared-stale", text: "shared/dist が shared/src より古いです (型検査が古い型を見て失敗します)。直し方: npm run build --workspace=@harmony/shared" });
  }
  if (playwright) {
    const names = [`chromium-${playwright.revision}`, `chromium_headless_shell-${playwright.revision}`];
    if (!playwright.installed.some((n) => names.includes(n))) {
      problems.push({ id: "playwright-browser", text: `Playwright ${playwright.version} に合うブラウザ (chromium ${playwright.revision}) が入っていません (E2E・画面の確認が起動しません)。直し方: npx playwright install chromium` });
    }
  }
  return problems;
}

/** ディスクの空き (バイト。取れなければ undefined) が少ないときの知らせ。足りていれば・取れなければ null */
export function diskNotice(freeBytes, minBytes = MIN_FREE_BYTES) {
  if (typeof freeBytes !== "number" || !Number.isFinite(freeBytes) || freeBytes >= minBytes) return null;
  const gb = (n) => (n / 1024 ** 3).toFixed(1);
  return `作業フォルダのある所の空きが少ないです (${gb(freeBytes)} GB。目安は ${gb(minBytes)} GB 以上)。node_modules・ビルド・E2E の一時ファイルで足りなくなることがあります。直し方: 不要なファイルを消す (npm run clean:tmp で .tmp/ を掃除できます)`;
}

/** 作業フォルダのある所の空きバイト数 (fs.statfs。取れない環境では undefined) */
export async function freeBytesOf(dir) {
  try {
    const st = await fs.promises.statfs(dir);
    return Number(st.bavail) * Number(st.bsize);
  } catch {
    return undefined;
  }
}

/** 口の使用の知らせ。ports: [{ port, name, busy }]。使われている口を、その番号で知らせる */
export function portNotices(ports) {
  const busy = ports.filter((p) => p.busy);
  if (busy.length === 0) return [];
  return [`この作業フォルダの口 ${busy.map((p) => `${p.port} (${p.name})`).join("・")} は、すでに使われています (起動済みなら、そのまま使えます。止めるには npm run kill。口を変えるには DESIGNER_MCP_PORT・VITE_PORT)`];
}
