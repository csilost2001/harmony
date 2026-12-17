#!/usr/bin/env node
// これは生成物。手で直さない (元は client/src/html-qa.mjs。作り直し: npm run build:client)
//
// html-qa の薄いクライアント (配るのは 1 ファイル・実行時の依存なし)。議題の JSON をハブへ送り、ハブが HTML を作る。回答をハブから受け取る。
//
//   node html-qa.mjs init    [--hub-url URL] [--project 名] [--skill-dir DIR]
//                                                              SKILL.md・REFERENCE.md と自分自身を DIR (既定 .claude/skills/html-qa/) に置き、ハブを探して接続する
//   node html-qa.mjs pair    [--hub-url URL] [--project 名]   ハブを探して接続を依頼し、ハブの画面での承認を待つ
//   node html-qa.mjs publish <議題フォルダ>                    版ごとの JSON (vN.json) か Markdown (vN.md) をハブへ送る (変わった版と最新版)。開く URL を出す
//   node html-qa.mjs check   <議題フォルダ>                    検査だけ (保存しない)
//   node html-qa.mjs wait    [議題フォルダ] [--timeout-min 分]  回答を待ち、届いたらローカルに書いて表示する (既定は時間切れなし。
//                                                              議題フォルダを省くと、すべての議題の回答と、画面からの指示を待つ)
//   node html-qa.mjs unwait [議題フォルダ]                        このプロジェクトの待ち受けだけを止める
//   node html-qa.mjs drop <ファイル> [--name 名前]                 秘密の入った小さなファイルを、1 回だけ受け取れる形でスマホに渡す
//   node html-qa.mjs close <議題フォルダ> [--reopen]              もう答えを待っていない議題を、一覧から片付ける (中身は残る)
//   node html-qa.mjs launch --name 名前 [--prompt 文] [--resume [ID|last]]  新しいセッションの起動・会話の開き直しを、利用者に頼む (画面で認めてもらう)
//   node html-qa.mjs allow on|off                               確認なしで動かしてよい安全な許可を、設定に入れる・外す
//   node html-qa.mjs listen on|off                              待ち受けを止めたままにしないフック (Stop) を出し入れする
//   node html-qa.mjs hook                                       Claude Code の UserPromptSubmit hook (未読の回答を発言に添える)
//   node html-qa.mjs status                                     ハブ・接続・議題の状態
//   node html-qa.mjs update                                     ハブと版が違えば、自分自身と SKILL.md・REFERENCE.md をハブのものに取り替える (sha256 を確かめる)
//
// ローカルに置くもの: .tmp/html-qa/.hub.json ({ url, project, token, hubId }。0600。git に入れない) と、議題フォルダ .tmp/html-qa/<topic>/
// 終了コード: 0 成功 / 1 検査の誤り / 2 引数の誤り / 3 時間切れ / 4 トークンが違う・取り消された / 5 ハブを見つけたが利用者の確認が要る
//             6 ハブに届かない / 7 版 (apiVersion) が合わない

// client/src/html-qa.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// node_modules/notify-relay/push.mjs
var LIFE_MS = 5 * 6e4;

// node_modules/notify-relay/client.mjs
var FATAL = /* @__PURE__ */ new Set([401, 403, 404]);
async function* readEvents(body, hold = null) {
  try {
    const dec = new TextDecoder();
    let buf = "";
    for await (const chunk of body) {
      buf += dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        let event = "message", data = "";
        for (const line of block.split("\n")) {
          if (line.startsWith(":")) continue;
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) data += (data ? "\n" : "") + line.slice(5).trimStart();
        }
        if (!data && event === "message") continue;
        let parsed = null;
        try {
          parsed = data ? JSON.parse(data) : {};
        } catch {
          parsed = data;
        }
        yield { event, data: parsed };
      }
    }
  } finally {
    hold = null;
  }
}
function streamOpener({ url, headers = {}, fetch: f = globalThis.fetch }) {
  return async ({ signal } = {}) => {
    const res = await f(typeof url === "function" ? url() : url, { headers: { accept: "text/event-stream", ...typeof headers === "function" ? headers() : headers }, signal });
    if (!res.ok || !res.body) {
      try {
        await res.body?.cancel();
      } catch {
      }
      throw Object.assign(new Error(`流しを開けません (${res.status})`), { status: res.status, fatal: FATAL.has(res.status) });
    }
    return readEvents(res.body, res);
  };
}

// node_modules/notify-relay/wait.mjs
var RETRY = { minMs: 1e3, maxMs: 3e4 };
var sleep = (ms, signal) => new Promise((ok) => {
  if (signal?.aborted) return ok();
  const t = setTimeout(done, ms);
  function done() {
    clearTimeout(t);
    signal?.removeEventListener?.("abort", done);
    ok();
  }
  signal?.addEventListener?.("abort", done, { once: true });
});
async function waitForNudge({ open, drain: drain2, signal, log = () => {
}, minMs = RETRY.minMs, maxMs = RETRY.maxMs }) {
  let delay = minMs;
  const read = async () => {
    const got = await drain2();
    return Array.isArray(got) && got.length ? got : null;
  };
  let conn = null;
  const close = () => {
    try {
      conn?.abort();
    } catch {
    }
    conn = null;
  };
  const onAbort = () => close();
  signal?.addEventListener?.("abort", onAbort, { once: true });
  try {
    return await loop();
  } finally {
    close();
    signal?.removeEventListener?.("abort", onAbort);
  }
  async function loop() {
    while (!signal?.aborted) {
      let events;
      close();
      conn = new AbortController();
      try {
        events = await open({ signal: conn.signal });
      } catch (e) {
        if (signal?.aborted) break;
        if (e?.fatal) throw e;
        log(`流しを開けません。${Math.round(delay / 1e3)} 秒あけてつなぎ直します: ${e?.message ?? e}`);
        await sleep(delay, signal);
        delay = Math.min(maxMs, delay * 2);
        continue;
      }
      delay = minMs;
      try {
        const first = await read();
        if (first) return first;
        for await (const ev of events) {
          if (signal?.aborted) break;
          if (ev.event === "bye") {
            log("流しが寿命で閉じました。つなぎ直します");
            break;
          }
          if (ev.event !== "nudge") continue;
          const got = await read();
          if (got) return got;
        }
      } catch (e) {
        if (signal?.aborted) break;
        if (e?.fatal) throw e;
        log(`流しか読みが切れました。${Math.round(delay / 1e3)} 秒あけてつなぎ直します: ${e?.message ?? e}`);
        await sleep(delay, signal);
        delay = Math.min(maxMs, delay * 2);
        continue;
      }
      if (signal?.aborted) break;
      close();
      await sleep(delay, signal);
      delay = Math.min(maxMs, delay * 2);
    }
    return [];
  }
}

