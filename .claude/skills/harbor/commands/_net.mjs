// 窓口との通信・トークン・会話の ID
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { CLI_VERSION } from "./_version.mjs";
import { Stop } from "./_base.mjs";
import { coordinatorKeyFromEnv, safeConv, coordinatorKey, writeCoordinatorKey, coordinatorKeyFile } from "./_key.mjs";

export const DEFAULT_API = "http://127.0.0.1:18310";

// 窓口: 環境の HARBOR_API → pair で書いた .client.json の api → 既定 (カード 316: 本体が開いたセッションには HARBOR_API が渡らないので、pair の窓口を使う)
export const api = () => (process.env.HARBOR_API || savedApi() || DEFAULT_API).replace(/\/+$/, "");
function savedApi() {
  if (process.env.HARBOR_TOKEN) return null; // トークンを環境で渡すときは、窓口も環境か既定 (保存の窓口と組を違えない)
  try { const a = JSON.parse(fs.readFileSync(cfgFile(), "utf8")).api; return typeof a === "string" && /^https?:\/\//.test(a) ? a : null; } catch { return null; }
}

// トークンの置き場: git の中なら元のリポジトリ (worktree でも同じ) の作業フォルダの .tmp/harbor。
// git の外なら、今のフォルダから上へたどって .tmp/harbor を探し、無ければ今のフォルダ
function stateRoot() {
  try {
    const common = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (common && path.basename(common) === ".git") return path.dirname(common);
  } catch { /* git の外 */ }
  for (let d = process.cwd(); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, ".tmp", "harbor"))) return d;
    if (path.dirname(d) === d) break;
  }
  return process.cwd();
}
export const cfgFile = () => path.join(stateRoot(), ".tmp", "harbor", ".client.json");

export function readToken() {
  if (process.env.HARBOR_TOKEN) return process.env.HARBOR_TOKEN;
  try { return JSON.parse(fs.readFileSync(cfgFile(), "utf8")).token || null; } catch { return null; }
}
export function saveToken(token) {
  const f = cfgFile();
  fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
  fs.writeFileSync(f, JSON.stringify({ api: api(), token }, null, 2) + "\n", { mode: 0o600 });
  fs.chmodSync(f, 0o600);
}
export function needToken() {
  const t = readToken();
  if (!t) throw new Stop(2, "トークンがありません。先に `node cli/harbor.mjs pair` でプロジェクトを harbor につないでください");
  return t;
}
export function needConv() {
  const c = process.env.CLAUDE_CODE_SESSION_ID;
  if (!c) throw new Stop(2, "会話の ID (環境の CLAUDE_CODE_SESSION_ID) がありません。harbor が開いたセッションの中で実行してください");
  return c;
}

// 自分のカード (会話に結び付く回) が 404 のときは、回の記録が間に合っていないだけかもしれないので、
// 2 秒おきに 30 秒まで読み直す (HARBOR_RETRY_MS・HARBOR_RETRY_MAX_MS で試験向けに短くできる)
export async function call(method, route, body, token) {
  const interval = Number(process.env.HARBOR_RETRY_MS || 2000);
  const max = Number(process.env.HARBOR_RETRY_MAX_MS || 30_000);
  const retry = body ? body.conversationId !== undefined : route.includes("conversationId=");
  const until = Date.now() + max;
  for (;;) {
    const r = await callOnce(method, route, body, token);
    // 404-no-card (指した番号のカードが無い) は、待っても変わらない
    // 404-not-coordinator は、環境の鍵の窓口の分を callOnce がもう待った
    const waited = r.data?.code === "404-not-coordinator" && !!process.env.HARBOR_COORDINATOR_KEY;
    if (r.status !== 404 || r.data?.code === "404-no-card" || waited || !retry || Date.now() + interval > until) return r;
    await new Promise((ok) => setTimeout(ok, interval));
  }
}

