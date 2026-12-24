// 納品の証跡を集めて harbor に送る (docs/delivery-bundle.md 1 章・カード 463)。harbor.mjs が読み込む。
// 指した commit を一時の作業場所に出して、プロジェクトの設定 evidence.command を流し、決まった名前のファイルを読む。
// 送らないもの: 試験の失敗の出力・ソースの中身・脆弱性の説明・PC の絶対の道。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { parseJunit, sendCases } from "./trace.mjs";

export const KINDS = ["test", "coverage", "sbom", "vuln"]; // コマンドが置くファイル。ほかに history (版の commit の並び) を git から作る
export const CHUNK_BYTES = 60_000; // server の本文の上限 (100KB) より小さく分ける
const str = (v) => (typeof v === "string" && v ? v : null);
const list = (v) => (Array.isArray(v) ? v : []);
const ABSOLUTE = /^(\/|[A-Za-z]:[\\/]|\\\\|file:)/;

// 道をリポジトリの中の道に直す。直せなければ null
function inRepo(file, root) {
  let f = String(file).replace(/^file:\/\//, "");
  if (path.isAbsolute(f)) f = path.relative(root, f);
  f = path.posix.normalize(f.split(path.sep).join("/"));
  return !f || f === "." || f === ".." || f.startsWith("../") || ABSOLUTE.test(f) ? null : f;
}

// ---- 4 つの形の読み手。返す値: { rows, dropped, tool?, toolVersion? }。読めなければ投げる

// 根の要素 (testsuites か testsuite) が閉じているか。自分で閉じた形は、その 1 要素だけのときに許す
// (中の <testcase …/> や <failure …/> で終わる切れ端を通さない)
function complete(xml) {
  const misc = String.raw`(?:\s|<\?[\s\S]*?\?>|<!--(?:(?!-->)[\s\S])*-->|<!DOCTYPE[^>]*>)*`;
  const open = new RegExp(String.raw`^\uFEFF?${misc}<(testsuites?)(?=[\s/>])`).exec(xml);
  if (!open) return false;
  const attrs = String.raw`(?:\s+[^\s=/<>]+\s*=\s*(?:"[^"]*"|'[^']*'))*\s*`;
  if (new RegExp(`^${attrs}/>${misc}$`).test(xml.slice(open[0].length))) return true;
  return new RegExp(String.raw`</${open[1]}\s*>${misc}$`).test(xml);
}

export function readTest(xml, root, name) {
  if (!complete(xml)) throw new Error("JUnit XML でない (途中で切れた)");
  const rows = [];
  let dropped = 0;
  // 名前や道に混ざった、作業場所と利用者のフォルダの絶対の道を消す
  const scrub = (s) => s.split(root + "/").join("").split(os.homedir()).join("~");
  for (const c of parseJunit(xml, root, name)) {
    const file = inRepo(c.file, root);
    if (file) rows.push({ ...c, file, name: scrub(c.name) });
    else dropped++;
  }
  return { rows, dropped };
}

// lcov。SF が相対で、根に無く sub の下にあれば、sub を付ける (モノレポで置き場を分けたとき)。同じファイルは行を合わせる
export function readLcov(text, root, sub, files = new Map()) {
  if (!/^SF:/m.test(text) || !/^end_of_record\s*$/m.test(text)) throw new Error("lcov でない (SF か end_of_record が無い)");
  let cur = null, dropped = 0;
  for (const line of text.split(/\r?\n/)) {
    const [, key, value] = /^([A-Z]+):(.*)$/.exec(line) || [];
    if (key === "SF") {
      let f = value.trim();
      if (sub && !path.isAbsolute(f) && !fs.existsSync(path.join(root, f)) && fs.existsSync(path.join(root, sub, f))) f = path.join(sub, f);
      const file = inRepo(f, root);
      if (!file) { dropped++; cur = null; continue; }
      cur = files.get(file) || { file, da: new Map(), br: new Map(), sum: {} };
      files.set(file, cur);
    } else if (!cur) continue;
    else if (key === "DA") {
      const [n, hits] = value.split(",");
      cur.da.set(n, Math.max(cur.da.get(n) || 0, Number(hits) || 0));
    } else if (key === "BRDA") {
      const [n, block, br, taken] = value.split(",");
      const k = `${n},${block},${br}`;
      cur.br.set(k, Math.max(cur.br.get(k) || 0, Number(taken) || 0));
    } else if (["LF", "LH", "BRF", "BRH"].includes(key)) cur.sum[key] = Number(value) || 0;
  }
  return { files, dropped };
}
const coverageRows = (files) => [...files.values()].map((f) => {
  const hit = (m) => [...m.values()].filter((v) => v > 0).length;
  return {
    file: f.file,
    lines: f.da.size || f.sum.LF || 0, linesHit: f.da.size ? hit(f.da) : f.sum.LH || 0,
    branches: f.br.size || f.sum.BRF || 0, branchesHit: f.br.size ? hit(f.br) : f.sum.BRH || 0,
  };
});

export function readSbom(json) {
  const o = JSON.parse(json);
  if (o?.bomFormat !== "CycloneDX") throw new Error("CycloneDX でない");
  const rows = [];
  const walk = (components) => {
    for (const c of list(components)) {
      const name = [c.group, c.name].filter(Boolean).join("/");
      if (name) {
        const licenses = list(c.licenses).map((l) => str(l?.expression) || str(l?.license?.id) || str(l?.license?.name)).filter(Boolean);
        rows.push({ name, version: str(c.version), purl: str(c.purl), type: str(c.type), licenses });
      }
      walk(c.components);
    }
  };
  walk(o.components);
  const tool = list(o.metadata?.tools?.components ?? o.metadata?.tools)[0];
  return { rows, dropped: 0, tool: str(tool?.name), toolVersion: str(tool?.version) };
}

// OSV-Scanner の JSON。source.path (PC の道) と説明は読まない
export function readOsv(json) {
  const o = JSON.parse(json);
  if (!Array.isArray(o?.results)) throw new Error("OSV-Scanner の JSON でない (results が無い)");
  const rows = [];
  for (const p of o.results.flatMap((r) => list(r?.packages))) {
    for (const v of list(p.vulnerabilities)) {
      const group = list(p.groups).find((g) => list(g.ids).includes(v.id));
      const score = group?.max_severity ? Number(group.max_severity) : NaN;
      const fixed = list(v.affected).filter((a) => !a.package?.name || a.package.name === p.package?.name)
        .flatMap((a) => list(a.ranges)).flatMap((r) => list(r.events)).map((e) => str(e.fixed)).filter(Boolean);
      rows.push({ id: v.id, aliases: list(v.aliases), package: p.package?.name, version: str(p.package?.version), ecosystem: str(p.package?.ecosystem), severity: Number.isFinite(score) ? score : null, fixed: [...new Set(fixed)] });
    }
  }
  return { rows, dropped: 0, tool: "osv-scanner" };
}

// 名前で外した試験の一覧 (カード HB-1081)。[{ name, file, reason }]。0 本でも [] を書く。無ければ「記録なし」で、0 本とは数えない。
// 訳 (reason) の無いものは、そのまま送って harbor が数える。名前・道が無いものが 1 つでもあれば、全体を読めないものとする
export const EXCLUDED_FILE = "excluded-tests.json";
export function readExcluded(evidenceDir, root) {
  const item = { kind: "excluded", status: "ok", reason: null, rows: [], dropped: 0, tool: os.type(), toolVersion: null };
  const file = path.join(evidenceDir, EXCLUDED_FILE);
  if (!fs.existsSync(file)) return { ...item, status: "missing", reason: "ファイルが無い" };
  try {
    const rows = JSON.parse(fs.readFileSync(file, "utf8")).map((x) => ({ name: x.name.trim(), file: str(x.file) && inRepo(x.file, root), reason: str(x.reason)?.trim() || null }));
    if (rows.some((x) => !x.name || !x.file)) throw new Error("名前か道が無い");
    return { ...item, rows };
  } catch {
    return { ...item, status: "invalid", reason: `読めない: ${EXCLUDED_FILE}` };
  }
}

// ---- ファイルを集めて、種類ごとの結果にする

const MATCH = {
  coverage: /^lcov[^/]*\.info$/,
  sbom: /^sbom[^/]*\.cdx\.json$/,
  vuln: /^osv[^/]*\.json$/,
};
const found = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).map(String).sort().filter((f) => fs.statSync(path.join(dir, f)).isFile()) : []);