// client/src/html-qa.mjs
var VERSION = "0.4.1";
var API_VERSION = 2;
var CLIENT_HEADER = `${VERSION}/${API_VERSION}`;
var DEFAULT_ROOT = ".tmp/html-qa";
var NAME_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;
var RESERVED = /* @__PURE__ */ new Set(["api", "p", "projects", "assets", "client", "index.html"]);
var MAX_IMAGE = 8 * 1024 * 1024;
var MAX_DOC = 16 * 1024 * 1024;
var MAX_TEXT = 2e5;
var MAX_FILE = 1024 * 1024;
var MAX_DIFF = 3e5;
var MIME = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml" };
var SAME_PC = ["http://host.docker.internal:18190", "http://localhost:18190", "http://127.0.0.1:18190"];
var LAN_NAMES = ["html-qa.local", "html-qa.lan", "html-qa.home.arpa", "html-qa"];
var Stop = class extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
};
var out = (m) => console.log(m);
var warn = (m) => console.error(m);
var rel = (f) => path.relative(process.cwd(), f).split(path.sep).join("/") || ".";
var cfgFile = (root) => path.join(root, ".hub.json");
var IN_CONTAINER = (() => {
  try {
    return fs.existsSync("/.dockerenv") || fs.existsSync("/run/.containerenv");
  } catch {
    return false;
  }
})();
function inContainerUrl(url) {
  if (!IN_CONTAINER && process.env.HTML_QA_IN_CONTAINER !== "1") return url;
  try {
    const u = new URL(url);
    if (["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)) {
      u.hostname = "host.docker.internal";
      return u.origin;
    }
  } catch {
  }
  return url;
}
function readConfig(root) {
  try {
    const c = JSON.parse(fs.readFileSync(cfgFile(root), "utf8"));
    if (c && typeof c.url === "string" && typeof c.project === "string" && typeof c.token === "string") return { ...c, url: inContainerUrl(c.url) };
  } catch {
  }
  return null;
}
function writeConfig(root, c) {
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(cfgFile(root), `${JSON.stringify(c, null, 2)}
`, { mode: 384 });
  fs.chmodSync(cfgFile(root), 384);
}
var needConfig = (root) => {
  const c = readConfig(root);
  if (!c) throw new Stop(4, `ハブにまだ接続していません (${rel(cfgFile(root))} がありません)。先に node ${scriptRel()} pair を実行してください`);
  return c;
};
var scriptRel = () => rel(process.argv[1] || "html-qa.mjs");
function tokenAllowed(url, allowInsecureLan) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol === "https:") return true;
  const h = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return ["localhost", "127.0.0.1", "::1", "host.docker.internal"].includes(h) || allowInsecureLan === true;
}
async function call(url, method, p, { body, token, headers = {}, timeoutMs = 15e3 } = {}) {
  let res;
  try {
    res = await fetch(`${url}${p}`, {
      method,
      headers: { "X-Html-Qa-Client": CLIENT_HEADER, ...token ? { Authorization: `Bearer ${token}` } : {}, ...body !== void 0 ? { "Content-Type": "application/json" } : {}, ...headers },
      body: body !== void 0 ? JSON.stringify(body) : void 0,
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "error"
      // トークンを、リダイレクト先 (別のオリジン) へ持ち出さない
    });
  } catch (e) {
    throw new Stop(6, `ハブに届きません (${e?.cause?.code || e?.name || "error"})。ハブのコンテナが動いているか確かめてください (docker compose ps)
  ハブ: ${url}`);
  }
  let json = null;
  if (res.status !== 204) {
    try {
      json = await res.json();
    } catch {
    }
  }
  if (res.status === 426) throw new Stop(7, json?.error || "クライアントの版がハブと合いません。update で更新してください");
  if (res.status === 401 && token) throw new Stop(4, json?.error || "トークンが違うか、取り消されています。pair で接続し直してください");
  return { status: res.status, json };
}
var hubInfoCache = /* @__PURE__ */ new Map();
async function hubInfo(url, timeoutMs = 5e3) {
  if (hubInfoCache.has(url)) return hubInfoCache.get(url);
  const r = await call(url, "GET", "/api/hub", { timeoutMs });
  if (r.status !== 200 || r.json?.name !== "html-qa") throw new Stop(6, `${url} は html-qa のハブではありません`);
  hubInfoCache.set(url, r.json);
  return r.json;
}
async function api(cfg, method, p, opts = {}) {
  if (!tokenAllowed(cfg.url, cfg.allowInsecureLan)) throw new Stop(2, `LAN の http:// のハブ (${cfg.url}) には、トークンを送りません。ハブを HTTPS にしてください`);
  const info = await hubInfo(cfg.url);
  if (info.apiVersion !== API_VERSION) throw new Stop(7, `ハブ (apiVersion ${info.apiVersion}) とクライアント (apiVersion ${API_VERSION}) の版が合いません。node ${scriptRel()} update で更新してください`);
  if (cfg.hubId && info.hubId !== cfg.hubId) throw new Stop(4, `接続先 (${cfg.url}) は、前に接続したハブと別のハブです。トークンは送りません。pair で接続し直してください`);
  noticeUpdate(info);
  outsideNotice();
  noteNotice();
  return call(cfg.url, method, p, { ...opts, token: cfg.token });
}
function updateAvailable(info) {
  const hub = info?.client;
  if (!hub || typeof hub !== "object" || !hub.files) return info?.version && info.version !== VERSION ? { from: VERSION, to: info.version, files: [] } : null;
  const mine = { "html-qa.mjs": fs.readFileSync(SELF()), "SKILL.md": localSkill(), "REFERENCE.md": localSkill("REFERENCE.md") };
  const files = Object.keys(mine).filter((n) => typeof hub.files[n] === "string" && (n === "REFERENCE.md" ? !mine[n] || sha256(mine[n]) !== hub.files[n] : mine[n] && sha256(mine[n]) !== hub.files[n]));
  return files.length ? { from: VERSION, to: hub.version || info.version, files, key: Object.values(hub.files).join(",") } : null;
}
var updateMessage = (u) => [
  `[html-qa] クライアントの更新があります (手元 v${u.from} → ハブ v${u.to}${u.files.length ? `。違うもの: ${u.files.join(" / ")}` : ""})。`,
  "  AI へ: 利用者に「html-qa のクライアントと手順書を、ハブの版に更新してよいか」を確かめてください。許可が出たら次を実行します (許可が無ければ実行しない。いまの作業はこのまま続けてよい):",
  `    node ${scriptRel()} update`,
  "  更新したら、取り替わったファイルを git に入れるよう利用者に伝えてください。"
].join("\n");
var noticeSink = warn;
var projectDir = () => path.resolve(process.env.CLAUDE_PROJECT_DIR || process.cwd());
var inside = (file, dir) => {
  const r = path.relative(dir, file);
  return r !== "" && !r.startsWith("..") && !path.isAbsolute(r);
};
function outsideNotice() {
  if (outsideNotice.done) return;
  outsideNotice.done = true;
  try {
    const proj = projectDir();
    if (inside(SELF(), proj) || fs.existsSync(path.join(proj, DEFAULT_SKILL_DIR, "html-qa.mjs"))) return;
    warn([
      `[html-qa] このプロジェクト (${proj}) に html-qa のスキルがありません。ほかの場所のクライアント (${SELF()}) を動かしています。`,
      "  AI へ: ほかのリポジトリの html-qa を使い続けないでください。利用者に「このプロジェクトに html-qa を導入してよいか」を確かめ、許可が出たら、プロジェクトのフォルダで次を実行します:",
      `    node ${scriptRel()} init`,
      "  (スキルと hook が置かれます。接続済みなら、承認はもう要りません)"
    ].join("\n"));
  } catch {
  }
}
function noticeUpdate(info) {
  if (noticeUpdate.done) return;
  noticeUpdate.done = true;
  try {
    const u = updateAvailable(info);
    if (u) noticeSink(updateMessage(u), u);
  } catch {
  }
}
async function probe(url) {
  try {
    const i = await hubInfo(url, 1500);
    return i;
  } catch {
    return null;
  }
}
async function findHub(root, given) {
  const explicit = given || process.env.HTML_QA_HUB_URL || readConfig(root)?.url;
  if (explicit) {
    const url = normUrl(explicit);
    const info = await probe(url);
    if (!info) throw new Stop(6, `ハブに届きません。ハブのコンテナが動いているか、URL が合っているか確かめてください
  ハブ: ${url}`);
    return { url, info };
  }
  for (const url of SAME_PC) {
    const info = await probe(url);
    if (info) return { url, info };
  }
  for (const name of LAN_NAMES) for (const url of [`https://${name}`, `http://${name}:18190`]) {
    const info = await probe(url);
    if (info) throw new Stop(5, `LAN の中にハブを見つけました (ハブの名前 ${info.hubName})。このハブでよければ、下の URL を --hub-url に付けてもう一度実行してください (利用者に確かめてから)
  ハブ: ${url}`);
  }
  throw new Stop(6, "ハブが見つかりません。ハブのコンテナを起動するか (docker compose up -d)、--hub-url でハブの URL を指定してください");
}
function normUrl(s) {
  let u;
  try {
    u = new URL(s);
  } catch {
    throw new Stop(2, `--hub-url が不正です: ${s}`);
  }
  if (!/^https?:$/.test(u.protocol)) throw new Stop(2, "--hub-url は http:// か https:// で始まる URL にしてください");
  return `${u.protocol}//${u.host}`;
}
async function cmdPair(root, opts) {
  const project = opts.project ?? readConfig(root)?.project ?? path.basename(process.cwd()).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 41);
  if (!NAME_RE.test(project) || RESERVED.has(project)) throw new Stop(2, "--project は英小文字・数字・ハイフンで 41 文字までにしてください (例: tax-app)");
  const { url, info } = await findHub(root, opts["hub-url"]);
  if (info.apiVersion !== API_VERSION) throw new Stop(7, `ハブ (apiVersion ${info.apiVersion}) とクライアント (apiVersion ${API_VERSION}) の版が合いません`);
  const allowInsecureLan = opts["allow-insecure-lan"] === true;
  if (!tokenAllowed(url, allowInsecureLan)) throw new Stop(2, `LAN の http:// のハブ (${url}) には接続しません (トークンが平文で流れるため)。ハブを HTTPS にしてください`);
  if (!opts.fromInit) outsideNotice();
  const r = await call(url, "POST", "/api/pair/request", { body: { project, clientVersion: VERSION, host: os.hostname() } });
  if (r.status !== 200) throw new Stop(r.status === 429 ? 3 : 2, `接続を依頼できませんでした: ${r.json?.error || r.status}`);
  let { requestId, pollSecret, code } = r.json;
  let reissued = 0;
  out(`ハブ「${info.hubName}」に、プロジェクト「${project}」の接続を依頼しました。`);
  out(`ハブの画面で、コードが同じことを確かめて「承認」を押してください (10 分で時間切れ)。コード: ${code}`);
  const urls = (r.json.urls || []).length ? r.json.urls : [`${url}/`];
  urls.forEach((u, i) => out(`  ${i === 0 ? "開く" : "LAN"}: ${u}`));
  const deadline = Date.now() + Math.min(Number(opts["timeout-min"] ?? 10), 10) * 6e4;
  const every = Number(process.env.HTML_QA_PAIR_POLL_MS) || 2e3;
  const cancel = async () => {
    try {
      await call(url, "POST", "/api/pair/cancel", { body: { requestId }, headers: { "X-Pair-Secret": pollSecret }, timeoutMs: 3e3 });
    } catch {
    }
  };
  const onInt = async () => {
    await cancel();
    process.exit(130);
  };
  const onTerm = async () => {
    await cancel();
    process.exit(143);
  };
  process.once("SIGINT", onInt);
  process.once("SIGTERM", onTerm);
  try {
    return await waitApproval();
  } finally {
    process.off("SIGINT", onInt);
    process.off("SIGTERM", onTerm);
  }
  async function waitApproval() {
    while (Date.now() < deadline) {
      await new Promise((res) => setTimeout(res, every));
      let s;
      try {
        s = await call(url, "GET", `/api/pair/status?requestId=${encodeURIComponent(requestId)}`, { headers: { "X-Pair-Secret": pollSecret } });
      } catch (e) {
        if (e.code === 6) continue;
        throw e;
      }
      if (s.status === 404) {
        if (reissued < 2) {
          let again = null;
          try {
            again = await call(url, "POST", "/api/pair/request", { body: { project, clientVersion: VERSION, host: os.hostname() } });
          } catch {
          }
          if (again?.status === 200 && again.json?.requestId) {
            reissued++;
            ({ requestId, pollSecret, code } = again.json);
            out(`ハブが、待っていた依頼を持っていませんでした (起動し直されたようです)。依頼を出し直しました。新しいコード: ${code}`);
            continue;
          }
        }
        throw new Stop(3, s.json?.error || "接続の依頼が見つかりません (時間切れ)。もう一度 pair を実行してください");
      }
      if (s.json?.state === "denied") throw new Stop(4, "ハブの画面で、接続が断られました");
      if (s.json?.state === "approved" && typeof s.json.token === "string") {
        if (typeof s.json.project === "string" && s.json.project && s.json.project !== project) out(`同じ名前のプロジェクトがほかのマシンにあるので、ハブでの名前は「${s.json.project}」になりました`);
        writeConfig(root, { url, project: typeof s.json.project === "string" && s.json.project ? s.json.project : project, token: s.json.token, hubId: info.hubId, ...allowInsecureLan ? { allowInsecureLan: true } : {} });
        out(`✓ 承認されました。設定を ${rel(cfgFile(root))} に書きました (トークンを含むので git に入れない・他人に渡さない)`);
        return 0;
      }
    }
    await cancel();
    throw new Stop(3, "承認を待ちましたが、時間切れになりました。もう一度 pair を実行してください");
  }
}
var versionsIn = (dir) => [...new Set(fs.readdirSync(dir).map((f) => f.match(/^v(\d+)\.(?:json|md)$/)).filter(Boolean).map((m) => Number(m[1])))].sort((a, b) => a - b);
function topicOf(dirArg) {
  if (!dirArg) throw new Stop(2, `議題フォルダを指定してください (例: node ${scriptRel()} publish .tmp/html-qa/<topic>)`);
  let dir = path.resolve(dirArg);
  if (fs.existsSync(dir) && fs.statSync(dir).isFile()) dir = path.dirname(dir);
  if (!fs.existsSync(dir) || !versionsIn(dir).length) throw new Stop(2, `${dirArg}: 議題フォルダ (v*.json か v*.md がある所) ではありません`);
  const topic = path.basename(dir);
  if (!NAME_RE.test(topic)) throw new Stop(2, `議題名「${topic}」はハブに送れません (英小文字・数字・ハイフンで 41 文字まで)`);
  return { dir, topic, root: path.dirname(dir) };
}
function embedImages(blocks, dir, errs) {
  for (const b of Array.isArray(blocks) ? blocks : []) {
    if (b?.type === "details") embedImages(b.blocks, dir, errs);
    if (b?.type !== "image" || typeof b.src !== "string" || /^(https?:|data:)/.test(b.src)) continue;
    const f = path.resolve(dir, b.src);
    const mime = MIME[path.extname(f).toLowerCase()];
    if (!fs.existsSync(f)) {
      errs.push(`image "${b.src}": ファイルがありません (${rel(f)})`);
      continue;
    }
    if (!mime) {
      errs.push(`image "${b.src}": 使えない形式です (${Object.keys(MIME).join(" ")})`);
      continue;
    }
    const size = fs.statSync(f).size;
    if (size > MAX_IMAGE) {
      errs.push(`image "${b.src}": ${(size / 1048576).toFixed(1)}MB は大きすぎます (8MB まで)`);
      continue;
    }
    b.src = `data:${mime};base64,${fs.readFileSync(f).toString("base64")}`;
  }
}
var SECRET_NAME_RE = /^(\.env(\..*)?|\.npmrc|\.netrc|\.pgpass|\.hub\.json|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|.*\.(pem|key|p12|pfx|keystore|jks)|.*(credential|secret)s?(\..*)?)$/i;
var SECRET_DIRS = /* @__PURE__ */ new Set([".git", ".ssh", ".aws", ".gnupg", ".kube", ".docker"]);
var isSecretPath = (p) => {
  const segs = String(p).split(/[\\/]+/).filter(Boolean);
  return segs.some((s) => SECRET_DIRS.has(s)) || SECRET_NAME_RE.test(segs[segs.length - 1] || "");
};
var QUESTION_TYPES = /* @__PURE__ */ new Set(["choice", "multi", "input", "scale", "rank", "review"]);
var isQuestionBlock = (b) => QUESTION_TYPES.has(b?.type) || b?.type === "app" && b.id != null;
var drop = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== void 0 && v !== null));
var kb = (n) => n < 10240 ? `${(n / 1024).toFixed(1)}KB` : `${Math.round(n / 1024)}KB`;
function readRef(p, where, errs) {
  const bad = (m) => {
    errs.push(`${where}: ${m}`);
    return null;
  };
  if (typeof p !== "string" || !p.trim()) return bad("file は文字列にしてください");
  const proj = fs.realpathSync(projectDir());
  const abs = path.resolve(proj, p);
  let st;
  try {
    st = fs.statSync(abs);
  } catch {
    return bad(`file "${p}" がありません (プロジェクトのフォルダからの相対パスで指定します)`);
  }
  if (!st.isFile()) return bad(`file "${p}" はファイルではありません`);
  const real = fs.realpathSync(abs);
  if (!inside(real, proj)) return bad(`file "${p}" はプロジェクトの外にあるので、埋め込みません`);
  if (isSecretPath(path.relative(proj, real))) return bad(`file "${p}" は秘密を含みうるファイルなので、埋め込みません`);
  if (st.size > MAX_FILE) return bad(`file "${p}" は ${kb(st.size)} あり、大きすぎます (${kb(MAX_FILE)} まで。lines で範囲を絞っても、読む前の大きさで止めます)`);
  const buf = fs.readFileSync(real);
  if (buf.includes(0)) return bad(`file "${p}" は文字のファイルではありません`);
  return buf.toString("utf8");
}
function lineRange(v) {
  if (v == null) return [1, Infinity];
  const m = String(v).trim().match(/^(\d+)(?:\s*-\s*(\d+)?)?$/);
  if (!m) return null;
  const a = Number(m[1]);
  const b = m[2] != null ? Number(m[2]) : /-/.test(String(v)) ? Infinity : a;
  return a >= 1 && b >= a ? [a, b] : null;
}
function parseCsv(text, sep) {
  const rows = [];
  let row = [], cell = "", q = false;
  const s = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          cell += '"';
          i++;
        } else q = false;
      } else cell += c;
    } else if (c === '"' && cell === "") q = true;
    else if (c === sep) {
      row.push(cell);
      cell = "";
    } else if (c === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((x) => x.trim() !== ""));
}
var EXPAND = {
  code: (b, ctx, w) => {
    if (b.file == null || b.code != null) return b;
    const text = readRef(b.file, w, ctx.errs);
    if (text == null) return b;
    const range = lineRange(b.lines);
    if (!range) {
      ctx.errs.push(`${w}: lines は "10-40" か "10" の形にしてください`);
      return b;
    }
    const all = text.replace(/\n$/, "").split("\n");
    const [from, to] = range;
    if (from > all.length) {
      ctx.errs.push(`${w}: lines の ${from} 行目は、file "${b.file}" (${all.length} 行) にありません`);
      return b;
    }
    const end = Math.min(to, all.length);
    const { file, lines, ...rest } = b;
    return { ...rest, code: all.slice(from - 1, end).join("\n"), lang: b.lang ?? (path.extname(file).slice(1).toLowerCase() || void 0), caption: b.caption ?? (lines != null ? `${file}:${from}${end > from ? `-${end}` : ""}` : file) };
  },
  text: (b, ctx, w) => {
    if (b.file == null || b.md != null) return b;
    const text = readRef(b.file, w, ctx.errs);
    if (text == null) return b;
    const { file, ...rest } = b;
    return { ...rest, md: text };
  },
  app: (b, ctx, w) => {
    if (b.file == null || b.html != null) return b;
    const text = readRef(b.file, w, ctx.errs);
    if (text == null) return b;
    const { file, ...rest } = b;
    return { ...rest, html: text };
  },
  table: (b, ctx, w) => {
    if (b.file == null || b.rows != null) return b;
    const text = readRef(b.file, w, ctx.errs);
    if (text == null) return b;
    const all = parseCsv(text, /\.tsv$/i.test(b.file) ? "	" : ",");
    if (!all.length) {
      ctx.errs.push(`${w}: file "${b.file}" に行がありません`);
      return b;
    }
    const max = Number.isInteger(b.maxRows) && b.maxRows > 0 ? b.maxRows : 200;
    const { file, maxRows, header, ...rest } = b;
    const head = header === false ? null : all[0];
    const body = head ? all.slice(1) : all;
    const cut = body.length > max;
    return drop({ ...rest, columns: b.columns ?? head ?? void 0, rows: body.slice(0, max), caption: b.caption ?? `${file}${cut ? ` (${body.length} 行のうち先頭 ${max} 行)` : ""}` });
  },
  diff: (b, ctx, w) => {
    const bad = (m) => {
      ctx.errs.push(`${w}: ${m}`);
      return b;
    };
    const args = ["diff", "--no-color", "--no-ext-diff", "--no-textconv"];
    if (b.staged === true) args.push("--cached");
    if (b.stat === true) args.push("--stat");
    if (b.base != null) {
      if (typeof b.base !== "string" || !/^[A-Za-z0-9_][A-Za-z0-9_./~^@{}-]{0,120}$/.test(b.base)) return bad('base は、ブランチ・コミットの名前にしてください (例: "main" "HEAD~1" "main...HEAD")');
      args.push(b.base);
    }
    const paths = b.paths == null ? [] : [].concat(b.paths);
    if (paths.some((p) => typeof p !== "string" || !p || p.startsWith("-"))) return bad("paths は、パスの文字列の配列にしてください");
    if (paths.some(isSecretPath)) return bad("paths に、秘密を含みうるファイルがあります");
    let text;
    try {
      text = execFileSync("git", [...args, "--", ...paths], { cwd: projectDir(), encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      return bad(`git diff が失敗しました: ${String(e.stderr || e.message).trim().split("\n")[0].slice(0, 200)}`);
    }
    if (b.stat !== true) text = text.split(/^(?=diff --git )/m).map((c) => {
      const m = c.match(/^diff --git a\/(.+?) b\/(.+)$/m);
      return m && (isSecretPath(m[1]) || isSecretPath(m[2])) ? `diff --git a/${m[1]} b/${m[2]}
(秘密を含みうるファイルなので、差分は省きました)
` : c;
    }).join("");
    if (text.length > MAX_DIFF) text = `${text.slice(0, MAX_DIFF)}
…(長すぎるため、以降を省きました。paths で範囲を絞ってください)`;
    const label = `git diff${b.staged === true ? " --cached" : ""}${b.base ? ` ${b.base}` : ""}${paths.length ? ` -- ${paths.join(" ")}` : ""}`;
    return drop({ type: "code", lang: b.stat === true ? void 0 : "diff", code: text.trim() ? text.replace(/\n$/, "") : "(差分はありません)", caption: b.caption ?? label });
  },
  // 案を比べて選ぶ: 比較の表と、選択の質問を、同じ options から作る
  decision: (b, ctx, w) => {
    if (!Array.isArray(b.options) || b.options.length < 2) {
      ctx.errs.push(`${w}: options が 2 つ以上必要です`);
      return b;
    }
    const opts = b.options.map((o) => typeof o === "string" ? { label: o } : o || {});
    const rich = opts.some((o) => o.md || o.pros?.length || o.cons?.length || o.tag);
    const q = drop({
      type: b.multi === true ? "multi" : "choice",
      id: b.id,
      q: b.q,
      md: b.md,
      required: b.required,
      ref: b.ref,
      allowOther: b.allowOther,
      options: opts.map((o) => drop({ value: o.value, label: o.label ?? o.title, md: rich ? void 0 : o.md, recommended: o.recommended }))
    });
    return rich ? [{ type: "compare", options: opts.map((o) => drop({ title: o.label ?? o.title, md: o.md, pros: o.pros, cons: o.cons, recommended: o.recommended, tag: o.tag })) }, q] : [q];
  },
  // 進めてよいかを聞く: 手順 (任意)・気をつけること (任意)・承認の質問
  approve: (b) => {
    const risks = b.risks == null ? [] : [].concat(b.risks);
    const allow = (b.allow == null ? [] : [].concat(b.allow)).filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim());
    return [
      ...typeof b.scope === "string" && b.scope.trim() ? [{ type: "note", kind: "info", title: "同意の対象 (この範囲だけ・1 回だけ)", md: b.scope }] : [],
      ...Array.isArray(b.steps) && b.steps.length ? [{ type: "steps", items: b.steps }] : [],
      ...risks.length ? [{ type: "note", kind: "warn", title: "気をつけること", md: risks.map((r) => `- ${r}`).join("\n") }] : [],
      ...allow.length ? [{ type: "note", kind: "warn", title: "「進めてよい」で、AI がこの操作をそのまま行えるようになります (1 つにつき 1 回・2 時間まで)", md: allow.map((r) => `- \`${r.replace(/`/g, "'")}\``).join("\n") }] : [],
      drop({
        type: "choice",
        id: b.id,
        q: b.q ?? "この内容で進めてよいですか?",
        md: b.md,
        required: b.required,
        ref: b.ref,
        allowOther: false,
        allow: allow.length ? allow : void 0,
        options: [{ value: "approve", label: "進めてよい", recommended: true }, { value: "revise", label: "直してから進める", md: "直す点を「補足を書く」に書いてください" }, { value: "stop", label: "やめる" }]
      })
    ];
  },
  // 進み具合の報告: 数のタイルと、終わったこと・進めていること・次にやること・止まっていること
  progress: (b) => {
    const groups = [["done", "終わったこと", "ok"], ["doing", "進めていること", "info"], ["next", "次にやること", "tip"], ["blocked", "止まっていること", "warn"]].map(([k, title, kind]) => ({ title, kind, items: b[k] == null ? [] : [].concat(b[k]) })).filter((g) => g.items.length);
    return [
      { type: "metrics", items: groups.map((g) => ({ label: g.title, value: String(g.items.length) })) },
      ...groups.map((g) => ({ type: "note", kind: g.kind, title: g.title, md: g.items.map((x) => `- ${x}`).join("\n") }))
    ];
  },
  // 作業の報告: やったこと・確かめたこと・確かめていないこと・気になること・次にやること (+ 変えたファイルの一覧)
  report: (b, ctx, w) => {
    const out2 = [["done", "やったこと", "ok"], ["verified", "確かめたこと", "ok"], ["unverified", "確かめていないこと", "warn"], ["risks", "気になること", "danger"], ["next", "次にやること", "tip"]].map(([k, title, kind]) => ({ title, kind, items: b[k] == null ? [] : [].concat(b[k]) })).filter((g) => g.items.length).map((g) => ({ type: "note", kind: g.kind, title: g.title, md: g.items.map((x) => `- ${x}`).join("\n") }));
    if (b.diff != null && b.diff !== false) out2.push(EXPAND.diff({ type: "diff", stat: true, ...typeof b.diff === "string" ? { base: b.diff } : {}, caption: "変えたファイル" }, ctx, w));
    return out2;
  },
  // 試験の結果: 数のタイルと、落ちた試験の一覧
  tests: (b) => {
    const fails = b.failures == null ? [] : [].concat(b.failures).map((f) => typeof f === "string" ? f : `**${f?.name ?? ""}**${f?.md ? ` — ${f.md}` : ""}`);
    const failed = Number.isFinite(b.failed) ? b.failed : fails.length;
    return [
      { type: "metrics", items: [{ label: "通った", value: String(b.passed ?? "-") }, { label: "落ちた", value: String(failed) }, ...b.skipped ? [{ label: "飛ばした", value: String(b.skipped) }] : []] },
      failed || fails.length ? drop({ type: "note", kind: "danger", title: "落ちた試験", md: fails.length ? fails.map((x) => `- ${x}`).join("\n") : "(一覧はありません)" }) : drop({ type: "note", kind: "ok", title: "すべて通りました", md: b.command ? `\`${b.command}\`` : "落ちた試験はありません" })
    ];
  },
  // 不具合の報告: 症状・原因・直し方・影響 (+ 再現の手順)
  bug: (b) => {
    const items = [["symptom", "症状"], ["cause", "原因"], ["fix", "直し方"], ["impact", "影響"]].filter(([k]) => b[k] != null && b[k] !== "").map(([k, label]) => [label, String(b[k])]);
    const repro = b.repro == null ? [] : [].concat(b.repro);
    return [...items.length ? [{ type: "kv", items }] : [], ...repro.length ? [{ type: "note", kind: "info", title: "再現の手順", md: repro.map((x, i) => `${i + 1}. ${x}`).join("\n") }] : []];
  },
  // 気になること (危険) の一覧: 大きさと対策。大きさが「高」の行に色を付ける
  risks: (b, ctx, w) => {
    if (!Array.isArray(b.items) || !b.items.length) {
      ctx.errs.push(`${w}: items が必要です ([{ title, level: "高" | "中" | "低", md: 対策 }])`);
      return b;
    }
    const items = b.items.map((x) => typeof x === "string" ? { title: x } : x || {});
    return { type: "table", columns: ["気になること", "大きさ", "対策"], rows: items.map((x) => [String(x.title ?? ""), String(x.level ?? "-"), String(x.md ?? "-")]), highlight: items.map((x, i) => /^(高|high)$/i.test(x.level ?? "") ? String(i) : null).filter(Boolean) };
  },
  // はい / いいえ
  yesno: (b) => drop({
    type: "choice",
    id: b.id,
    q: b.q,
    md: b.md,
    required: b.required,
    ref: b.ref,
    allowOther: false,
    options: [drop({ value: "yes", label: b.yes ?? "はい", recommended: b.recommended === "yes" || b.recommended === true ? true : void 0 }), drop({ value: "no", label: b.no ?? "いいえ", recommended: b.recommended === "no" ? true : void 0 })]
  }),
  // 案 × 観点 の表と、選択の質問 (id を省くと表だけ)
  matrix: (b, ctx, w) => {
    if (!Array.isArray(b.criteria) || !Array.isArray(b.options) || b.options.length < 2) {
      ctx.errs.push(`${w}: criteria (観点の配列) と、options (2 つ以上。[{ label, values: [], recommended }]) が必要です`);
      return b;
    }
    const table = { type: "table", columns: ["", ...b.criteria.map(String)], rows: b.options.map((o) => [`**${o?.label ?? ""}**${o?.recommended ? " (推奨)" : ""}`, ...b.criteria.map((_, i) => String(o?.values?.[i] ?? "-"))]), highlight: b.options.map((o, i) => o?.recommended ? String(i) : null).filter(Boolean) };
    if (b.id == null) return table;
    return [table, drop({ type: "choice", id: b.id, q: b.q, md: b.md, required: b.required, ref: b.ref, allowOther: b.allowOther, options: b.options.map((o) => drop({ value: o?.value, label: o?.label, recommended: o?.recommended })) })];
  },
  // 変更の確認: git diff をファイルごとに折りたたんで見せ、ファイルごとに採用・不採用・保留を聞く
  changes: (b, ctx, w) => {
    if (b.id == null) {
      ctx.errs.push(`${w}: id が必要です`);
      return b;
    }
    const d = EXPAND.diff({ type: "diff", base: b.base, paths: b.paths, staged: b.staged }, ctx, w);
    if (d.type !== "code") return b;
    const files = d.code.split(/^(?=diff --git )/m).filter((c) => c.startsWith("diff --git ")).map((c) => {
      const m = c.match(/^diff --git a\/(.+?) b\/(.+)$/m);
      return { name: m ? m[2] : "?", add: (c.match(/^\+(?!\+\+)/gm) || []).length, del: (c.match(/^-(?!--)/gm) || []).length, code: c.replace(/\n$/, "") };
    });
    if (!files.length) return { type: "note", kind: "info", md: `差分はありません (${d.caption})` };
    const MAX = 30;
    const shown = files.slice(0, MAX);
    const ids = /* @__PURE__ */ new Set();
    const idOf = (name, i) => {
      let id = name.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(-56) || "file";
      if (ids.has(id)) id = `${id.slice(-52)}-${i + 1}`;
      ids.add(id);
      return id;
    };
    return [
      ...shown.map((f) => ({ type: "details", title: `${f.name} (+${f.add} −${f.del})`, blocks: [{ type: "code", lang: "diff", code: f.code }] })),
      ...files.length > MAX ? [{ type: "note", kind: "warn", md: `ファイルが ${files.length} 個あるので、先頭の ${MAX} 個だけを出しました。paths で範囲を絞ってください` }] : [],
      drop({ type: "review", id: b.id, q: b.q ?? "変更を確かめてください", md: b.md ?? d.caption, required: b.required, ref: b.ref, items: shown.map((f, i) => ({ id: idOf(f.name, i), title: f.name, md: `+${f.add} −${f.del}` })) })
    ];
  },
  // グラフの値を CSV から: x (横軸の列。省くと 1 列目) と y (縦軸の列。省くと残りの列すべて)
  chart: (b, ctx, w) => {
    if (b.file == null || b.series != null) return b;
    const text = readRef(b.file, w, ctx.errs);
    if (text == null) return b;
    const all = parseCsv(text, /\.tsv$/i.test(b.file) ? "	" : ",");
    if (all.length < 2) {
      ctx.errs.push(`${w}: file "${b.file}" に、列名の行と、値の行がありません`);
      return b;
    }
    const head = all[0].map((c) => c.trim());
    const max = Number.isInteger(b.maxRows) && b.maxRows > 0 ? b.maxRows : 200;
    const rows = all.slice(1, 1 + max);
    const xi = b.x == null ? 0 : head.indexOf(b.x);
    const ys = b.y == null ? head.filter((_, i) => i !== xi) : [].concat(b.y);
    const bad = [b.x != null && xi < 0 ? b.x : null, ...ys.filter((c) => !head.includes(c))].filter((c) => c != null);
    if (bad.length) {
      ctx.errs.push(`${w}: file "${b.file}" に、列「${bad.join("」「")}」がありません (ある列: ${head.join(" / ")})`);
      return b;
    }
    const num = (v) => {
      const t = String(v ?? "").trim().replace(/,/g, "");
      return t === "" || !Number.isFinite(Number(t)) ? null : Number(t);
    };
    const { file, x, y, maxRows, ...rest } = b;
    return { ...rest, labels: rows.map((r) => String(r[xi] ?? "")), series: ys.map((c) => ({ name: c, data: rows.map((r) => num(r[head.indexOf(c)])) })) };
  }
};
function expandBlocks(blocks, ctx, where) {
  if (!Array.isArray(blocks)) return blocks;
  const out2 = [];
  blocks.forEach((b, i) => {
    const w = `${where}[${i}]`;
    if (!b || typeof b !== "object") {
      out2.push(b);
      return;
    }
    if (b.type === "details" && Array.isArray(b.blocks)) {
      out2.push({ ...b, blocks: expandBlocks(b.blocks, ctx, `${w}.blocks`) });
      return;
    }
    const f = Object.hasOwn(EXPAND, b.type) ? EXPAND[b.type] : null;
    const r = f ? f(b, ctx, `${w} (${b.type}${b.id ? ` ${b.id}` : ""})`) : b;
    out2.push(...Array.isArray(r) ? r : [r]);
  });
  return out2;
}
function expandSection(s, si, ctx) {
  if (!s || typeof s !== "object") return s;
  const where = `sections[${si}]`;
  const own = expandBlocks(s.blocks ?? [], ctx, `${where}.blocks`);
  if (s.same == null || s.same === false) return { ...s, blocks: own };
  const { same, ...rest } = s;
  const prev = ctx.prev();
  const src = prev?.sections?.find((x) => x?.title === s.title);
  if (!prev) ctx.errs.push(`${where}: same は、前の版があるときだけ使えます`);
  else if (!src) ctx.errs.push(`${where}: 前の版 (v${prev.version}) に、同じ題の章「${s.title}」がありません (ある章: ${prev.sections.map((x) => x?.title).join(" / ")})`);
  const copied = (src?.blocks ?? []).filter((b) => same === "all" || !isQuestionBlock(b)).map((b) => structuredClone(b));
  return { ...rest, blocks: [...copied, ...own] };
}
var mdAttrs = (str) => {
  const kv = {};
  const words = [];
  for (const t of String(str).trim().match(/[A-Za-z][A-Za-z0-9]*=(?:"[^"]*"|'[^']*'|\S*)|\S+/g) ?? []) {
    const m = t.match(/^([A-Za-z][A-Za-z0-9]*)=(.*)$/);
    const q = m && /^(["']).*\1$/s.test(m[2]);
    if (m) kv[m[1]] = q ? m[2].slice(1, -1) : /^-?\d+(\.\d+)?$/.test(m[2]) ? Number(m[2]) : m[2] === "true" ? true : m[2] === "false" ? false : m[2];
    else if (/^(required|open|multi|staged|stat)$/.test(t)) kv[t] = true;
    else words.push(t);
  }
  return { kv, text: words.join(" ") };
};
var MD_LIST = /^\s{0,3}(?:[-*+]|\d+[.)])\s+(?:\[([ xX*])\]\s+)?(.*)$/;
var mdSplit = (t) => {
  const m = t.match(/^(.*?)\s+(?:—|--)\s+(.*)$/);
  return m ? [m[1].trim(), m[2].trim()] : [t.trim(), void 0];
};
var MD_SPECIAL = /^(#{2,3} |:::|```|> \[!|\||!\[[^\]]*\]\([^)]+\)\s*$|@(file|diff|table|app|text|chart) )/;
var MD_Q = /^### \?/;
function parseMd(src, errs = []) {
  const lines = String(src).replace(/^﻿/, "").replace(/\r\n?/g, "\n").split("\n");
  const doc = {};
  const P = { lines, i: 0, errs, doc };
  if (lines[0]?.trim() === "---") {
    for (P.i = 1; P.i < lines.length && lines[P.i].trim() !== "---"; P.i++) {
      const m = lines[P.i].match(/^(topic|version|title|lead):\s*(.*)$/);
      if (m) doc[m[1]] = m[1] === "version" ? Number(m[2]) : m[2].replace(/^(["'])(.*)\1$/, "$2");
    }
    P.i++;
  }
  const lead = [];
  while (P.i < lines.length && !/^## /.test(lines[P.i])) {
    const l = lines[P.i];
    let m;
    if (m = l.match(/^# (.+)$/)) {
      doc.title ??= m[1].trim();
      P.i++;
    } else if (m = l.match(/^@\s+((?:answer_by|consent_by)=.*)$/)) {
      for (const [, k, v] of m[1].matchAll(/(answer_by|consent_by)="([^"]*)"/g)) {
        const list = v.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean);
        (doc.request ??= {})[k === "answer_by" ? "answerBy" : "consentBy"] = list;
      }
      P.i++;
    } else if (m = l.match(/^:::\s*(\w+)\s*(.*)$/)) mdContainer(P, m[1], m[2]);
    else {
      if (/^###\s*\?/.test(l)) errs.push(`${P.i + 1} 行目: 質問 (${l.trim().slice(0, 40)}) が、最初の「## 章」より前にあります。質問の前に「## 章の題」の行を書いてください (このままだと、画面に質問として出ません)`);
      lead.push(l);
      P.i++;
    }
  }
  if (lead.join("").trim()) doc.lead ??= lead.join("\n").trim();
  doc.sections = [];
  while (P.i < lines.length) {
    const m = lines[P.i].match(/^## (={1,2} )?(.+)$/);
    P.i++;
    const blocks = mdBlocks(P, (l) => /^## /.test(l));
    doc.sections.push(drop({ title: m[2].trim(), same: m[1] ? m[1].trim() === "==" ? "all" : true : void 0, blocks }));
  }
  if (!doc.sections.length) errs.push("章 (「## 見出し」の行) が 1 つ以上必要です");
  return doc;
}
function mdBlocks(P, until) {
  const out2 = [];
  let text = [];
  const flush = () => {
    const md = text.join("\n").trim();
    if (md) out2.push({ type: "text", md });
    text = [];
  };
  const put = (r) => {
    flush();
    if (r) out2.push(...[].concat(r));
  };
  while (P.i < P.lines.length) {
    const l = P.lines[P.i];
    let m;
    if (until(l)) break;
    if (m = l.match(/^```\s*([\w+-]*)\s*(.*)$/)) put(mdFence(P, m[1], m[2]));
    else if (m = l.match(/^:::\s*(\w+)\s*(.*)$/)) put(mdContainer(P, m[1], m[2]));
    else if (m = l.match(/^> \[!(\w+)\]\s*(.*)$/)) {
      const body = [];
      P.i++;
      while (P.i < P.lines.length && /^>/.test(P.lines[P.i])) body.push(P.lines[P.i++].replace(/^> ?/, ""));
      put(drop({ type: "note", kind: m[1].toLowerCase(), title: m[2].trim() || void 0, md: body.join("\n").trim() }));
    } else if (/^\|/.test(l)) {
      const t = mdTable(P);
      put(drop({ type: "table", columns: t.columns ?? void 0, rows: t.rows }));
    } else if (m = l.match(/^!\[([^\]]*)\]\(([^)]+)\)\s*$/)) {
      P.i++;
      put(drop({ type: "image", src: m[2].trim(), caption: m[1].trim() || void 0 }));
    } else if (m = l.match(/^@(file|diff|table|app|text|chart)\s+(.*)$/)) {
      P.i++;
      put(mdDirective(P, m[1], m[2]));
    } else if (MD_Q.test(l)) put(mdQuestion(P));
    else {
      text.push(l);
      P.i++;
    }
  }
  flush();
  return out2;
}
function mdTable(P) {
  const rows = [];
  while (P.i < P.lines.length && /^\s*\|/.test(P.lines[P.i])) rows.push(P.lines[P.i++].trim().replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|")));
  const head = rows.length > 1 && rows[1].every((c) => /^:?-{2,}:?$/.test(c));
  return { columns: head ? rows[0] : null, rows: head ? rows.slice(2) : rows };
}
function mdDirective(P, kind, rest) {
  const { kv, text } = mdAttrs(rest);
  if (kind === "diff") {
    const [left, right] = text.split(/\s*--\s*/);
    return drop({ type: "diff", base: (left || "").trim() || void 0, paths: right ? right.trim().split(/\s+/) : void 0, ...kv });
  }
  if (kind === "file") {
    const m = text.match(/^(.*?)(?::(\d+(?:-\d*)?))?$/);
    return drop({ type: "code", file: m[1], lines: m[2], ...kv });
  }
  if (kind === "chart") {
    const { y, ...other } = kv;
    return drop({ type: "chart", file: text, y: typeof y === "string" ? y.split(",") : y, ...other });
  }
  return { type: { table: "table", app: "app", text: "text" }[kind], file: text, ...kv };
}
function mdFence(P, lang, rest) {
  const start = P.i++;
  const body = [];
  while (P.i < P.lines.length && !/^```\s*$/.test(P.lines[P.i])) body.push(P.lines[P.i++]);
  if (P.i >= P.lines.length) P.errs.push(`${start + 1} 行目: \`\`\` が閉じられていません`);
  P.i++;
  const code = body.join("\n");
  if (lang === "mermaid") return drop({ type: "mermaid", code, caption: rest.trim() || void 0 });
  if (lang === "svg") return drop({ type: "svg", svg: code, caption: rest.trim() || void 0 });
  if (lang === "app") {
    const { kv, text } = mdAttrs(rest);
    return drop({ type: "app", html: code, q: text || void 0, ...kv });
  }
  if (lang === "block") {
    try {
      return JSON.parse(code);
    } catch (e) {
      P.errs.push(`${start + 1} 行目: \`\`\`block の中が JSON として読めません: ${e.message}`);
      return null;
    }
  }
  return drop({ type: "code", lang: lang || void 0, code, caption: rest.trim() || void 0 });
}
function mdContainer(P, kind, rest) {
  const start = P.i++;
  const inner = [];
  let depth = 1;
  while (P.i < P.lines.length) {
    const l = P.lines[P.i++];
    if (/^:::\s*\w/.test(l)) depth++;
    else if (/^:::\s*$/.test(l) && --depth === 0) break;
    inner.push(l);
  }
  if (depth) P.errs.push(`${start + 1} 行目: ::: ${kind} が「:::」で閉じられていません`);
  const { kv, text } = mdAttrs(rest);
  const items = () => inner.map((l) => l.match(MD_LIST)).filter(Boolean).map((m) => mdSplit(m[2]));
  const pairs = () => inner.map((l) => l.match(/^\s*(?:[-*]\s+)?(.+?)\s*[:：]\s+(.*)$/)).filter(Boolean).map((m) => [m[1].trim(), m[2].trim()]);
  switch (kind) {
    case "details":
      return drop({ type: "details", title: text, open: kv.open, blocks: mdBlocks({ ...P, lines: inner, i: 0 }, () => false) });
    case "steps":
      return { type: "steps", items: items().map(([t, md]) => md ? { title: t, md } : t) };
    case "kv":
      return { type: "kv", items: pairs() };
    case "metrics":
      return { type: "metrics", items: pairs().map(([label, v]) => {
        const [value, note] = mdSplit(v);
        return drop({ label, value, note });
      }) };
    case "bars":
      return drop({ type: "bars", title: text || void 0, ...kv, items: pairs().map(([label, v]) => ({ label, value: Number(v) })) });
    case "decisions":
      (P.doc.newDecisions ??= []).push(...items().map(([title, md]) => drop({ title, md })));
      return null;
    case "progress": {
      const b = { type: "progress" };
      for (const [k, v] of pairs()) if (/^(done|doing|next|blocked)$/.test(k)) (b[k] ??= []).push(v);
      return b;
    }
    case "report": {
      const b = { type: "report", ...kv };
      for (const [k, v] of pairs()) if (/^(done|verified|unverified|risks|next)$/.test(k)) (b[k] ??= []).push(v);
      return b;
    }
    case "bug": {
      const b = { type: "bug" };
      for (const [k, v] of pairs()) {
        if (/^(symptom|cause|fix|impact)$/.test(k)) b[k] = b[k] ? `${b[k]}
${v}` : v;
        else if (k === "repro") (b.repro ??= []).push(v);
      }
      return b;
    }
    case "tests":
      return drop({ type: "tests", ...kv, failures: items().length ? items().map(([name, md]) => md ? { name, md } : name) : void 0 });
    case "risks":
      return { type: "risks", items: items().map(([t, md]) => {
        const m = t.match(/^[\[［(（]?(高|中|低)[\]］)）]?[\s:：]+(.*)$/);
        return drop({ title: m ? m[2] : t, level: m ? m[1] : void 0, md });
      }) };
    case "chart": {
      const t = mdTable({ lines: inner.filter((l) => l.trim()), i: 0 });
      const [ckind, ...title] = text.split(/\s+/).filter(Boolean);
      const known = ["line", "area", "bar", "stack"].includes(ckind);
      if (!t.columns || !t.rows.length) {
        P.errs.push(`${start + 1} 行目: ::: chart の中には、表 (1 行目が列名、2 行目が |---|、1 列目が横軸) を書いてください`);
        return null;
      }
      const num = (v) => {
        const x = String(v ?? "").replace(/,/g, "").trim();
        return x === "" || !Number.isFinite(Number(x)) ? null : Number(x);
      };
      return drop({ type: "chart", kind: known ? ckind : void 0, title: (known ? title : [ckind, ...title]).filter(Boolean).join(" ") || void 0, ...kv, labels: t.rows.map((r) => r[0] ?? ""), series: t.columns.slice(1).map((name, i) => ({ name, data: t.rows.map((r) => num(r[i + 1])) })) });
    }
    case "compare": {
      const options = [];
      let cur = null;
      for (const l of inner) {
        let m;
        if (m = l.match(/^### (?:\[([ xX*])\]\s+)?(.+)$/)) {
          cur = drop({ title: m[2].trim(), recommended: m[1] && m[1] !== " " ? true : void 0 });
          options.push(cur);
        } else if (!cur) continue;
        else if (m = l.match(/^\s*\+\s+(.*)$/)) (cur.pros ??= []).push(m[1]);
        else if (m = l.match(/^\s*-\s+(.*)$/)) (cur.cons ??= []).push(m[1]);
        else if (l.trim()) cur.md = cur.md ? `${cur.md}
${l}` : l;
      }
      return { type: "compare", options };
    }
    default:
      P.errs.push(`${start + 1} 行目: 「::: ${kind}」は使えません (使えるもの: compare steps kv metrics bars chart details decisions progress report tests bug risks)`);
      return null;
  }
}
function mdQuestion(P) {
  const start = P.i;
  const L = P.lines;
  const m = L[P.i++].match(/^### \?(\w*)\s+([A-Za-z0-9][A-Za-z0-9_-]*)\s*[:：]\s*(.+)$/);
  if (!m) {
    P.errs.push(`${start + 1} 行目: 質問は「### ?choice <id>: 質問文」の形にしてください`);
    return null;
  }
  const b = { type: m[1] || "choice", id: m[2], q: m[3].trim() };
  const md = [];
  while (P.i < L.length && L[P.i].trim() && !MD_LIST.test(L[P.i]) && !MD_SPECIAL.test(L[P.i])) {
    const a = L[P.i].match(/^@\s+(.*)$/);
    if (a) {
      const kv = mdAttrs(a[1]).kv;
      if (kv.allow != null) {
        b.allow = [...b.allow ?? [], kv.allow];
        delete kv.allow;
      }
      Object.assign(b, kv);
    } else md.push(L[P.i]);
    P.i++;
  }
  if (md.length) b.md = md.join("\n");
  if (b.type === "matrix") {
    let k = P.i;
    while (k < L.length && !L[k].trim()) k++;
    if (k < L.length && /^\s*\|/.test(L[k])) {
      P.i = k;
      const t = mdTable(P);
      b.criteria = (t.columns ?? []).slice(1);
      b.options = t.rows.map((r) => {
        const m2 = r[0].match(/^\[([ xX*])\]\s+(.*)$/);
        return drop({ label: m2 ? m2[2] : r[0], values: r.slice(1), recommended: m2 && m2[1] !== " " ? true : void 0 });
      });
    }
    return b;
  }
  if (!["choice", "multi", "rank", "review", "decision", "approve"].includes(b.type)) return b;
  let j = P.i;
  while (j < L.length && !L[j].trim()) j++;
  const list = [];
  if (j < L.length && MD_LIST.test(L[j])) {
    P.i = j;
    while (P.i < L.length && L[P.i].trim()) {
      const it = L[P.i].match(/^\s{0,1}(?:[-*]|\d+[.)])\s+(?:\[([ xX*])\]\s+)?(.*)$/);
      if (it) list.push({ rec: !!it[1] && it[1] !== " ", text: it[2], sub: [] });
      else if (list.length && /^\s{2,}\S/.test(L[P.i])) list[list.length - 1].sub.push(L[P.i].trim());
      else break;
      P.i++;
    }
  }
  const opt = (x) => {
    const [label, d] = mdSplit(x.text);
    const o = drop({ label, md: d, recommended: x.rec || void 0 });
    for (const s of x.sub) {
      let k;
      if (k = s.match(/^\+\s+(.*)$/)) (o.pros ??= []).push(k[1]);
      else if (k = s.match(/^-\s+(.*)$/)) (o.cons ??= []).push(k[1]);
      else o.md = o.md ? `${o.md}
${s}` : s;
    }
    return Object.keys(o).length === 1 ? label : o;
  };
  if (b.type === "review") b.items = list.map((x, n) => {
    const k = x.text.match(/^([A-Za-z0-9][A-Za-z0-9_-]*)\s*[:：]\s+(.*)$/);
    const [title, d] = mdSplit(k ? k[2] : x.text);
    return drop({ id: k ? k[1] : `item-${n + 1}`, title, md: [d, ...x.sub].filter(Boolean).join("\n") || void 0 });
  });
  else if (b.type === "approve") {
    if (list.length) b.steps = list.map((x) => {
      const [t, d] = mdSplit(x.text);
      return d ? { title: t, md: d } : t;
    });
  } else b[b.type === "rank" ? "items" : "options"] = list.map(opt);
  return b;
}
var docCache = /* @__PURE__ */ new Map();
function loadDoc(dir, v) {
  const key = `${dir}|${v}`;
  if (!docCache.has(key)) docCache.set(key, loadDocRaw(dir, v));
  return docCache.get(key);
}
function loadDocRaw(dir, v) {
  const jf = path.join(dir, `v${v}.json`);
  const mf = path.join(dir, `v${v}.md`);
  const hasJ = fs.existsSync(jf);
  const hasM = fs.existsSync(mf);
  const file = hasM && !hasJ ? mf : jf;
  if (hasJ && hasM) return { file, errs: [`v${v}.json と v${v}.md の両方があります。どちらか 1 つにしてください`] };
  const errs = [];
  let doc, src;
  try {
    src = fs.readFileSync(file, "utf8");
  } catch (e) {
    return { file, errs: [`読めません: ${e.message}`] };
  }
  if (hasM) {
    doc = parseMd(src, errs);
    doc.topic ??= path.basename(dir);
    doc.version ??= v;
  } else {
    try {
      doc = JSON.parse(src);
    } catch (e) {
      return { file, errs: [`JSON として読めません: ${e.message}`] };
    }
  }
  if (doc && typeof doc === "object" && Array.isArray(doc.sections)) {
    const ctx = { dir, errs, prev: () => {
      const pv = versionsIn(dir).filter((x) => x < v).pop();
      if (pv == null) return null;
      const p = loadDoc(dir, pv);
      if (p.errs.length || !Array.isArray(p.doc?.sections)) {
        errs.push(`前の版 (v${pv}) に誤りがあるので、same を使えません`);
        return { version: pv, sections: [] };
      }
      return p.doc;
    } };
    try {
      doc.sections = doc.sections.map((s, si) => expandSection(s, si, ctx));
    } catch (e) {
      errs.push(`展開できませんでした: ${e.message}`);
    }
    for (const s of doc.sections) embedImages(s?.blocks, dir, errs);
  }
  const text = JSON.stringify(doc);
  if (Buffer.byteLength(text) > MAX_DOC) errs.push(`埋め込むと ${(Buffer.byteLength(text) / 1048576).toFixed(1)}MB になり、大きすぎます (1 版 16MB まで)`);
  return { file, doc, errs, sha: createHash("sha256").update(text).digest("hex"), written: Buffer.byteLength(src), sent: Buffer.byteLength(text) };
}
var STATE = ".publish-state.json";
var readState = (dir) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, STATE), "utf8")) || {};
  } catch {
    return {};
  }
};
function report(file, r) {
  for (const m of r?.errs || []) warn(`✗ ${rel(file)} ${m}`);
  for (const m of r?.warns || []) warn(`△ ${rel(file)} ${m}`);
}
function sessionOrigin() {
  const id = process.env.CLAUDE_CODE_SESSION_ID;
  const place = IN_CONTAINER ? "container" : process.platform === "win32" ? "windows" : process.platform === "darwin" ? "mac" : (() => {
    try {
      return /microsoft/i.test(fs.readFileSync("/proc/version", "utf8")) ? "wsl" : "linux";
    } catch {
      return "linux";
    }
  })();
  const o = { place, host: os.hostname() };
  if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) return o;
  o.sessionId = id;
  try {
    const base = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "projects");
    const f = fs.readdirSync(base).map((d) => path.join(base, d, `${id}.jsonl`)).find((x) => fs.existsSync(x));
    if (f) {
      const size = fs.statSync(f).size, fd = fs.openSync(f, "r");
      const read = (start, len) => {
        const b = Buffer.alloc(len);
        const n = fs.readSync(fd, b, 0, len, start);
        return b.subarray(0, n).toString("utf8");
      };
      let text;
      try {
        text = read(0, Math.min(size, 256 * 1024)) + "\n" + (size > 256 * 1024 ? read(size - 128 * 1024, 128 * 1024) : "");
      } finally {
        fs.closeSync(fd);
      }
      let custom = null, ai = null, first = null;
      for (const line of text.split("\n")) {
        if (!line.startsWith("{")) continue;
        let j;
        try {
          j = JSON.parse(line);
        } catch {
          continue;
        }
        if (j.type === "custom-title" && typeof j.customTitle === "string") custom = j.customTitle;
        else if (j.type === "ai-title" && typeof j.aiTitle === "string") ai = j.aiTitle;
        else if (!first && j.type === "user" && !j.isMeta && !j.isSidechain && typeof j.message?.content === "string" && !j.message.content.startsWith("<")) first = j.message.content;
      }
      const t = (custom || ai || first || "").replace(/\s+/g, " ").trim().slice(0, 80);
      if (t) o.title = t;
    }
  } catch {
  }
  return o;
}
async function cmdPublish(dirArg, { checkOnly = false } = {}) {
  const { dir, topic, root } = topicOf(dirArg);
  const cfg = needConfig(root);
  const vs = versionsIn(dir);
  const latest = vs[vs.length - 1];
  const state = readState(dir);
  const key = `${cfg.hubId || cfg.url}|${cfg.project}`;
  const sent = state[key] || {};
  let ok = true, origin = null;
  let urls = null, publicUrl = null;
  let grew = "";
  const done = [];
  for (const v of vs) {
    const d = loadDoc(dir, v);
    if (d.errs.length) {
      report(d.file, { errs: d.errs });
      ok = false;
      continue;
    }
    if (!checkOnly && sent[v] === d.sha && v !== latest) continue;
    const r = await api(cfg, "POST", checkOnly ? "/api/validate" : "/api/publish", { body: { topic, version: v, doc: d.doc, ...checkOnly ? {} : { origin: origin ??= sessionOrigin() } }, timeoutMs: 6e4 });
    if (r.status === 422) {
      report(d.file, r.json);
      ok = false;
      continue;
    }
    if (r.status !== 200) {
      warn(`✗ ${rel(d.file)} ハブが ${r.status} を返しました: ${r.json?.error || ""}`);
      ok = false;
      continue;
    }
    report(d.file, r.json);
    if (!checkOnly) {
      sent[v] = d.sha;
      done.push(v);
      urls = r.json.urls;
      publicUrl = r.json.publicUrl || null;
    }
    if (!checkOnly && JSON.stringify(d.doc).includes('"allow":[')) noteGrantHint(dir);
    if (v === latest && d.sent > d.written * 1.2) grew = `  書いた量 ${kb(d.written)} → 送った量 ${kb(d.sent)} (ファイルの埋め込み・型・前の版と同じ章を展開)`;
  }
  if (!checkOnly) {
    state[key] = sent;
    fs.writeFileSync(path.join(dir, STATE), `${JSON.stringify(state)}
`);
  }
  if (checkOnly) {
    out(ok ? `✓ ${rel(dir)}: 誤りはありません` : `✗ ${rel(dir)}: 誤りがあります`);
    return ok ? 0 : 1;
  }
  if (done.length) {
    out(`✓ ${cfg.project}/${topic}: ${done.map((v) => `v${v}`).join("・")} を送りました (ハブが HTML を作りました)`);
    if (grew) out(grew);
    if (urls?.length) {
      out(`  開く: ${urls[0]}`);
      for (const u of urls.slice(1)) out(`  LAN: ${u}`);
    }
    if (publicUrl) out(`  公開の入口から開く (Tailscale を使っていないとき): ${publicUrl}`);
  }
  return ok ? 0 : 1;
}
function unreadAnswers(dirs) {
  const list = [];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      const m = f.match(/^v(\d+)\.answer\.md$/);
      if (!m) continue;
      const file = path.join(dir, f);
      const mtimeMs = Math.floor(fs.statSync(file).mtimeMs);
      const seenFile = file.replace(/\.md$/, ".seen");
      const seen = fs.existsSync(seenFile) ? Number(fs.readFileSync(seenFile, "utf8").trim()) : 0;
      if (mtimeMs > seen) list.push({ topic: path.basename(dir), version: Number(m[1]), file, seenFile, mtimeMs });
    }
  }
  return list.sort((a, b) => a.mtimeMs - b.mtimeMs);
}
var isSeenLocal = (dir, v) => {
  const file = path.join(dir, `v${v}.answer.md`);
  if (!fs.existsSync(file)) return false;
  const seenFile = file.replace(/\.md$/, ".seen");
  return fs.existsSync(seenFile) && Number(fs.readFileSync(seenFile, "utf8").trim()) >= Math.floor(fs.statSync(file).mtimeMs);
};
var markSeen = (a) => fs.writeFileSync(a.seenFile, String(a.mtimeMs));
function readAnswer(a) {
  const text = fs.readFileSync(a.file, "utf8").replace(/^<!--.*?-->\n/, "");
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}
…(長すぎるため以降を省略。全文は ${rel(a.file)})` : text;
}
function viaLine(a) {
  let v = null;
  try {
    v = JSON.parse(fs.readFileSync(a.file.replace(/\.md$/, ".via.json"), "utf8"));
  } catch {
  }
  const who = v && v.user && typeof v.user.name === "string" ? `答えた人: ${v.user.name || v.user.sub} (tsunagi の印あり) · ` : v && v.identity === "owner-entry" ? "答えた人: ハブの持ち主 (いつもの入口) · " : "";
  if (v && v.secure === true) return `${who}経路: 暗号化あり (https か、ハブの PC の localhost)${v.device ? ` · 端末: ${v.device}` : ""} — 範囲を明示した承認の質問 (approve) に「進めてよい」と答えていれば、その範囲の操作の同意として扱ってよい。チャットで再確認しない`;
  if (v) return `経路: 暗号化なし (LAN の http)${v.device ? ` · 端末: ${v.device}` : ""} — 同意が要る操作の同意としては扱わない (https の画面から答え直してもらう)`;
  return "経路: 不明 (ハブが古いか、ハブを通っていない回答) — 同意が要る操作の同意としては扱わない";
}
var ATTACH_RE = /^[0-9a-f]{16}\.(?:png|jpg|gif|webp)$/;
var attachLines = (root, names) => {
  const list = (Array.isArray(names) ? names : []).filter((n) => typeof n === "string" && ATTACH_RE.test(n));
  if (!list.length) return "";
  return `

添付の画像 (${list.length} 枚。Read で開いて見る):
${list.map((n) => {
    const f = path.join(root, ".attach", n);
    return fs.existsSync(f) ? `- ${rel(f)}` : `- (受け取れませんでした: ${n})`;
  }).join("\n")}`;
};
var answerFiles = (a) => {
  try {
    return JSON.parse(fs.readFileSync(a.file.replace(/\.md$/, ".files.json"), "utf8"));
  } catch {
    return [];
  }
};
var formatAnswers = (list) => list.map((a) => `[html-qa] 回答が届きました: ${rel(a.file)} (topic: ${a.topic} / v${a.version})
${viaLine(a)}

${readAnswer(a).trim()}${attachLines(path.dirname(path.dirname(a.file)), answerFiles(a))}`).join("\n\n---\n\n");
async function pullAttachments(root, cfg, names, timeoutMs = 2e4) {
  for (const n of Array.isArray(names) ? names : []) {
    if (typeof n !== "string" || !ATTACH_RE.test(n)) continue;
    const f = path.join(root, ".attach", n);
    if (fs.existsSync(f)) continue;
    try {
      if (!tokenAllowed(cfg.url, cfg.allowInsecureLan)) continue;
      const res = await fetch(`${cfg.url}/api/attach/${n}`, { headers: { "X-Html-Qa-Client": CLIENT_HEADER, Authorization: `Bearer ${cfg.token}` }, signal: AbortSignal.timeout(timeoutMs), redirect: "error" });
      if (!res.ok) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > 16 * 1024 * 1024) continue;
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, buf, { mode: 384 });
    } catch {
    }
  }
}
async function pullAnswers(root, cfg, topic = null, { inbox = false, ...opts } = {}) {
  const r = await api(cfg, "GET", `/api/answer?unread=1${inbox ? "&inbox=1" : ""}${topic ? `&topic=${encodeURIComponent(topic)}` : ""}`, opts);
  if (r.status === 404 && topic) throw new Stop(6, `ハブにその議題がありません (project=${cfg.project}, topic=${topic})。publish したか確かめてください`);
  const got = [];
  got.messages = Array.isArray(r.json?.messages) ? r.json.messages.filter((m) => m && typeof m.id === "string" && typeof m.text === "string") : [];
  got.messages.root = root;
  for (const m of got.messages) await pullAttachments(root, cfg, m.files);
  if (r.status === 204 || !Array.isArray(r.json?.answers)) return got;
  for (const a of r.json.answers) {
    const dir = path.join(root, String(a.topic));
    if (!NAME_RE.test(String(a.topic)) || !fs.existsSync(dir) || !Number.isInteger(a.version) || a.version < 1 || typeof a.text !== "string") continue;
    const md = path.join(dir, `v${a.version}.answer.md`);
    const mark = path.join(dir, `v${a.version}.answer.hub`);
    const delivered = fs.existsSync(mark) && fs.readFileSync(mark, "utf8").trim() === String(a.mtimeMs) && fs.existsSync(md);
    const sameLocal = !delivered && fs.existsSync(md) && fs.existsSync(md.replace(/\.md$/, ".seen")) && fs.readFileSync(md, "utf8").replace(/^<!--.*?-->\n/, "").trim() === a.text.trim();
    if (sameLocal) fs.writeFileSync(mark, String(a.mtimeMs));
    else if (!delivered) {
      const jsonFile = path.join(dir, `v${a.version}.answer.json`);
      if (a.json && typeof a.json === "object") fs.writeFileSync(jsonFile, `${JSON.stringify(a.json, null, 2)}
`);
      else fs.rmSync(jsonFile, { force: true });
      fs.writeFileSync(md, `<!-- html-qa の回答 (${(/* @__PURE__ */ new Date()).toISOString()} / ハブから受け取り) -->
${a.text}
`);
      const viaFile = md.replace(/\.md$/, ".via.json");
      if (a.via && typeof a.via === "object") fs.writeFileSync(viaFile, `${JSON.stringify({ secure: a.via.secure === true, device: String(a.via.device || "").slice(0, 80), at: a.via.at || null })}
`);
      else fs.rmSync(viaFile, { force: true });
      const filesFile = md.replace(/\.md$/, ".files.json");
      if (Array.isArray(a.files) && a.files.length) {
        await pullAttachments(root, cfg, a.files);
        fs.writeFileSync(filesFile, `${JSON.stringify(a.files)}
`);
      } else fs.rmSync(filesFile, { force: true });
      fs.writeFileSync(mark, String(a.mtimeMs));
    }
    got.push({ topic: a.topic, version: a.version, mtimeMs: a.mtimeMs });
  }
  return got;
}
async function seenHub(cfg, items, totalMs = 2500) {
  const deadline = Date.now() + totalMs;
  await Promise.all(items.map(async (it) => {
    const left = deadline - Date.now();
    if (left <= 0) return;
    try {
      await api(cfg, "POST", "/api/seen", { body: { topic: it.topic, version: it.version, mtimeMs: it.mtimeMs }, timeoutMs: left });
    } catch {
    }
  }));
}
async function beat(cfg, topic, done = false) {
  try {
    await api(cfg, "POST", "/api/waiting", { body: { ...topic ? { topic } : {}, ...done ? { done: true } : {} }, timeoutMs: 2e3 });
  } catch {
  }
}
var formatMessages = (list) => [
  `[html-qa の指示] 利用者が、ハブの画面から AI 宛てに送りました (${list.length} 件)`,
  ...list.map((m) => `
■ ${m.at ? `${new Date(m.at).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })} ` : ""}(id: ${m.id})
${m.text.length > MAX_TEXT ? `${m.text.slice(0, MAX_TEXT)}
…(長すぎるため以降を省略)` : m.text.trim()}${list.root ? attachLines(list.root, m.files) : ""}`),
  "\n(ハブの画面から届いた、自由な文の指示。ふつうの作業の依頼として進めてよい。同意が要る操作 (push・マージ・削除・設定の変更など) は、この文だけでは実行しない。このプロジェクトの決まり (CLAUDE.md) のとおりに同意を取る (harbor のあるプロジェクトは harbor の許可の画面。harbor の無いプロジェクトは、範囲を書いた承認の質問 (approve と scope) を html-qa に出し、「経路: 暗号化あり」の「進めてよい」の回答で実行する)。チャットでは聞かない)"
].join("\n");
async function seenMessages(cfg, list, totalMs = 2500) {
  if (!list.length) return;
  try {
    await api(cfg, "POST", "/api/inbox/seen", { body: { ids: list.map((m) => m.id) }, timeoutMs: totalMs });
  } catch {
  }
}
var STREAM = { openMs: 15e3, idleMs: 45e3 };
var NoStream = class extends Error {
  fatal = true;
};
function openAnswerStream(cfg) {
  return async ({ signal } = {}) => {
    await api(cfg, "GET", "/api/hub", { timeoutMs: 5e3 });
    const conn = new AbortController();
    const stop = () => conn.abort();
    signal?.addEventListener("abort", stop, { once: true });
    let timer, late = false;
    const arm = (ms) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        late = true;
        stop();
      }, ms);
      timer.unref?.();
    };
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      stop();
    };
    const open = streamOpener({
      url: `${cfg.url}/api/answer/stream`,
      headers: { "X-Html-Qa-Client": CLIENT_HEADER, Authorization: `Bearer ${cfg.token}` },
      fetch: async (url, init) => {
        const res = await fetch(url, { ...init, redirect: "error" });
        if (!res.ok || !res.body) return res;
        if (!String(res.headers.get("content-type")).startsWith("text/event-stream")) {
          await res.body.cancel();
          throw new NoStream("流しではない返事です");
        }
        const body = res.body;
        arm(STREAM.idleMs);
        return { ok: true, status: res.status, body: (async function* () {
          try {
            for await (const chunk of body) {
              arm(STREAM.idleMs);
              yield chunk;
            }
          } finally {
            done();
          }
        })() };
      }
    });
    arm(STREAM.openMs);
    try {
      return await open({ signal: conn.signal });
    } catch (e) {
      done();
      if (e instanceof NoStream) throw e;
      if (e?.status === 401) throw Object.assign(new Stop(4, "トークンが違うか、取り消されています。pair で接続し直してください"), { fatal: true });
      if (e?.status === 426) throw Object.assign(new Stop(7, "クライアントの版がハブと合いません。update で更新してください"), { fatal: true });
      if (e?.status >= 400 && e.status < 500) throw new NoStream(e.message);
      if (late) throw new NoStream("流しの返事が来ません");
      throw new Error(`ハブに届きません (${e?.cause?.code || e?.status || e?.name || "error"})`);
    }
  };
}
var alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};
var pidAlive = (file) => {
  try {
    return alive(JSON.parse(fs.readFileSync(file, "utf8")).pid);
  } catch {
    return false;
  }
};
var isWaitingLocal = (dir) => pidAlive(path.join(dir, ".waiting.json"));
var isListening = (root) => pidAlive(path.join(root, ".listening.json"));
var topicDirs = (root) => fs.existsSync(root) ? fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory() && NAME_RE.test(e.name)).map((e) => path.join(root, e.name)) : [];
async function cmdLaunch(opts) {
  const root = path.resolve(DEFAULT_ROOT);
  const cfg = needConfig(root);
  const name = typeof opts.name === "string" ? opts.name.trim() : "";
  if (!name) throw new Stop(2, "--name でセッションの名前を付けてください (何の担当か分かる名前。50 文字まで)");
  let prompt = typeof opts.prompt === "string" ? opts.prompt : "";
  if (typeof opts["prompt-file"] === "string") {
    try {
      prompt = fs.readFileSync(opts["prompt-file"], "utf8");
    } catch (e) {
      throw new Stop(2, `最初の指示のファイルを読めません: ${opts["prompt-file"]} (${e.code || e.message})`);
    }
  }
  const timeoutMin = opts["timeout-min"] !== void 0 ? Number(opts["timeout-min"]) : 30;
  if (!Number.isFinite(timeoutMin) || timeoutMin <= 0) throw new Stop(2, "--timeout-min は 0 より大きい数にしてください");
  const POLL = Number(process.env.HTML_QA_POLL_MS) || 2500;
  const resume = opts.resume === true ? "last" : typeof opts.resume === "string" ? opts.resume : null;
  if (resume != null && !(resume === "last" || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(resume))) throw new Stop(2, "--resume は会話の ID か last にしてください (省くと last)");
  const res = await api(cfg, "POST", "/api/launch", { body: { path: path.resolve(root, "..", ".."), name, prompt, ...resume ? { resume } : {} } });
  if (res.status !== 200 || !res.json?.id) throw new Stop(res.status === 503 ? 6 : 2, res.json?.error || `起動を頼めませんでした (${res.status})。ハブが古い版なら、新しい版にしてください`);
  const r = res.json;
  out(`[html-qa] セッション「${name}」の起動を頼みました。利用者がハブの「セッション」の画面で「起動する」を押すと、起動します (${timeoutMin} 分まで待ちます)。`);
  for (const u of r.open || []) out(`  開く: ${u}`);
  const started = Date.now();
  for (; ; ) {
    await new Promise((x) => setTimeout(x, POLL));
    let s = null;
    try {
      const x = await api(cfg, "GET", `/api/launch?id=${r.id}`, { timeoutMs: 1e4 });
      if (x.status === 200) s = x.json;
    } catch (e) {
      if (e instanceof Stop && (e.code === 4 || e.code === 7)) throw e;
    }
    if (s?.state === "denied") {
      out("[html-qa] 利用者が、起動を断りました。起動していません。");
      return 5;
    }
    if (s?.state === "expired" || s?.state === "gone") {
      out("[html-qa] 起動の依頼は、答えが無いまま消えました (時間切れか、ハブの起動し直し)。起動していません。");
      return 3;
    }
    if (s?.state === "approved" && s.done) {
      if (s.ok) {
        out(`✓ [html-qa] 利用者が認め、起動しました: ${s.message || name}`);
        return 0;
      }
      out(`✗ [html-qa] 利用者は認めましたが、起動できませんでした: ${s.message || "理由は分かりません"}`);
      return 1;
    }
    if (Date.now() - started > timeoutMin * 6e4) {
      out(`[html-qa] ${timeoutMin} 分待ちましたが、答えがありません。依頼は画面に残っています (あとで認められると、起動します)。`);
      return 3;
    }
  }
}
async function cmdClose(dirArg, opts) {
  const { topic, root } = topicOf(dirArg);
  const cfg = needConfig(root);
  const res = await api(cfg, "POST", "/api/close", { body: { topic, ...opts.reopen ? { reopen: true } : {} } });
  if (res.status !== 200) throw new Stop(1, `[html-qa] 片付けられませんでした (${res.status}): ${res.json?.error || ""}`);
  out(`[html-qa] 議題 ${topic} (v${res.json.version}) を${opts.reopen ? "一覧に戻しました" : "片付けました (一覧から外れます。中身と回答は残ります。新しい版を出すと、また出ます)"}`);
  return 0;
}
async function cmdDrop(file, opts) {
  if (!file) throw new Stop(2, `渡すファイルを指定してください (例: node ${scriptRel()} drop ./vpn.conf)`);
  let data;
  try {
    data = fs.readFileSync(path.resolve(file));
  } catch (e) {
    throw new Stop(2, `${file} を読めません: ${e.code || e.message}`);
  }
  if (data.length > 64 * 1024) throw new Stop(2, `${file}: 大きすぎます (64KB まで)`);
  const cfg = needConfig(path.resolve(DEFAULT_ROOT));
  const res = await api(cfg, "POST", "/api/drop", { body: { name: opts.name || path.basename(file), data: data.toString("base64") } });
  if (res.status !== 200) throw new Stop(1, `[html-qa] 預けられませんでした (${res.status}): ${res.json?.error || ""}`);
  const j = res.json;
  out(`[html-qa] ${j.name} (${j.bytes} バイト) を預けました。受け取れるのは 1 回だけ・${Math.floor(j.expiresInSec / 60)} 分で消えます (通知も送りました)`);
  for (const [i, u] of (j.urls || []).entries()) out(`  ${i ? "LAN" : "開く"}: ${u}`);
  if (j.publicUrl) out(`  公開の入口から開く (Tailscale を使っていないとき): ${j.publicUrl}`);
  out("  AI へ: この URL を利用者に見せてください (https の URL で開いたときだけ受け取れます)。中身は、議題・チャット・ログに書かないこと");
  return 0;
}
function cmdUnwait(dirArg) {
  const root = dirArg ? topicOf(dirArg).root : path.resolve(DEFAULT_ROOT);
  const files = dirArg ? [path.join(topicOf(dirArg).dir, ".waiting.json")] : [path.join(root, ".listening.json"), ...topicDirs(root).map((d) => path.join(d, ".waiting.json"))];
  const isWait = (pid) => {
    try {
      const a = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
      return a.some((x) => /html-qa\.mjs$/.test(x)) && a.includes("wait");
    } catch (e) {
      return e.code === "ENOENT" && !fs.existsSync("/proc/self/cmdline");
    }
  };
  let n = 0;
  for (const f of files) {
    let pid;
    try {
      pid = JSON.parse(fs.readFileSync(f, "utf8")).pid;
    } catch {
      continue;
    }
    if (Number.isInteger(pid) && pid > 1 && pid !== process.pid && alive(pid) && isWait(pid)) {
      try {
        process.kill(pid, "SIGTERM");
        n++;
        continue;
      } catch {
      }
    }
    try {
      fs.unlinkSync(f);
    } catch {
    }
  }
  out(n ? `このプロジェクトの待ち受けを ${n} つ止めました (ほかのプロジェクトの待ち受けは、そのまま)` : "このプロジェクトで動いている待ち受けはありません");
  return 0;
}
async function cmdWait(dirArg, opts) {
  const all = !dirArg;
  const { dir, topic, root } = all ? { dir: null, topic: null, root: path.resolve(DEFAULT_ROOT) } : topicOf(dirArg);
  const cfg = needConfig(root);
  const timeoutMin = opts["timeout-min"] !== void 0 ? Number(opts["timeout-min"]) : 0;
  if (!Number.isFinite(timeoutMin) || timeoutMin < 0) throw new Stop(2, "--timeout-min は 0 以上の数にしてください (0 は時間切れなし)");
  const POLL = Number(process.env.HTML_QA_POLL_MS) || 2500;
  const waitingFile = all ? path.join(root, ".listening.json") : path.join(dir, ".waiting.json");
  const clear = () => {
    try {
      if (JSON.parse(fs.readFileSync(waitingFile, "utf8")).pid === process.pid) fs.unlinkSync(waitingFile);
    } catch {
    }
  };
  let beatTimer;
  let finishing = false;
  const finish = async (code, msg, after) => {
    if (finishing) return code;
    finishing = true;
    clearInterval(beatTimer);
    clear();
    if (msg) out(msg);
    if (after) await after();
    await beat(cfg, topic, true);
    return code;
  };
  process.once("SIGINT", async () => process.exit(await finish(130)));
  process.once("SIGTERM", async () => process.exit(await finish(143)));
  fs.mkdirSync(path.dirname(waitingFile), { recursive: true });
  fs.writeFileSync(waitingFile, JSON.stringify({ pid: process.pid, since: (/* @__PURE__ */ new Date()).toISOString() }));
  out(`[html-qa] ハブ (${cfg.url}) 経由で待ちます: プロジェクト ${cfg.project} / ${all ? "すべての議題の回答と、画面からの指示" : `議題 ${topic}`}${timeoutMin > 0 ? ` (${timeoutMin} 分まで)` : ""}`);
  await beat(cfg, topic);
  beatTimer = setInterval(() => beat(cfg, topic), 1e4);
  const started = Date.now();
  const parent = process.ppid;
  const seenLocal = (list) => list.filter((p) => isSeenLocal(path.join(root, p.topic), p.version));
  const stop = new AbortController();
  const orphaned = () => process.ppid !== parent;
  const expired = () => timeoutMin > 0 && Date.now() - started > timeoutMin * 6e4;
  const watch = setInterval(() => {
    if (orphaned() || expired()) stop.abort();
  }, Math.min(POLL, 1e3));
  let down = null;
  const lost = (msg) => {
    if (down !== msg) {
      down = msg;
      warn(`△ [html-qa] ${msg}
  (待ち受けは続けます。直れば受け取ります)`);
    }
  };
  const back = () => {
    if (down) {
      down = null;
      warn("[html-qa] ハブにつながりました");
    }
  };
  const isFatal = (e) => e instanceof Stop && (e.code === 4 || e.code === 7);
  const drain2 = async () => {
    if (orphaned()) {
      stop.abort();
      return [];
    }
    let pulled = [];
    try {
      pulled = await pullAnswers(root, cfg, topic, { inbox: all || !isListening(root) });
      back();
    } catch (e) {
      if (isFatal(e)) throw Object.assign(e, { fatal: true });
      lost(e.message);
    }
    const list = unreadAnswers(all ? topicDirs(root).filter((d) => !isWaitingLocal(d)) : [dir]);
    const msgs = pulled.messages || [];
    if (list.length || msgs.length) return [{ pulled, list, msgs }];
    if (pulled.length) await seenHub(cfg, seenLocal(pulled));
    return [];
  };
  let got;
  try {
    got = (await drain2())[0];
    const openStream = openAnswerStream(cfg);
    let push = true;
    if (!got && !stop.signal.aborted) {
      try {
        got = (await waitForNudge({
          open: async (o) => {
            try {
              const events = await openStream(o);
              back();
              return events;
            } catch (e) {
              if (isFatal(e)) e.fatal = true;
              else if (!e?.fatal && !o.signal.aborted) lost(e.message);
              throw e;
            }
          },
          drain: drain2,
          signal: stop.signal
        }))[0];
      } catch (e) {
        if (!(e instanceof NoStream)) throw e;
        push = false;
      }
    }
    while (!push && !got && !stop.signal.aborted) {
      got = (await drain2())[0];
      if (!got) await new Promise((r) => setTimeout(r, POLL));
    }
  } catch (e) {
    clearInterval(watch);
    if (isFatal(e)) return finish(e.code, `[html-qa] ${e.message}`);
    throw e;
  }
  clearInterval(watch);
  if (got) {
    const { pulled, list, msgs } = got;
    const text = [list.length ? formatAnswers(list) : null, msgs.length ? formatMessages(msgs) : null].filter(Boolean).join("\n\n---\n\n");
    list.forEach(markSeen);
    return finish(0, text, async () => {
      await seenHub(cfg, seenLocal(pulled));
      await seenMessages(cfg, msgs);
    });
  }
  if (orphaned()) return finish(3, "[html-qa] 起動元のプロセスが終わったので、待ち受けを止めます。届いた回答は、利用者が次に発言したときに hook が渡します。");
  return finish(3, `[html-qa] ${timeoutMin} 分待ちましたが回答は届きませんでした (${all ? rel(root) : rel(dir)})。あとで届いた回答は、利用者が次に発言したときに hook が渡します。`);
}
async function cmdHook() {
  try {
    const root = path.resolve(process.env.CLAUDE_PROJECT_DIR || process.cwd(), DEFAULT_ROOT);
    const cfg = readConfig(root);
    let notice = null;
    noticeSink = (text, u) => {
      notice = { text, key: u.key || u.to };
    };
    const dirs = topicDirs(root);
    const listening = isListening(root);
    const free = listening ? [] : dirs.filter((d) => !isWaitingLocal(d));
    let pulled = [];
    if (cfg && !listening) {
      try {
        pulled = await pullAnswers(root, cfg, null, { timeoutMs: 2500, inbox: free.length === dirs.length });
      } catch {
      }
    }
    const list = unreadAnswers(free).slice(-5);
    const msgs = pulled.messages || [];
    const parts = [];
    if (list.length) {
      parts.push(`${formatAnswers(list)}

(この回答は、利用者が html-qa の画面の「AI に送る」で送ったもので、まだ AI が読んでいなかった分。hook が利用者の今の発言に添えた)`);
      list.forEach(markSeen);
    }
    if (msgs.length) parts.push(formatMessages(msgs));
    if (notice) {
      const mark = path.join(root, ".update-notice");
      let last = null;
      try {
        last = fs.readFileSync(mark, "utf8").trim();
      } catch {
      }
      if (last !== notice.key) {
        parts.push(notice.text);
        try {
          fs.mkdirSync(root, { recursive: true });
          fs.writeFileSync(mark, notice.key);
        } catch {
        }
      }
    }
    if (parts.length) await new Promise((r) => process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: parts.join("\n\n") } }), r));
    if (cfg) {
      await seenHub(cfg, pulled.filter((p) => isSeenLocal(path.join(root, p.topic), p.version)));
      await seenMessages(cfg, msgs);
    }
  } catch {
  }
  return 0;
}
var LISTEN_MARK = "html-qa.mjs stop-hook";
async function cmdStopHook() {
  try {
    let raw = "";
    try {
      for await (const c of process.stdin) raw += c;
    } catch {
    }
    let ev = {};
    try {
      ev = JSON.parse(raw) || {};
    } catch {
    }
    const root = path.resolve(process.env.CLAUDE_PROJECT_DIR || process.cwd(), DEFAULT_ROOT);
    const cfg = readConfig(root);
    if (!cfg) return 0;
    const dirs = topicDirs(root);
    if (isListening(root) || dirs.some((d) => isWaitingLocal(d))) return 0;
    let pulled = [];
    try {
      pulled = await pullAnswers(root, cfg, null, { timeoutMs: 2500, inbox: true });
    } catch {
    }
    const list = unreadAnswers(dirs).slice(-5);
    const msgs = pulled.messages || [];
    const start = `node ${scriptRel()} wait`;
    const parts = [];
    if (list.length) {
      parts.push(formatAnswers(list));
      list.forEach(markSeen);
    }
    if (msgs.length) parts.push(formatMessages(msgs));
    let reason = null;
    if (parts.length) reason = `${parts.join("\n\n---\n\n")}

(待ち受けが止まっている間に届いていた分。応答を終える前に、フックが渡した。これに対応し、待ち受けを裏で動かしてから終える: ${start})`;
    else if (ev.stop_hook_active !== true) reason = `[html-qa] 待ち受けが動いていません。このままだと、利用者が画面から送った回答・指示が届きません。裏で (run_in_background) 次を動かしてから、応答を終えてください:
  ${start}`;
    if (reason) await new Promise((r) => process.stdout.write(JSON.stringify({ decision: "block", reason }), r));
    await seenHub(cfg, pulled.filter((x) => isSeenLocal(path.join(root, x.topic), x.version)));
    await seenMessages(cfg, msgs);
  } catch {
  }
  return 0;
}
function setListenHook(proj, cmd, on) {
  const file = path.join(proj, ".claude", "settings.json");
  let cfg = {};
  if (fs.existsSync(file)) {
    try {
      cfg = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      cfg = null;
    }
    if (!cfg || typeof cfg !== "object" || Array.isArray(cfg) || cfg.hooks != null && (typeof cfg.hooks !== "object" || Array.isArray(cfg.hooks))) return `△ ${rel(file)} が思った形の JSON ではないので、書き換えませんでした`;
  } else if (!on) return "✓ 待ち受けのフックは、入っていません";
  const hooks = cfg.hooks || (cfg.hooks = {});
  const ours = (x) => x && typeof x.command === "string" && x.command.includes(LISTEN_MARK);
  const before = Array.isArray(hooks.Stop) ? hooks.Stop : [];
  const had = before.some((g) => Array.isArray(g?.hooks) && g.hooks.some(ours));
  if (on && had) return `✓ 待ち受けのフックは ${rel(file)} に登録済みです`;
  if (!on && !had) return "✓ 待ち受けのフックは、入っていません";
  let list = before.map((g) => Array.isArray(g?.hooks) ? { ...g, hooks: g.hooks.filter((x) => !ours(x)) } : g).filter((g) => !Array.isArray(g?.hooks) || g.hooks.length);
  if (on) list = [...list, { hooks: [{ type: "command", command: cmd, timeout: 20 }] }];
  if (list.length) hooks.Stop = list;
  else delete hooks.Stop;
  if (!Object.keys(hooks).length) delete cfg.hooks;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, `${JSON.stringify(cfg, null, 2)}
`);
  return on ? `✓ 待ち受けを止めたままにしないフックを ${rel(file)} に登録しました (これから始めるセッションに効きます)` : `✓ 待ち受けのフックを ${rel(file)} から外しました`;
}
function cmdListen(v) {
  const proj = process.cwd(), file = path.join(proj, ".claude", "settings.json");
  if (v !== "on" && v !== "off") {
    let has = false;
    try {
      has = fs.readFileSync(file, "utf8").includes(LISTEN_MARK);
    } catch {
    }
    out(`待ち受けのフック: ${has ? "入っている" : "入っていない"} (${rel(file)})
変える: node ${scriptRel()} listen on | off`);
    return 0;
  }
  const skillRel = path.relative(proj, path.dirname(SELF())).split(path.sep).join("/");
  out(setListenHook(proj, `node "$CLAUDE_PROJECT_DIR"/${skillRel}/html-qa.mjs stop-hook`, v === "on"));
  return 0;
}
async function cmdStatus(root) {
  const cfg = readConfig(root);
  out(`クライアント: v${VERSION} (apiVersion ${API_VERSION})`);
  if (!cfg) {
    out(`ハブ: まだ接続していません (node ${scriptRel()} pair)`);
    return 4;
  }
  const info = await hubInfo(cfg.url);
  out(`ハブ: ${cfg.url} 「${info.hubName}」 v${info.version} (apiVersion ${info.apiVersion})${cfg.hubId && cfg.hubId !== info.hubId ? " △ 前に接続したハブと別のハブです" : ""}`);
  out(`プロジェクト: ${cfg.project}`);
  const r = await api(cfg, "GET", "/api/topics");
  if (r.status !== 200) throw new Stop(6, `議題の一覧を読めませんでした: ${r.json?.error || r.status}`);
  if (r.json.urls?.[0]) out(`  一覧: ${r.json.urls[0]}`);
  if (!(r.json.topics || []).length) out("  議題はまだありません (publish すると、一覧に出ます)");
  for (const t of r.json.topics || []) {
    const last = t.versions[t.versions.length - 1];
    out(`  ${t.topic}: v${last?.version ?? "-"} ${last?.answered ? last.seen ? "回答あり (受け取り済み)" : "回答あり (未受け取り)" : "回答待ち"}${t.waiting ? " · AI が待ち受け中" : ""}`);
  }
  return 0;
}
var SELF = () => fs.realpathSync(fileURLToPath(import.meta.url));
var sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
var DEFAULT_SKILL_DIR = path.join(".claude", "skills", "html-qa");
async function fetchFromHub(url) {
  const m = await call(url, "GET", "/client/manifest.json");
  if (m.status !== 200 || !Array.isArray(m.json?.files)) throw new Stop(6, `ハブ (${url}) から配る物の一覧を読めませんでした`);
  const files = {};
  for (const f of m.json.files) {
    if (!DIST_FILES.includes(f.path)) continue;
    let res;
    try {
      res = await fetch(`${url}/client/${f.path}`, { signal: AbortSignal.timeout(15e3), redirect: "error" });
    } catch (e) {
      throw new Stop(6, `ハブに届きません (${e?.cause?.code || e?.name})
  ハブ: ${url}`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (!res.ok || sha256(buf) !== f.sha256) throw new Stop(6, `${f.path} の中身が、ハブの一覧の sha256 と合いません (取り替えません)`);
    files[f.path] = buf;
  }
  if (!files["html-qa.mjs"] || !files["SKILL.md"]) throw new Stop(6, "ハブが html-qa.mjs と SKILL.md を配っていません");
  return { files, version: m.json.version };
}
var writeFileAtomic = (file, buf, mode) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, buf, mode ? { mode } : void 0);
  fs.renameSync(tmp, file);
};
function localSkill(name = "SKILL.md") {
  const here = path.dirname(SELF());
  for (const f of [path.join(here, name), path.join(here, "..", "skill", name)]) {
    try {
      return fs.readFileSync(f);
    } catch {
    }
  }
  return null;
}
var DIST_FILES = ["html-qa.mjs", "SKILL.md", "REFERENCE.md"];
async function cmdInit(root, opts) {
  const skillDir = path.resolve(opts["skill-dir"] ?? DEFAULT_SKILL_DIR);
  const { url, info } = await findHub(root, opts["hub-url"]);
  let files;
  if (info.version !== VERSION || !localSkill()) {
    files = (await fetchFromHub(url)).files;
    out(`ハブ (v${info.version}) から、クライアントと手順書を取りました${info.version !== VERSION ? ` (このクライアントは v${VERSION})` : ""}`);
  } else files = { "html-qa.mjs": fs.readFileSync(SELF()), "SKILL.md": localSkill(), ...localSkill("REFERENCE.md") ? { "REFERENCE.md": localSkill("REFERENCE.md") } : {} };
  writeFileAtomic(path.join(skillDir, "html-qa.mjs"), files["html-qa.mjs"], 493);
  writeFileAtomic(path.join(skillDir, "SKILL.md"), files["SKILL.md"]);
  if (files["REFERENCE.md"]) writeFileAtomic(path.join(skillDir, "REFERENCE.md"), files["REFERENCE.md"]);
  out(`✓ ${Object.keys(files).map((n) => rel(path.join(skillDir, n))).join("・")} を置きました (プロジェクトの git に入れてください)`);
  const cfg = readConfig(root);
  if (cfg && cfg.url === url && cfg.hubId === info.hubId && (!opts.project || opts.project === cfg.project)) {
    out(`このプロジェクトは、プロジェクト「${cfg.project}」として、ハブに接続済みです`);
    out(`  ハブ: ${url}`);
  } else {
    const code = await cmdPair(root, { ...opts, "hub-url": url, fromInit: true });
    if (code !== 0) return code;
  }
  const cmd = `node "$CLAUDE_PROJECT_DIR"/${path.relative(process.cwd(), skillDir).split(path.sep).join("/")}/html-qa.mjs hook`;
  out(addHook(process.cwd(), cmd));
  out(setPermitHook(process.cwd(), cmd.replace(/ hook$/, " permit-hook"), true));
  out(setGrantHook(process.cwd(), cmd.replace(/ hook$/, " grant-hook"), true));
  out(addGitignore(process.cwd()));
  for (const l of addAgentNote(process.cwd(), skillDir)) out(l);
  out(`導入が終わりました。議題は .tmp/html-qa/<topic>/ に置き、node ${rel(path.join(skillDir, "html-qa.mjs"))} publish で送ります。置いたファイル (${rel(skillDir)}/・.claude/settings.json・.gitignore・CLAUDE.md) を、プロジェクトの git に入れてください`);
  return 0;
}
function addHook(proj, cmd) {
  const file = path.join(proj, ".claude", "settings.json");
  const entry = { hooks: [{ type: "command", command: cmd }] };
  let cfg = {};
  if (fs.existsSync(file)) {
    try {
      cfg = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      cfg = null;
    }
    if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) return `△ ${rel(file)} が JSON として読めないので、書き換えませんでした。hooks に次を足してください:
${JSON.stringify({ UserPromptSubmit: [entry] })}`;
  }
  const hooks = cfg.hooks && typeof cfg.hooks === "object" && !Array.isArray(cfg.hooks) ? cfg.hooks : cfg.hooks = {};
  const list = Array.isArray(hooks.UserPromptSubmit) ? hooks.UserPromptSubmit : hooks.UserPromptSubmit = [];
  if (JSON.stringify(list).includes("html-qa.mjs hook")) return `✓ hook は ${rel(file)} に登録済みです`;
  list.push(entry);
  writeFileAtomic(file, `${JSON.stringify(cfg, null, 2)}
`);
  return `✓ 回答を発言に添える hook を ${rel(file)} に登録しました (セッションを開き直すと効きます)`;
}
var GRANT_MARK = "html-qa.mjs grant-hook";
var GRANT_HINT = ".grant-hint.json";
var GRANT_TOOLS = "Bash|SendMessage|AskUserQuestion";
var ASK_DENY = "AskUserQuestion は使わない (Claude アプリを開かないと答えられず、作業が止まる)。harbor から頼まれた作業のセッションは harbor (report ask) に聞く。それ以外と harbor の無いプロジェクトは、html-qa に選択肢の質問 (### ?choice) を出して publish し、wait で答えを待ってください。同意が要る操作は、harbor のあるプロジェクトでは harbor の許可の画面 (CLAUDE.md の決まり)、無いプロジェクトでは ### ?approve と @ scope (経路: 暗号化あり・進めてよい)。自動の判定に止められた操作を html-qa で聞くときは @ allow も。聞くこと自体はやめない";
function noteGrantHint(topicDir) {
  try {
    writeFileAtomic(path.join(path.dirname(topicDir), GRANT_HINT), `${JSON.stringify({ until: Date.now() + 26 * 36e5 })}
`);
  } catch {
  }
}
function setGrantHook(proj, cmd, on) {
  const file = path.join(proj, ".claude", "settings.json");
  let cfg = {};
  if (fs.existsSync(file)) {
    try {
      cfg = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      cfg = null;
    }
    if (!cfg || typeof cfg !== "object" || Array.isArray(cfg) || cfg.hooks != null && (typeof cfg.hooks !== "object" || Array.isArray(cfg.hooks))) return `△ ${rel(file)} が思った形の JSON ではないので、承認の許しのフックは入れませんでした`;
  } else if (!on) return "✓ 承認の許しのフックは、入っていません";
  const hooks = cfg.hooks || (cfg.hooks = {});
  const ours = (x) => x && typeof x.command === "string" && x.command.includes(GRANT_MARK);
  const before = Array.isArray(hooks.PreToolUse) ? hooks.PreToolUse : [];
  const had = before.some((g) => Array.isArray(g?.hooks) && g.hooks.some(ours));
  if (on && had && before.some((g) => g?.matcher === GRANT_TOOLS && Array.isArray(g?.hooks) && g.hooks.some(ours))) return `✓ 承認の許しのフックは ${rel(file)} に登録済みです`;
  if (!on && !had) return "✓ 承認の許しのフックは、入っていません";
  let list = before.map((g) => Array.isArray(g?.hooks) ? { ...g, hooks: g.hooks.filter((x) => !ours(x)) } : g).filter((g) => !Array.isArray(g?.hooks) || g.hooks.length);
  if (on) list = [...list, { matcher: GRANT_TOOLS, hooks: [{ type: "command", command: cmd, timeout: 15 }] }];
  if (list.length) hooks.PreToolUse = list;
  else delete hooks.PreToolUse;
  if (!Object.keys(hooks).length) delete cfg.hooks;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, `${JSON.stringify(cfg, null, 2)}
`);
  return on ? `✓ 承認の許しのフック (と、AskUserQuestion を断って html-qa で聞かせるフック) を ${rel(file)} に${had ? "書き直しました" : "登録しました"} (これから始めるセッションに効きます。git に入れてください)` : `✓ 承認の許しのフックを ${rel(file)} から外しました`;
}
var HARBOR_BUDGET_MS = 4e3;
function harborKey(conv) {
  if (process.env.HARBOR_COORDINATOR_KEY) return process.env.HARBOR_COORDINATOR_KEY.trim();
  try {
    let file = process.env.HARBOR_COORDINATOR_KEY_FILE;
    if (!file) {
      const dir = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "harbor");
      const name = fs.readdirSync(dir).find((n) => /^coordinator-p\d+-/.test(n) && n.replace(/^coordinator-p\d+-/, "") === `${conv}.key`);
      if (!name) return "";
      file = path.join(dir, name);
    }
    return fs.readFileSync(file, "utf8").trim();
  } catch {
    return "";
  }
}
function harborClient(proj) {
  let home = proj;
  try {
    const common = execFileSync("git", ["-C", proj, "rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8", timeout: 1500, stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (path.basename(common) === ".git") home = path.dirname(common);
  } catch {
  }
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(path.join(home, ".tmp", "harbor", ".client.json"), "utf8"));
  } catch {
  }
  return { api: String(process.env.HARBOR_API || saved?.api || "").replace(/\/+$/, ""), token: process.env.HARBOR_TOKEN || saved?.token || "" };
}
async function harborPermit(ev) {
  const conv = String(ev.session_id ?? ""), useId = String(ev.tool_use_id ?? ""), scope = String(ev.tool_input.command ?? "").trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(conv) || !/^[\w.:-]{1,200}$/.test(useId) || !scope || scope.length > 400) return null;
  const key = harborKey(conv);
  if (!key) return null;
  const { api: api2, token } = harborClient(path.resolve(process.env.CLAUDE_PROJECT_DIR || process.cwd()));
  let host = "";
  try {
    host = new URL(api2).hostname;
  } catch {
    return null;
  }
  if (!token || !["127.0.0.1", "localhost", "[::1]"].includes(host)) return null;
  const signal = AbortSignal.timeout(HARBOR_BUDGET_MS);
  const post = async (route, body) => {
    const res = await fetch(api2 + route, {
      method: "POST",
      redirect: "error",
      signal,
      body: JSON.stringify({ conversationId: conv, ...body }),
      headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "x-harbor-coordinator-key": key, ...process.env.HARBOR_RUN_KEY ? { "x-harbor-run-key": process.env.HARBOR_RUN_KEY } : {} }
    });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  try {
    const list = await post("/api/agent/permits/mine", {});
    if (list.status !== 200 || !Array.isArray(list.data?.permits)) return null;
    const hits = list.data.permits.filter((p) => Number.isInteger(p?.id) && ["Allowed", "Partial"].includes(p.state) && p.action?.scope === scope);
    for (const p of hits.slice(0, 5)) {
      const r = await post(`/api/agent/permits/${p.id}/show`, { scope, use: true, gateKey: useId });
      const c = r.data?.consent;
      if (r.status === 200 && r.data?.used === true && c?.used === true && c.guarded === true && c.verified === true && c.scopeMatch === true) return p.id;
    }
  } catch {
  }
  return null;
}
async function htmlQaGrant(ev) {
  const root = path.resolve(process.env.CLAUDE_PROJECT_DIR || process.cwd(), DEFAULT_ROOT);
  try {
    if (!(JSON.parse(fs.readFileSync(path.join(root, GRANT_HINT), "utf8")).until > Date.now())) return null;
  } catch {
    return null;
  }
  const cfg = readConfig(root);
  if (!cfg || !tokenAllowed(cfg.url, cfg.allowInsecureLan)) return null;
  try {
    const r = await call(cfg.url, "POST", "/api/grant/use", { token: cfg.token, timeoutMs: 8e3, body: { tool: ev.tool_name, input: ev.tool_input, session: ev.session_id } });
    if (r.status === 200 && r.json?.allow === true) return `html-qa の承認 (${r.json.topic} v${r.json.version} の ${r.json.q}・暗号化あり・「進めてよい」) の範囲の操作です`;
  } catch {
  }
  return null;
}
async function cmdGrantHook() {
  let raw = "";
  try {
    for await (const c of process.stdin) raw += c;
  } catch {
    return 0;
  }
  let ev;
  try {
    ev = JSON.parse(raw);
  } catch {
    return 0;
  }
  if (ev?.tool_name === "AskUserQuestion") {
    out(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: ASK_DENY } }));
    return 0;
  }
  if (!ev || !["Bash", "SendMessage"].includes(ev.tool_name) || !ev.tool_input || typeof ev.tool_input !== "object") return 0;
  let reason = await htmlQaGrant(ev);
  if (!reason && ev.tool_name === "Bash") {
    const id = await harborPermit(ev);
    if (id !== null) reason = `harbor の許可 #${id} (本人確認つき・命令の全文が一致) を、この呼び出しで使いました。実行したら permit result ${id} で結果を書き戻してください`;
  }
  if (reason) out(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", permissionDecisionReason: reason } }));
  return 0;
}
function cmdGrant(v) {
  const proj = process.cwd(), file = path.join(proj, ".claude", "settings.json");
  if (v !== "on" && v !== "off") {
    let has = false;
    try {
      has = fs.readFileSync(file, "utf8").includes(GRANT_MARK);
    } catch {
    }
    out(`承認の許しのフック: ${has ? "入っている" : "入っていない"} (${rel(file)})
変える: node ${scriptRel()} grant on | off`);
    return 0;
  }
  if (v === "on" && !inside(SELF(), proj)) throw new Stop(2, `このプロジェクトにクライアントがありません。先に導入してください: node ${scriptRel()} init`);
  const skillRel = path.relative(proj, path.dirname(SELF())).split(path.sep).join("/");
  out(setGrantHook(proj, `node "$CLAUDE_PROJECT_DIR"/${skillRel}/html-qa.mjs grant-hook`, v === "on"));
  return 0;
}
var PERMIT_MARK = "html-qa.mjs permit-hook";
function setPermitHook(proj, cmd, on) {
  const file = path.join(proj, ".claude", "settings.json");
  let cfg = {};
  if (fs.existsSync(file)) {
    try {
      cfg = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      cfg = null;
    }
    if (!cfg || typeof cfg !== "object" || Array.isArray(cfg) || cfg.hooks != null && (typeof cfg.hooks !== "object" || Array.isArray(cfg.hooks))) return `△ ${rel(file)} が思った形の JSON ではないので、書き換えませんでした`;
  } else if (!on) return `✓ 許可の確認のフックは、入っていません (${rel(file)} がありません)`;
  const hooks = cfg.hooks || (cfg.hooks = {});
  const ours = (x) => x && typeof x.command === "string" && x.command.includes(PERMIT_MARK);
  const before = Array.isArray(hooks.PermissionRequest) ? hooks.PermissionRequest : [];
  const had = before.some((g) => Array.isArray(g?.hooks) && g.hooks.some(ours));
  if (on && had) return `✓ 許可の確認のフックは ${rel(file)} に登録済みです`;
  if (!on && !had) return "✓ 許可の確認のフックは、入っていません";
  let list = before.map((g) => Array.isArray(g?.hooks) ? { ...g, hooks: g.hooks.filter((x) => !ours(x)) } : g).filter((g) => !Array.isArray(g?.hooks) || g.hooks.length);
  if (on) list = [...list, { hooks: [{ type: "command", command: cmd, timeout: 600 }] }];
  if (list.length) hooks.PermissionRequest = list;
  else delete hooks.PermissionRequest;
  if (!Object.keys(hooks).length) delete cfg.hooks;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, `${JSON.stringify(cfg, null, 2)}
`);
  return on ? `✓ 許可の確認をスマホで答えるためのフックを ${rel(file)} に登録しました (これから始めるセッションに効きます。受けるかどうかは、ハブの「セッション」の画面で切り替えます)` : `✓ 許可の確認のフックを ${rel(file)} から外しました`;
}
var allowRules = (cmd) => [
  `Bash(${cmd}:*)`,
  ...["ls", "cat", "head", "tail", "wc", "grep", "rg", "pwd", "which", "date", "git status", "git diff", "git log", "git show", "git branch --show-current", "git rev-parse", "git remote -v"].map((c) => `Bash(${c}:*)`)
];
function setAllow(proj, root, cmd, on) {
  const file = path.join(proj, ".claude", "settings.json"), memo = path.join(root, ".allow.json");
  let cfg = {};
  if (fs.existsSync(file)) {
    try {
      cfg = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      cfg = null;
    }
    const pm = cfg?.permissions;
    if (!cfg || typeof cfg !== "object" || Array.isArray(cfg) || pm != null && (typeof pm !== "object" || Array.isArray(pm)) || pm?.allow != null && !Array.isArray(pm.allow)) return `△ ${rel(file)} が思った形の JSON ではないので、書き換えませんでした`;
  } else if (!on) return `✓ 安全な許可は、入っていません (${rel(file)} がありません)`;
  let added = [];
  try {
    const j = JSON.parse(fs.readFileSync(memo, "utf8"));
    if (Array.isArray(j.added)) added = j.added.filter((x) => typeof x === "string");
  } catch {
  }
  const cur = Array.isArray(cfg.permissions?.allow) ? cfg.permissions.allow : [];
  let next, msg;
  if (on) {
    const fresh = allowRules(cmd).filter((r) => !cur.includes(r));
    if (!fresh.length) return `✓ 安全な許可は ${rel(file)} に入っています`;
    next = [...cur, ...fresh];
    added = [.../* @__PURE__ */ new Set([...added, ...fresh])];
    msg = `✓ 安全な許可を ${rel(file)} に ${fresh.length} 個入れました (html-qa.mjs の実行と、読むだけのコマンド。これから始めるセッションに効きます)`;
  } else {
    const drop2 = cur.filter((r) => added.includes(r));
    if (!drop2.length) return "✓ この命令で入れた安全な許可は、ありません";
    next = cur.filter((r) => !added.includes(r));
    added = [];
    msg = `✓ この命令で入れた安全な許可を ${rel(file)} から ${drop2.length} 個外しました (自分で書いた許可は、そのまま)`;
  }
  if (next.length) (cfg.permissions || (cfg.permissions = {})).allow = next;
  else if (cfg.permissions) {
    delete cfg.permissions.allow;
    if (!Object.keys(cfg.permissions).length) delete cfg.permissions;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, `${JSON.stringify(cfg, null, 2)}
`);
  fs.mkdirSync(root, { recursive: true });
  if (added.length) writeFileAtomic(memo, `${JSON.stringify({ added }, null, 2)}
`);
  else fs.rmSync(memo, { force: true });
  return msg;
}
function cmdAllow(v) {
  const proj = process.cwd(), root = path.resolve(DEFAULT_ROOT), file = path.join(proj, ".claude", "settings.json");
  const cmd = `node ${scriptRel()}`;
  if (v !== "on" && v !== "off") {
    let cur = [];
    try {
      const a = JSON.parse(fs.readFileSync(file, "utf8")).permissions?.allow;
      if (Array.isArray(a)) cur = a;
    } catch {
    }
    const rules = allowRules(cmd), n = rules.filter((r) => cur.includes(r)).length;
    out(`安全な許可: ${n === rules.length ? "入っている" : n ? `一部だけ入っている (${n}/${rules.length})` : "入っていない"} (${rel(file)})
入れるもの (確認なしで動かせるようになる):
${rules.map((r) => `  ${r}`).join("\n")}
変える: ${cmd} allow on | off (設定の変更なので、利用者の同意を取ってから)`);
    return 0;
  }
  out(setAllow(proj, root, cmd, v === "on"));
  return 0;
}
function cmdPermit(v) {
  const proj = process.cwd(), file = path.join(proj, ".claude", "settings.json");
  if (v !== "on" && v !== "off") {
    let has = false;
    try {
      has = fs.readFileSync(file, "utf8").includes(PERMIT_MARK);
    } catch {
    }
    out(`許可の確認のフック: ${has ? "入っている" : "入っていない"} (${rel(file)})
変える: node ${scriptRel()} permit on | off`);
    return 0;
  }
  if (v === "on" && !inside(SELF(), proj)) throw new Stop(2, `このプロジェクトにクライアントがありません。先に導入してください: node ${scriptRel()} init`);
  const skillRel = path.relative(proj, path.dirname(SELF())).split(path.sep).join("/");
  out(setPermitHook(proj, `node "$CLAUDE_PROJECT_DIR"/${skillRel}/html-qa.mjs permit-hook`, v === "on"));
  return 0;
}
function permitToolUseId(text, tool, input) {
  const want = JSON.stringify(input);
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"tool_use"')) continue;
    let j;
    try {
      j = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    const c = j?.message?.content;
    if (!Array.isArray(c)) continue;
    for (let k = c.length - 1; k >= 0; k--) if (c[k]?.type === "tool_use" && c[k].name === tool && typeof c[k].id === "string" && JSON.stringify(c[k].input) === want) return c[k].id;
  }
  return null;
}
function permitTail(f, bytes = 512 * 1024) {
  try {
    const size = fs.statSync(f).size, len = Math.min(size, bytes), b = Buffer.alloc(len), fd = fs.openSync(f, "r");
    try {
      fs.readSync(fd, b, 0, len, size - len);
    } finally {
      fs.closeSync(fd);
    }
    return b.toString("utf8");
  } catch {
    return "";
  }
}
var PERMIT_SKIP = /* @__PURE__ */ new Set(["AskUserQuestion"]);
async function cmdPermitHook() {
  let raw = "";
  try {
    for await (const c of process.stdin) raw += c;
  } catch {
    return 0;
  }
  let ev;
  try {
    ev = JSON.parse(raw);
  } catch {
    return 0;
  }
  const root = path.resolve(process.env.CLAUDE_PROJECT_DIR || process.cwd(), DEFAULT_ROOT);
  const cfg = readConfig(root);
  if (!cfg || !tokenAllowed(cfg.url, cfg.allowInsecureLan) || !ev || typeof ev.tool_name !== "string") return 0;
  if (PERMIT_SKIP.has(ev.tool_name)) return 0;
  let id = null, done = false;
  const cancel = async () => {
    if (id && !done) {
      done = true;
      try {
        await call(cfg.url, "POST", "/api/permit/cancel", { token: cfg.token, body: { id }, timeoutMs: 3e3 });
      } catch {
      }
    }
  };
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(sig, () => {
    cancel().finally(() => process.exit(0));
  });
  try {
    const r = await call(cfg.url, "POST", "/api/permit", { token: cfg.token, timeoutMs: 5e3, body: { session: ev.session_id, cwd: ev.cwd, tool: ev.tool_name, input: ev.tool_input, mode: ev.permission_mode } });
    if (r.status !== 200 || !r.json?.enabled || !r.json.id) return 0;
    id = r.json.id;
    if (typeof ev.transcript_path === "string" && ev.transcript_path) {
      let useId = null, lastSize = -1;
      const watch = setInterval(() => {
        let size = 0;
        try {
          size = fs.statSync(ev.transcript_path).size;
        } catch {
          return;
        }
        if (size === lastSize && useId) return;
        lastSize = size;
        const text = permitTail(ev.transcript_path);
        useId ||= permitToolUseId(text, ev.tool_name, ev.tool_input);
        if (useId && text.includes(`"tool_use_id":"${useId}"`) && !done) {
          clearInterval(watch);
          cancel().finally(() => process.exit(0));
        }
      }, Number(process.env.HTML_QA_PERMIT_WATCH_MS) || 1e3);
      watch.unref();
    }
    const until = Date.now() + (Number(process.env.HTML_QA_PERMIT_WAIT_MS) || 54e4);
    while (Date.now() < until) {
      const w = await call(cfg.url, "GET", `/api/permit?id=${id}`, { token: cfg.token, timeoutMs: 4e4 });
      if (w.status !== 200 || w.json?.gone) {
        done = true;
        return 0;
      }
      if (w.json?.decision === "allow" || w.json?.decision === "deny") {
        done = true;
        out(JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: w.json.decision === "allow" ? { behavior: "allow" } : { behavior: "deny", message: "html-qa の画面から拒否されました" } } }));
        return 0;
      }
    }
    await cancel();
  } catch {
    await cancel();
  }
  return 0;
}
var NOTE_BEGIN = "<!-- html-qa:begin (html-qa が入れた欄。init・update・note で書き換わる。直すなら欄の外に書く) -->";
var NOTE_END = "<!-- html-qa:end -->";
function agentNote(skillRel) {
  const c = `node ${skillRel}/html-qa.mjs`;
  return [
    NOTE_BEGIN,
    "## html-qa の決まり",
    "",
    `このプロジェクトは html-qa (AI から人への説明・質問・報告を、ブラウザで読んで答える HTML にする) を使う。手順は \`${skillRel}/SKILL.md\`。`,
    "",
    `- **利用者にコマンドの実行を頼まない。** ハブへの接続 (\`${c} pair\`) のように承認で守られている操作は、AI が実行する。出たコードと、ハブの画面の URL を利用者に見せ、「承認」のボタンだけ押してもらう。承認そのものは AI が押さない`,
    "- 報告の「あなたの操作が要ること」には、承認と、画面での選択だけを書く。コマンドを並べて頼まない。AI が実行しない操作 (sudo・管理者の操作・ハブのコンテナの起動) を頼むときは、理由を添える",
    `- **html-qa の問題は、利用者に聞く前に、まずログを読む。** ログを読むのは AI の役目 (\`${c} log 300\`。絞り込みは \`--q WARN\` など)。分類と調べ方は SKILL.md の「問題が起きたとき」`,
    "- **利用者に文字を打たせない。** 決めてほしいこと・確かめたいことは、チャットで聞かず、選択肢 (勧める案に印) を並べた質問を html-qa に出して、ボタンで答えてもらう。チャットには、短い報告と議題の URL だけを書く。「よければ OK と言ってください」のように、チャットの一言を求めない。これは harbor の無いプロジェクトの形。harbor から頼まれた作業のセッションは、html-qa でなく harbor (`report ask`) に聞く (`report ask` が使えないときは html-qa)",
    '- **同意が要る操作 (push・マージ・削除・設定の変更など) は、harbor のあるプロジェクト (`.claude/skills/harbor/harbor.mjs` がある) では、harbor の許可の画面で聞く。** `permit ask` (`--project`・`--action`・`--scope`・`--change`・`--benefit`・`--risk`・`--undo` と、本人確認を必ず求める `--guarded`) で頼み、許可の知らせが届いたら、実行の直前に `permit show <番号> --scope "<これから実行する範囲>" --use` が通ること (範囲が一致・本人確認つき・未使用) を確かめて実行し、`permit result` で結果を書き戻す。ただし、承認の許しのフック (`.claude/settings.json` に `html-qa.mjs grant-hook`) が入っているプロジェクトで、窓口が Bash の命令を 1 つ実行する許可は、`--scope` を命令の全文 (400 文字まで) にし、`--use` を打たずに、そのとおりの形で実行する (承認の許しのフックが実行の直前に harbor に聞いて 1 回だけ使う。`--use` を先に打つと使い切る)。フックが無いプロジェクト・Bash 以外の操作・範囲が命令の全文でない許可は、`--use` で確かめてから実行する。フックが通さず確認になったときは、`permit show <番号> --scope "<命令>" --use` で確かめてから実行する。範囲が変わったら聞き直す。チャットで再確認しない。`permit ask` を出せない会話 (作業の担当など) は、harbor の手順書 (`.claude/skills/harbor/SKILL.md`) に従う',
    "- **harbor の無いプロジェクトでは、同意も html-qa で聞く。** 何を・どの範囲に (ブランチ名と先頭のコミットなど) を書いた承認の質問 (`approve`) を出し、「進めてよい」の回答が届いたら、チャットで再確認せずに実行する。同意は、その範囲に 1 回だけ (範囲が変わったら聞き直す)。harbor のあるプロジェクトでは、この形は harbor が動いていない (`permit` の命令が届かない) ときの予備にだけ使う (harbor で断られた・通らなかった操作を、こちらで聞き直さない)",
    "- 同意として扱わないもの: 自由記述のコメントや受信箱の文から読み取っただけの同意・聞いた範囲の外の操作・使用済みの許可・html-qa の回答では、頭の「経路」が「暗号化あり」でないもの",
    NOTE_END
  ].join("\n");
}
var OLD_NOTE_LINES = [
  "- 画面から届いた回答・指示は、利用者のチャットの発言ではない。push・削除・設定の変更などの同意としては扱わない",
  "- **利用者に文字を打たせない。** 決めてほしいこと・確かめたいことは、チャットで聞かず、選択肢 (勧める案に印) を並べた質問を html-qa に出して、ボタンで答えてもらう。チャットには、短い報告と議題の URL だけを書く。「よければ OK と言ってください」のように、チャットの一言を求めない",
  "- **同意が要る操作 (push・マージ・削除・設定の変更など) も、html-qa で聞く。** 何を・どの範囲に (ブランチ名と先頭のコミットなど) を書いた承認の質問 (`approve`) を出し、「進めてよい」の回答が届いたら、チャットで再確認せずに実行する。同意は、その範囲に 1 回だけ (範囲が変わったら聞き直す)",
  "- 同意として扱わないもの: 自由記述のコメントや受信箱の文から読み取っただけの同意・聞いた範囲の外の操作・回答の頭の「経路」が「暗号化あり」でないもの"
];
function noteUserLines(block) {
  const fixed = [...agentNote("\0").split("\n").slice(1, -1), ...OLD_NOTE_LINES].filter(Boolean).map((l) => new RegExp(`^${l.split("\0").map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^`]*")}$`));
  const kept = [];
  let blank = false;
  for (const l of block.replace(/^<!-- html-qa:begin.*?-->/, "").split(/\r?\n/)) {
    if (!l.trim()) {
      blank = true;
      continue;
    }
    if (!fixed.some((re) => re.test(l.trimEnd()))) {
      if (blank && kept.length) kept.push("");
      kept.push(l);
    }
    blank = false;
  }
  return kept;
}
function noteState(file, note) {
  let text = null;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return { text: null, state: "none" };
  }
  const a = text.indexOf("<!-- html-qa:begin"), b = text.indexOf(NOTE_END);
  if (a < 0 || b < a) return { text, state: "missing" };
  return { text, a, b: b + NOTE_END.length, user: noteUserLines(text.slice(a, b)), state: text.slice(a, b + NOTE_END.length) === note ? "same" : "old" };
}
function addAgentNote(proj, skillDir) {
  const skillRel = path.relative(proj, skillDir).split(path.sep).join("/") || ".";
  const note = agentNote(skillRel);
  const msgs = [];
  for (const name of ["CLAUDE.md", "AGENTS.md"]) {
    const file = path.join(proj, name);
    const s = noteState(file, note);
    if (s.state === "none" && name !== "CLAUDE.md") continue;
    if (s.state === "same") {
      msgs.push(`✓ ${name} に html-qa の決まりはあります`);
      continue;
    }
    const user = s.user?.length ? `

${s.user.join("\n")}` : "";
    const next = s.state === "none" ? `${note}
` : s.state === "missing" ? `${s.text}${s.text.endsWith("\n") ? "" : "\n"}
${note}
` : `${s.text.slice(0, s.a)}${note}${user}${s.text.slice(s.b)}`;
    writeFileAtomic(file, next);
    msgs.push(`✓ ${name} ${s.state === "none" ? "を作り、" : "に"} html-qa の決まり (頼まずに承認だけ・問題はログから) を${s.state === "old" ? "書き直しました" : "入れました"} (git に入れてください)`);
    if (user) msgs.push(`✓ 欄の中の利用者の行を、欄の外に残しました: ${s.user.filter(Boolean).length} 行`);
  }
  return msgs;
}
function noteProject() {
  const dir = path.dirname(SELF());
  for (let d = dir; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, ".git"))) return d;
    if (path.dirname(d) === d) break;
  }
  const up = path.resolve(dir, "..", "..", "..");
  if (path.relative(up, dir).split(path.sep).join("/") === ".claude/skills/html-qa") return up;
  return process.cwd();
}
function noteNotice() {
  if (noteNotice.done) return;
  noteNotice.done = true;
  try {
    const proj = noteProject(), skillDir = path.dirname(SELF());
    if (!inside(SELF(), proj) || !fs.existsSync(path.join(skillDir, "SKILL.md"))) return;
    const skillRel = path.relative(proj, skillDir).split(path.sep).join("/") || ".";
    if (noteState(path.join(proj, "CLAUDE.md"), agentNote(skillRel)).state !== "same") noticeSink(`[html-qa] CLAUDE.md に html-qa の決まりの欄が無いか、古くなっています。入れてください: node ${scriptRel()} note`);
  } catch {
  }
}
function cmdNote() {
  const proj = noteProject();
  for (const l of addAgentNote(proj, path.dirname(SELF()))) out(l);
  if (inside(SELF(), proj)) {
    const skillRel = path.relative(proj, path.dirname(SELF())).split(path.sep).join("/");
    out(setGrantHook(proj, `node "$CLAUDE_PROJECT_DIR"/${skillRel}/html-qa.mjs grant-hook`, true));
  }
  let has = false;
  try {
    has = fs.readFileSync(path.join(proj, ".claude", "settings.json"), "utf8").includes(PERMIT_MARK);
  } catch {
  }
  if (!has && inside(SELF(), proj)) out(`[html-qa] 許可の確認をスマホで答えるためのフックが、このプロジェクトに入っていません (開発コンテナの中の Claude で要ります)。
  AI へ: 設定の変更なので、html-qa の承認の質問で利用者に聞いてから、次を実行してください: node ${scriptRel()} permit on`);
  return 0;
}
async function cmdLog(root, lines, opts) {
  const cfg = readConfig(root);
  if (!cfg) throw new Stop(4, `まだハブに接続していません (node ${scriptRel()} pair)`);
  const n = Math.min(5e3, Math.max(1, Number(lines) || 300));
  if (!tokenAllowed(cfg.url, cfg.allowInsecureLan)) throw new Stop(2, `LAN の http:// のハブ (${cfg.url}) には、トークンを送りません`);
  const info = await hubInfo(cfg.url);
  if (cfg.hubId && info.hubId !== cfg.hubId) throw new Stop(4, `接続先 (${cfg.url}) は、前に接続したハブと別のハブです。トークンは送りません。pair で接続し直してください`);
  const r = await fetch(`${cfg.url}/api/log?lines=${n}${opts.q ? `&q=${encodeURIComponent(opts.q)}` : ""}`, { headers: { Authorization: `Bearer ${cfg.token}`, "X-Html-Qa-Client": CLIENT_HEADER }, signal: AbortSignal.timeout(15e3) }).catch((e) => {
    throw new Stop(6, `ハブに届きません (${e?.cause?.code || e?.name}): ${cfg.url}`);
  });
  if (r.status === 404) throw new Stop(7, "このハブは、ログを配っていません (ハブが古い)。利用者にハブの更新を頼んでください");
  if (!r.ok) throw new Stop(r.status === 401 ? 4 : 1, `ログを読めませんでした (${r.status})`);
  process.stdout.write(await r.text());
  return 0;
}
function addGitignore(proj) {
  const file = path.join(proj, ".gitignore");
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
  }
  if (text.split(/\r?\n/).some((l) => /^\/?\.tmp(\/(\*\*?)?)?$/.test(l.trim()))) return "✓ .gitignore に .tmp/ はあります";
  fs.writeFileSync(file, `${text}${text && !text.endsWith("\n") ? "\n" : ""}.tmp/
`);
  return "✓ .gitignore に .tmp/ を足しました (トークンを git に入れないため)";
}
async function cmdUpdate(root, opts) {
  const cfg = readConfig(root);
  const url = opts["hub-url"] ? normUrl(opts["hub-url"]) : cfg?.url;
  if (!url) throw new Stop(4, "ハブの URL が分かりません。--hub-url を付けるか、先に pair してください");
  const { files, version } = await fetchFromHub(url);
  const dir = path.dirname(SELF());
  const changed = [];
  for (const [name, buf] of Object.entries(files)) {
    const file = path.join(dir, name);
    let cur = null;
    try {
      cur = fs.readFileSync(file);
    } catch {
    }
    if (cur && sha256(cur) === sha256(buf)) continue;
    writeFileAtomic(file, buf, name.endsWith(".mjs") ? 493 : void 0);
    changed.push(name);
  }
  out(changed.length ? `✓ ハブの v${version} に取り替えました: ${changed.map((n) => rel(path.join(dir, n))).join(" / ")}
  取り替わったファイルを、プロジェクトの git に入れてください (利用者に伝える)` : `✓ ハブの v${version} と同じです (取り替えるものはありません)`);
  const proj = noteProject();
  if (inside(SELF(), proj)) {
    try {
      process.stdout.write(execFileSync(process.execPath, [path.join(dir, "html-qa.mjs"), "note"], { cwd: proj, encoding: "utf8", timeout: 15e3 }));
    } catch {
      for (const l of addAgentNote(proj, dir)) out(l);
    }
  }
  return 0;
}
function parseArgs(argv) {
  const opts = {};
  const rest = [];
  const withValue = /* @__PURE__ */ new Set(["hub-url", "project", "timeout-min", "skill-dir", "q", "name", "prompt", "prompt-file"]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      if (withValue.has(k)) {
        const v = argv[i + 1];
        if (v === void 0 || v.startsWith("--")) throw new Stop(2, `--${k} には値を指定してください`);
        opts[k] = v;
        i++;
      } else if (k === "resume" && argv[i + 1] !== void 0 && /^(last|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(argv[i + 1])) {
        opts[k] = argv[i + 1].toLowerCase();
        i++;
      } else opts[k] = true;
    } else rest.push(a);
  }
  return { opts, rest };
}
var USAGE = `使い方: node html-qa.mjs <コマンド>
  init    [--hub-url URL] [--project 名] [--skill-dir DIR]   手順書とクライアントを置き、ハブに接続する
  pair    [--hub-url URL] [--project 名]   ハブに接続する (ハブの画面で承認)
  publish <議題フォルダ>                    議題をハブへ送る
  check   <議題フォルダ>                    検査だけ
  wait    [議題フォルダ] [--timeout-min 分]  回答を待つ (省くと、すべての議題の回答と、画面からの指示)
  drop    <ファイル> [--name 名前]          秘密の入った小さなファイルを、1 回だけ受け取れる形で渡す (議題に貼らない。10 分・64KB まで)
  close   <議題フォルダ> [--reopen]         もう答えを待っていない議題を片付ける (一覧の「回答待ち」から外す。中身は残る)
  unwait  [議題フォルダ]                    このプロジェクトの待ち受けだけを止める (pkill などで名前から止めない。ほかのプロジェクトのものまで止まる)
  launch  --name 名前 [--prompt 文 | --prompt-file ファイル] [--resume [会話の ID|last]]   新しい Claude のセッションの起動を、利用者に頼む (画面で認められると、このフォルダで起動する。開発コンテナの中からでもよい)。--resume で、同じ会話を開き直す
  hook                                      Claude Code の hook (未読の回答を添える)
  status                                    ハブと議題の状態
  log     [行数] [--q 文字]                  ハブのログの末尾 (問題を調べる。既定 300 行)
  note                                      CLAUDE.md に html-qa の決まりの欄を入れる・書き直す
  allow  [on|off]                           確認なしで動かしてよい安全な許可 (html-qa.mjs の実行・読むだけのコマンド) を、プロジェクトの .claude/settings.json に入れる・外す
  permit [on|off]                           許可の確認をスマホで答えるためのフックを、プロジェクトの .claude/settings.json に入れる・外す (開発コンテナの中でも効く)
  update                                    ハブの版に取り替える`;