// 受け取りの口 (POST /api/agent/coordinator-key)。S8 か許可の依頼で窓が開いている間だけ、新しい鍵が返る (前の鍵は無効になる)。
// 窓が無ければ 404 で、何も変わらない。受け取れなければ key は null (status は応答の番号。届かなければ 0)
export async function pickupKey(token, conv) {
  if (!safeConv(conv)) return { key: null, status: null };
  const r = await send("POST", "/api/agent/coordinator-key", { conversationId: conv }, token, null, { netFail: true });
  if (r.status !== 200 || typeof r.data?.key !== "string" || !r.data.key || !Number.isInteger(r.data?.projectId)) return { key: null, status: r.status };
  const replaced = fs.existsSync(coordinatorKeyFile(r.data.projectId, conv));
  const f = writeCoordinatorKey(r.data.projectId, conv, r.data.key);
  process.stderr.write(`harbor: 窓口の鍵を受け取り、${f} ${replaced ? "を置き換えました (前の鍵は無効)" : "に置きました"}\n`);
  return { key: r.data.key, status: r.status };
}
const pickupCoordinatorKey = async (token, conv) => (await pickupKey(token, conv)).key;
// permit list と inbox の前に呼ぶ (HB-732): 古い鍵がまだ通ると「断られたら受け取る」では受け取れないので、先に 1 回試す。
// 鍵を環境で渡した形では受け取らない (置き場の鍵は使われず、渡した鍵が無効になる)
export async function takeWaitingKey(token, conv) {
  if (!coordinatorKeyFromEnv()) await pickupCoordinatorKey(token, conv);
}
// 要件の下書きの口 (読む GET・直す PUT も) は、窓口なら窓口の鍵が要る (作業の回は回の鍵のまま・HB-850)
// 仕様変更の下書きの口も同じ (HB-851)・保守の下書きの口も同じ (HB-853)
const isDraftRoute = (route) => /^\/api\/agent\/(requirements(\/\d+)?|changes(\/\d+(\/(items(\/\d+)?|impacts\/\d+|lines(\/\d+)?))?)?|waiver-drafts|phase-drafts(\/\d+)?|support-drafts(\/\d+)?|support-requests\/\d+\/(decision|report)-draft)(\?|$)/.test(route);
const isCoordinatorRoute = (method, route) => isDraftRoute(route) || method === "POST" && /^\/api\/agent\/(inbox(\/reply)?|settings-proposals|human-checks(\/\d+\/withdraw)?|trace|overrides|run-tools|verify|assumptions\/\d+\/(verdict|answered)|requirements(\/\d+)?|changes(\/\d+\/(items|lines))?|phase-drafts|support-drafts|cards(\/\d+\/(move|edit|answer|note|retry|pr|goal))?|explain|usage-stats|coordinator-rows|flake-result|entrust\/(list|permits\/\d+\/(allow|back)|questions\/\d+\/answer)|permits(\/mine|\/\d+\/(withdraw|show|result)|\/project-add\/(places|\d+\/continue))?)$/.test(route);

// ボードを読む口 (cards・cards --show・--recent・--requests)。作業の回の会話はこれまでどおりで、窓口の会話は自分の鍵を添えると読める (カード 443)
const isBoardRead = (method, route) => method === "GET" && /^\/api\/agent\/(cards(\/(recent|\d+))?|requests)\?/.test(route);

let pickupTried = false;
// 鍵を添えて読む。鍵が無い・古い窓口の会話は 404-no-run になるので、1 回だけ受け取りを試す (harbor が開いたセッション = 回の鍵を持つ会話は試さない)
async function readBoard(method, route, token, opts) {
  const conv = new URLSearchParams(route.slice(route.indexOf("?"))).get("conversationId");
  let key = null;
  // 読む口は、鍵のファイルが読めなくても、作業の回の会話として続ける
  try { key = coordinatorKey(conv); } catch (e) { if (!(e instanceof Stop)) throw e; }
  const r = await send(method, route, undefined, token, key, opts);
  if (r.status === 404 && r.data?.code === "404-no-run" && !process.env.HARBOR_RUN_KEY && !coordinatorKeyFromEnv() && !pickupTried) {
    pickupTried = true;
    const got = await pickupCoordinatorKey(token, conv);
    if (got) return send(method, route, undefined, token, got, opts);
  }
  return r;
}
export async function callOnce(method, route, body, token, opts = {}) {
  if (isBoardRead(method, route)) return readBoard(method, route, token, opts);
  if (!isCoordinatorRoute(method, route)) return send(method, route, body, token, null, opts);
  const conv = body?.conversationId ?? new URLSearchParams(route.split("?")[1]).get("conversationId");
  let r = await send(method, route, body, token, coordinatorKey(conv), opts);
  // harbor が開いた窓口 (環境の鍵・カード 478): 新しい会話の ID は、開き終わるまで harbor に分からない。
  // その間の 404-not-coordinator は、5 秒おきに 30 秒まで送り直す (docs/coordinator-managed.md 3.2)
  if (process.env.HARBOR_COORDINATOR_KEY) {
    const interval = Number(process.env.HARBOR_RETRY_MS || 5000);
    const until = Date.now() + Number(process.env.HARBOR_RETRY_MAX_MS || 30_000);
    while (r.status === 404 && r.data?.code === "404-not-coordinator" && Date.now() + interval <= until) {
      await new Promise((ok) => setTimeout(ok, interval));
      r = await send(method, route, body, token, coordinatorKey(conv), opts);
    }
  }
  // 鍵が無い・古い: 置き場を使う形 (環境で鍵を渡していない) なら、受け取りを 1 回だけ試して、受け取れたら送り直す
  if (r.status === 404 && r.data?.code === "404-not-coordinator" && !coordinatorKeyFromEnv() && !pickupTried) {
    pickupTried = true;
    const key = await pickupCoordinatorKey(token, conv);
    if (key) return send(method, route, body, token, key, opts);
  }
  return r;
}