// code はコマンドの終了コード。返す値: [{ kind, status, reason, rows, dropped, tool, toolVersion }]
export function gather({ evidenceDir, traceDir, root, code }) {
  const names = { test: [traceDir, found(traceDir).filter((f) => f.endsWith(".xml"))] };
  for (const [kind, re] of Object.entries(MATCH)) names[kind] = [evidenceDir, found(evidenceDir).filter((f) => re.test(path.basename(f)))];
  return KINDS.map((kind) => {
    const [dir, files] = names[kind];
    const exit = code === 0 ? null : `コマンドが終了 ${code}`;
    const item = { kind, status: "ok", reason: exit, rows: [], dropped: 0, tool: null, toolVersion: null };
    if (!files.length) return { ...item, status: exit ? "failed" : "missing", reason: exit || "ファイルが無い" };
    const coverage = new Map(), sbom = new Map(), broken = [];
    for (const f of files) {
      try {
        const text = fs.readFileSync(path.join(dir, f), "utf8");
        const sub = path.dirname(f) === "." ? "" : path.dirname(f);
        const r = kind === "test" ? readTest(text, root, path.basename(f))
          : kind === "coverage" ? readLcov(text, root, sub, coverage)
            : kind === "sbom" ? readSbom(text) : readOsv(text);
        item.dropped += r.dropped;
        item.tool ||= r.tool || null;
        item.toolVersion ||= r.toolVersion || null;
        if (kind === "sbom") for (const row of r.rows) sbom.set(row.purl || `${row.name}@${row.version}`, row);
        else for (const row of r.rows || []) item.rows.push(row);
      } catch {
        broken.push(f); // 誤りの文は出さない (中身の一部が混ざる)
      }
    }
    if (kind === "coverage") item.rows = coverageRows(coverage);
    if (kind === "sbom") item.rows = [...sbom.values()];
    if (broken.length) return { ...item, status: "invalid", reason: `読めない: ${broken.join(", ")}`.slice(0, 200) };
    // 落ちたコマンドの試験の結果は、失敗の行が無ければ、通ったことにしない
    if (kind === "test" && exit && !item.rows.some((r) => r.status === "fail")) return { ...item, status: "failed" };
    return item;
  });
}