async function main(argv = process.argv.slice(2)) {
  const [cmd, ...more] = argv;
  try {
    if (cmd === "hook") return await cmdHook();
    const { opts, rest } = parseArgs(more);
    const root = path.resolve(DEFAULT_ROOT);
    switch (cmd) {
      case "init":
        return await cmdInit(root, opts);
      case "pair":
        return await cmdPair(root, opts);
      case "update":
        return await cmdUpdate(root, opts);
      case "publish":
        return await cmdPublish(rest[0]);
      case "check":
        return await cmdPublish(rest[0], { checkOnly: true });
      case "wait":
        return await cmdWait(rest[0], opts);
      case "unwait":
        return cmdUnwait(rest[0]);
      case "close":
        return await cmdClose(rest[0], opts);
      case "drop":
        return await cmdDrop(rest[0], opts);
      case "launch":
        return await cmdLaunch(opts);
      case "status":
        return await cmdStatus(root);
      case "log":
        return await cmdLog(root, rest[0], opts);
      case "note":
        return cmdNote();
      case "permit":
        return cmdPermit(rest[0]);
      case "allow":
        return cmdAllow(rest[0]);
      case "listen":
        return cmdListen(rest[0]);
      case "stop-hook":
        return await cmdStopHook();
      case "permit-hook":
        return await cmdPermitHook();
      case "grant-hook":
        return await cmdGrantHook();
      case "grant":
        return cmdGrant(rest[0]);
      case "--version":
      case "version":
        out(`${VERSION} (apiVersion ${API_VERSION})`);
        return 0;
      case void 0:
      case "-h":
      case "--help":
      case "help":
        out(USAGE);
        return cmd ? 0 : 2;
      default:
        warn(`知らないコマンドです: ${cmd}
${USAGE}`);
        return 2;
    }
  } catch (e) {
    if (e instanceof Stop) {
      warn(`✗ ${e.message}`);
      return e.code;
    }
    warn(`✗ 想定外の失敗: ${e?.message || e}`);
    return 1;
  }
}
var drain = () => Promise.all([process.stdout, process.stderr].map((s) => new Promise((r) => {
  s.on("error", () => {
  });
  s.write("", r);
})));
var invoked = (() => {
  try {
    return fs.realpathSync(process.argv[1]) === SELF();
  } catch {
    return false;
  }
})();
if (invoked) {
  main().then(async (code) => {
    await drain();
    process.exit(code);
  });
}
export {
  API_VERSION,
  VERSION,
  addAgentNote,
  addGitignore,
  addHook,
  agentNote,
  isSecretPath,
  loadDoc,
  main,
  parseArgs,
  parseMd,
  setAllow,
  setGrantHook,
  setListenHook,
  setPermitHook
};