// server が求める最小の版より、この写しが古ければ、1 回だけ stderr に知らせる (止めない)。
// 応答を読むたびに見るので、窓口の口の 404 でも、断りの文より先に出る
let skewTold = false;
function warnIfStale(res) {
  const min = Number(res.headers.get("x-harbor-min-cli"));
  if (skewTold || !(min > CLI_VERSION)) return;
  skewTold = true;
  process.stderr.write(`harbor: CLI の写しが古いです (この写しの版 ${CLI_VERSION}・harbor が求める版 ${min})。harbor のリポジトリで \`node cli/install.mjs <このプロジェクトのフォルダ>\` を実行して入れ直してください (harbor 自身なら \`node cli/install.mjs .\`)\n`);
}

// harbor は起動の突き合わせの間、書き込みを 503 で断る (HB-686。処理していないので、送り直してよい)。
// 突き合わせ (約 2 分) より長く、10 秒おきに 5 分まで送り直す (HARBOR_BUSY_MS・HARBOR_BUSY_MAX_MS で試験向けに短くできる)
async function send(method, route, body, token, coordKey, opts = {}) {
  const interval = Number(process.env.HARBOR_BUSY_MS || 10_000);
  const until = Date.now() + Number(process.env.HARBOR_BUSY_MAX_MS || 300_000);
  let told = false;
  for (;;) {
    const r = await sendOnce(method, route, body, token, coordKey, opts);
    if (r.status !== 503 || Date.now() + interval > until) return r;
    if (!told) process.stderr.write("harbor: サーバが起動中で受けられません (503)。受けるまで送り直します (最長 5 分。止まったら、同じ命令をもう一度)\n");
    told = true;
    await new Promise((ok) => setTimeout(ok, interval));
  }
}

async function sendOnce(method, route, body, token, coordKey, { netFail = false } = {}) {
  let res;
  try {
    res = await fetch(api() + route, {
      method,
      headers: {
        "content-type": "application/json",
        "x-harbor-cli-version": String(CLI_VERSION),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        // harbor がセッションを開くときに渡した、この回だけの鍵。同じ PC の別の回の会話の ID を使っても、鍵が無ければ通らない
        ...(process.env.HARBOR_RUN_KEY ? { "x-harbor-run-key": process.env.HARBOR_RUN_KEY } : {}),
        // 窓口の専用の鍵 (カード 376)。窓口の口 (card move・new・edit・note・question answer・settings propose・inbox) と、ボードを読む口 (カード 443) だけに付ける
        ...(coordKey ? { "x-harbor-coordinator-key": coordKey } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) {
    if (netFail) return { status: 0, data: null };
    throw new Stop(6, `harbor の窓口 (${api()}) に届きません。HARBOR_API を確かめてください`);
  }
  warnIfStale(res);
  let data = null;
  const text = await res.text();
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  return { status: res.status, data };
}

// ---- 追跡の回収 (カード 454・docs/traceability.md 3.3・3.4)
export const tracePost = (conversationId, token) => (data) => call("POST", "/api/agent/trace", { conversationId, data }, token);
// 回収の設定 (設計の置き場・カード 647)
export const traceAsk = (token) => () => call("POST", "/api/agent/trace/setting", {}, token);