// 中身を server の本文の上限より小さく分ける。中身が無くても 1 組は送る (状態を残す)
export function payloads(item, limit = CHUNK_BYTES) {
  const groups = [[]];
  let n = 0;
  for (const row of item.rows) {
    const s = Buffer.byteLength(JSON.stringify(row)) + 1;
    if (groups.at(-1).length && (n + s > limit || groups.at(-1).length >= 2000)) { groups.push([]); n = 0; }
    groups.at(-1).push(row);
    n += s;
  }
  return groups.map((rows, i) => ({ ...item, rows, dropped: i === 0 ? item.dropped : 0, part: i + 1, parts: groups.length }));
}

// ---- 版の commit の並び (カード 464)。server はリポジトリを読まないので、版に入ったカードと、カードの無い commit はここから調べる

export function readHistory(root, sha) {
  const git = (...a) => execFileSync("git", ["-C", root, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 256 * 1024 * 1024 });
  const item = { kind: "history", status: "ok", reason: null, rows: [], dropped: 0, tool: "git", toolVersion: null };
  // 浅い clone は、親が欠けて並びが途中で切れる
  if (git("rev-parse", "--is-shallow-repository").trim() === "true") return { ...item, status: "invalid", reason: "浅い clone なので、commit の並びが途中で切れる" };
  item.rows = git("log", "--format=%H%x09%P%x09%s", sha, "--").split("\n").filter(Boolean).map((line) => {
    const [id, parents, ...subject] = line.split("\t");
    return { sha: id, parents: parents.split(" ").filter(Boolean), subject: subject.join(" ").slice(0, 100) };
  });
  return item;
}

// ---- 流す

const SECRET_ENV = ["HARBOR_TOKEN", "HARBOR_RUN_KEY", "HARBOR_COORDINATOR_KEY", "HARBOR_COORDINATOR_KEY_FILE", "NODE_TEST_CONTEXT"]; // 流す命令に渡さない

