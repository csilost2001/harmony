// この PC の harbor の窓口の候補を探す (install.mjs も使う)
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { DEFAULT_API, api } from "./_net.mjs";

// --- 窓口の候補を探す (カード 415) ---
const DEFAULT_AGENT_API_PORT = 18785; // scripts/harbor-local.sh の AGENT_API_PORT (人の印が付く forward の口)
const isUrl = (u) => typeof u === "string" && /^https?:\/\//.test(u);
const trimUrl = (u) => u.replace(/\/+$/, "");
const run = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"] }); } catch { return ""; } };

// docker compose で動いている harbor-local の、env のファイルの道と、server の公開の番号
function dockerHarbor() {
  const out = run("docker", ["ps", "--filter", "label=com.docker.compose.project=harbor-local", "--format",
    '{{.Label "com.docker.compose.service"}}\t{{.Label "com.docker.compose.project.environment_file"}}\t{{.Ports}}']);
  const envFiles = new Set(), serverPorts = [];
  for (const line of out.split("\n")) {
    const [service, envFile, ports = ""] = line.split("\t");
    if (envFile) envFiles.add(envFile);
    const m = service === "server" && /(?:127\.0\.0\.1|0\.0\.0\.0):(\d+)->/.exec(ports);
    if (m) serverPorts.push(m[1]);
  }
  return { envFiles: [...envFiles], serverPorts };
}

// 候補の口を、確からしい順に並べる。roots は harbor のリポジトリのフォルダ (install.mjs が自分の場所を渡す)
function apiCandidates(roots = []) {
  if (process.env.HARBOR_CANDIDATES !== undefined) return process.env.HARBOR_CANDIDATES.split(",").map((u) => u.trim()).filter(isUrl).map(trimUrl);
  const docker = dockerHarbor();
  const allRoots = new Set([...roots, ...docker.envFiles.map((f) => path.dirname(path.dirname(f)))]);
  const envFiles = new Set([...docker.envFiles, ...[...allRoots].map((r) => path.join(r, ".tmp", "harbor-local.env"))]);
  const found = [];
  // harbor のリポジトリ自身がつないでいる口 (読むのは api だけ)
  for (const r of allRoots) {
    try { found.push(JSON.parse(fs.readFileSync(path.join(r, ".tmp", "harbor", ".client.json"), "utf8")).api); } catch { /* 無い */ }
  }
  // env のファイルから読むのは、番号の行だけ
  const envPort = (name) => [...envFiles].map((f) => {
    try { return new RegExp(`^${name}=(\\d+)\\s*$`, "m").exec(fs.readFileSync(f, "utf8"))?.[1]; } catch { return undefined; }
  }).find(Boolean);
  const agentPort = process.env.HARBOR_AGENT_API_PORT || envPort("HARBOR_AGENT_API_PORT") || DEFAULT_AGENT_API_PORT;
  const serverPorts = [...docker.serverPorts, envPort("SERVER_PORT")].filter(Boolean);
  for (const port of [agentPort, ...serverPorts]) found.push(`http://127.0.0.1:${port}`);
  found.push(DEFAULT_API);
  return [...new Set(found.filter(isUrl).map(trimUrl))];
}

// トークン無し・空の本文の pair で確かめる (頼みは作られない)。400 = 届いて、人の印も付く (pair が通る口)。401 = 印が付かない直の口
export async function probeApi(url) {
  try {
    const res = await fetch(`${trimUrl(url)}/api/agent/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}", signal: AbortSignal.timeout(2000) });
    await res.body?.cancel();
    return res.status === 400;
  } catch { return false; }
}

// pair が通りそうな口 (確からしい順)
export async function discoverApis(roots = []) {
  const list = apiCandidates(roots);
  const ok = await Promise.all(list.map(probeApi));
  return list.filter((_, i) => ok[i]);
}

export async function candidateHelp() {
  const current = api();
  const found = (await discoverApis()).filter((u) => u !== current);
  if (!found.length) return "この PC で、ほかに届く harbor の窓口は見つかりませんでした。harbor が動いているかを確かめ、口を HARBOR_API に指してください (docs/operation.md 18 章)";
  const script = path.relative(process.cwd(), process.argv[1]) || process.argv[1];
  return ["この PC で見つけた harbor の窓口の候補:", ...found.map((u) => `  ${u}`), `次のように指して、やり直してください: HARBOR_API=${found[0]} node ${script} pair`].join("\n");
}