// 指した commit を一時の作業場所に出してコマンドを流し、読んだ結果を返す。手元の直しかけは混ざらない
export async function collect({ root, sha, command, log }) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "harbor-evidence-")));
  const work = path.join(tmp, "work"), evidenceDir = path.join(tmp, "evidence"), traceDir = path.join(tmp, "trace");
  const git = (...a) => execFileSync("git", ["-C", root, ...a], { stdio: ["ignore", "pipe", "pipe"] });
  let added = false;
  try {
    git("worktree", "add", "-q", "--detach", work, sha);
    added = true;
    fs.mkdirSync(evidenceDir);
    fs.mkdirSync(traceDir);
    const env = { ...process.env, HARBOR_EVIDENCE_DIR: evidenceDir, HARBOR_TRACE_DIR: traceDir };
    for (const k of SECRET_ENV) delete env[k];
    fs.mkdirSync(path.dirname(log), { recursive: true });
    const out = fs.openSync(log, "w");
    const code = await new Promise((ok) => {
      const p = spawn("bash", ["-c", command], { cwd: work, env, stdio: ["ignore", out, out] });
      p.on("error", () => ok(127));
      p.on("close", (c) => ok(c ?? 128));
    });
    fs.closeSync(out);
    return { code, items: [...gather({ evidenceDir, traceDir, root: work, code }), readHistory(root, sha), readExcluded(evidenceDir, work)] };
  } finally {
    if (added) { try { git("worktree", "remove", "--force", work); } catch { /* 下で消し、prune は git に任せる */ } }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// 反映の前の稽古 (カード HB-1081): リポジトリの根で、命令 1 つをシェルを通さずに流す。出力は log だけに残し、送るのは終了コードと時間だけ
export async function rehearse({ root, argv, log }) {
  const env = { ...process.env };
  for (const k of SECRET_ENV) delete env[k];
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const out = fs.openSync(log, "w");
  const from = Date.now();
  const code = await new Promise((ok) => {
    const p = spawn(argv[0], argv.slice(1), { cwd: root, env, stdio: ["ignore", out, out] });
    p.on("error", () => ok(127));
    p.on("close", (c) => ok(c ?? 128));
  });
  fs.closeSync(out);
  return { code, ms: Date.now() - from };
}
export async function sendRehearsal({ post, sha, command, code, ms }) {
  const r = await post({ uploadId: randomUUID(), sha, commandHash: null, exitCode: code, item: { kind: "rehearsal", status: code === 0 ? "ok" : "failed", rows: [{ command, ms }], dropped: 0, part: 1, parts: 1 } });
  if (r.status !== 200) throw new Error(`窓口が ${r.status} を返しました`);
}

// post(data) は harbor の窓口の応答 { status, data } を返す。200 でなければ投げる
export async function send({ post, sha, command, code, items }) {
  const uploadId = randomUUID();
  const commandHash = createHash("sha256").update(command).digest("hex");
  for (const item of items) {
    for (const part of payloads(item)) {
      const r = await post({ uploadId, sha, commandHash, exitCode: code, item: part });
      if (r.status !== 200) throw new Error(`窓口が ${r.status} を返しました`);
    }
  }
}

// 同じ結果を試験の台帳にも送る (カード HB-1094)。もう 1 回流して trace tests を打たなくてよい。
// ブランチの名前は、本物のブランチと重ならないものにする (次の取り込みの結果で、この版の合格が上書きされないように)
export const LEDGER_BRANCH = "evidence collect";
export async function sendLedger({ post, root, sha, code, items }) {
  const test = items.find((i) => i.kind === "test");
  if (test?.status !== "ok") return 0; // 読めない・途中で切れた結果は、一部だけを台帳に入れない
  await sendCases({ post, root, sha, branch: LEDGER_BRANCH, source: "full", cases: test.rows, clean: code === 0 && !test.dropped });
  return test.rows.length;
}

const WORDS = { ok: "取れた", missing: "ファイルが無い", invalid: "読めない", failed: "コマンドが失敗" };
export const describe = (items) => items.map((i) => `  ${i.kind}: ${WORDS[i.status]} (${i.rows.length} 件${i.dropped ? `・落とした ${i.dropped} 件` : ""})${i.reason ? ` — ${i.reason}` : ""}`).join("\n");
