/**
 * generate-code の開発コンテナの雛形 (4 組合せ) の形の検査 (#1573)。
 * Playwright MCP (ブラウザの自動操作) が、4 組合せすべてに同じ形で入っていることを確かめる。
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const TEMPLATES = path.join(REPO, "ai-skills/generate-code/templates/devcontainer");
const COMBOS = ["nestjs-nextjs", "nestjs-nextjs-split", "nestjs-thymeleaf", "spring-boot-nextjs", "spring-boot-thymeleaf"] as const;
const OUTPUT_DIR = "/workspaces/app/.tmp/playwright-mcp";
const COMMON_ARGS = ["-y", "@playwright/mcp@latest"];
const TAIL_ARGS = ["--isolated", "--browser", "chromium", "--output-dir", OUTPUT_DIR];
const INSTALL_WITH_DEPS = "npx -y -p @playwright/mcp@latest playwright install --with-deps chromium";

interface McpServer {
  type: string;
  command?: string;
  args?: string[];
  url?: string;
}

const read = (combo: string, rel: string) => fs.readFileSync(path.join(TEMPLATES, combo, rel), "utf8");
const mcpServers = (combo: string) => (JSON.parse(read(combo, ".mcp.json")) as { mcpServers: Record<string, McpServer> }).mcpServers;
/** devcontainer.json は素の JSON で書く方針だが、コメントがあっても読めるように行コメントを除いてから読む。 */
const devcontainer = (combo: string) =>
  JSON.parse(read(combo, ".devcontainer/devcontainer.json").split("\n").filter((l) => !l.trim().startsWith("//")).join("\n")) as {
    postCreateCommand: string;
    postStartCommand: string;
  };

describe.each(COMBOS)("雛形 %s の Playwright MCP (#1573)", (combo) => {
  it(".mcp.json は harmony・playwright・playwright-headed の 3 項目を持つ", () => {
    const servers = mcpServers(combo);
    expect(Object.keys(servers).sort()).toEqual(["harmony", "playwright", "playwright-headed"]);
    expect(servers.harmony).toEqual({ type: "http", url: "http://localhost:5179/mcp" });
  });

  it("playwright は headless・隔離・chromium で、出力先を .tmp/playwright-mcp にする (args は配列ごと完全一致)", () => {
    const p = mcpServers(combo).playwright;
    expect(p.type).toBe("stdio");
    expect(p.command).toBe("npx");
    expect(p.args).toEqual([...COMMON_ARGS, "--headless", ...TAIL_ARGS]);
  });

  it("playwright-headed は --headless だけ持たず、それ以外は playwright と同じ (args は配列ごと完全一致)", () => {
    const h = mcpServers(combo)["playwright-headed"];
    expect(h.type).toBe("stdio");
    expect(h.command).toBe("npx");
    expect(h.args).toEqual([...COMMON_ARGS, ...TAIL_ARGS]);
  });

  it("postCreateCommand の末尾で依存ライブラリつきの chromium を入れ (失敗しても止めない)、postStartCommand で入れ直す", () => {
    const d = devcontainer(combo);
    // 末尾の (…|| echo '…') で包む。入れられなくても postCreate 全体は失敗しない
    expect(d.postCreateCommand).toContain(`&& (${INSTALL_WITH_DEPS} || echo '`);
    expect(d.postCreateCommand.endsWith("')")).toBe(true);
    expect(d.postCreateCommand.slice(d.postCreateCommand.lastIndexOf("|| echo '") + 9, -2)).not.toContain("'");
    // 既存の並び (Codex CLI の導入 → Claude の設定ファイル) は変えない
    expect(d.postCreateCommand.indexOf("npm install -g @openai/codex")).toBeGreaterThan(-1);
    expect(d.postCreateCommand.indexOf("npm install -g @openai/codex")).toBeLessThan(d.postCreateCommand.indexOf("playwright install"));
    expect(d.postStartCommand.startsWith("(npx -y -p @playwright/mcp@latest playwright install chromium >/dev/null 2>&1 || echo ")).toBe(true); // 起動のたびの出力は捨て、失敗のときだけ案内 (#1579)
    expect(d.postStartCommand).not.toContain("--with-deps");
  });

  it("postStartCommand は playwright install の出力を捨て、失敗のときだけ案内を出す。postCreateCommand は出力を捨てない (#1579)", () => {
    const d = devcontainer(combo);
    const INSTALL = "npx -y -p @playwright/mcp@latest playwright install chromium";
    // (cmd >/dev/null 2>&1 || echo '…'): 括弧でくくり、|| が失敗だけに効く
    expect(d.postStartCommand).toMatch(/^\(npx -y -p @playwright\/mcp@latest playwright install chromium >\/dev\/null 2>&1 \|\| echo '[^']+'\)$/);
    // postCreate は apt の進み具合が見えるよう、出力を捨てない (>/dev/null も 2>&1 も playwright install の前後に無い)
    const pc = d.postCreateCommand.slice(d.postCreateCommand.indexOf("&& (npx -y -p @playwright"));
    expect(pc).not.toContain("/dev/null");
    expect(pc).not.toContain("2>&1");
    // 実際に sh で、導入コマンドを成功 / 失敗するダミーに置き換えて動かす
    const run = (dummy: string) => spawnSync("sh", ["-c", d.postStartCommand.replace(INSTALL, `{ ${dummy}; }`)], { encoding: "utf8" });
    const ok = run("echo 'WARNING: npx playwright install without first installing' >&2; echo more; true");
    expect(ok.status).toBe(0);
    expect(ok.stdout + ok.stderr).toBe(""); // 成功なら WARNING も含めて何も出ない
    const ng = run("echo 'WARNING' >&2; false");
    expect(ng.status).toBe(0); // 失敗でも起動は止めない
    expect(ng.stdout).toContain("Playwright のブラウザを入れられませんでした");
    expect(ng.stdout).toContain(INSTALL); // 案内に、手で入れるコマンドが入っている
    expect(ng.stdout + ng.stderr).not.toContain("WARNING"); // 失敗のときも、捨てた出力は出さない
    expect(ng.stdout.trim().split("\n")).toHaveLength(1);
  });
  it("README の Playwright の節に、初回の postCreate の WARNING は無視してよい旨がある (#1579)", () => {
    const readme = read(combo, "README.snippet.md");
    expect(readme).toContain("npx playwright install without first installing your project's dependencies");
    expect(readme).toContain("無視してよい");
  });

  it("compose.yml の dev に WSLg の X11 の volumes 2 行と DISPLAY を渡す", () => {
    const compose = read(combo, ".devcontainer/compose.yml");
    const dev = compose.slice(compose.indexOf("  dev:"), compose.indexOf("  harmony:"));
    expect(dev).toMatch(/^\s+- \/tmp\/\.X11-unix:\/tmp\/\.X11-unix$/m);
    expect(dev).toMatch(/^\s+- \/mnt\/wslg:\/mnt\/wslg$/m);
    expect(dev).toMatch(/^\s+environment:\n\s+DISPLAY: ":0"$/m);
    // harmony 側には渡さない
    expect(compose.slice(compose.indexOf("  harmony:"))).not.toContain("wslg");
  });

  it(".tmp/.gitignore は中身を全部無視し、自分自身だけ残す", () => {
    expect(read(combo, ".tmp/.gitignore").split("\n").filter((l) => l !== "")).toEqual(["*", "!.gitignore"]);
  });

  it("README.snippet.md に Playwright MCP の節がある", () => {
    const readme = read(combo, "README.snippet.md");
    expect(readme).toContain("## ブラウザの自動操作 (Playwright MCP)");
    expect(readme).toContain("playwright-headed");
    expect(readme).toContain("mountWaylandSocket=false");
    expect(readme).toContain("npx -y -p @playwright/mcp@latest playwright install chromium");
    expect(readme).toContain(".tmp/playwright-mcp/");
    expect(readme).toContain("designer__workspace_close");
    expect(readme).not.toContain("5-10 分");
  });
});

describe("組合せの Playwright MCP の設定が同じ", () => {
  it(".mcp.json は 4 組合せで完全に同一", () => {
    const first = read(COMBOS[0], ".mcp.json");
    for (const c of COMBOS.slice(1)) expect(read(c, ".mcp.json")).toBe(first);
  });

  it("Playwright の導入コマンドは 4 組合せで同一", () => {
    const base = devcontainer(COMBOS[0]);
    const tail = (cmd: string) => cmd.slice(cmd.indexOf("&& (npx -y -p @playwright"));
    expect(tail(base.postCreateCommand)).toContain(INSTALL_WITH_DEPS);
    for (const c of COMBOS.slice(1)) {
      const d = devcontainer(c);
      expect(d.postStartCommand).toBe(base.postStartCommand);
      expect(tail(d.postCreateCommand)).toBe(tail(base.postCreateCommand));
    }
  });

  it(".tmp/.gitignore の例外が効く (ルートの .gitignore に無視されない)", () => {
    // REPO が git 管理下であることを前提にする
    for (const c of COMBOS) {
      const rel = path.posix.join("ai-skills/generate-code/templates/devcontainer", c, ".tmp/.gitignore");
      const r = spawnSync("git", ["check-ignore", "-q", "--no-index", rel], { cwd: REPO });
      expect(r.error).toBeUndefined();
      // 追跡済みのファイルは --no-index が無いと常に「無視されない」になるので付ける。0 = 無視される、1 = 無視されない
      expect(r.status, `${rel} が無視されている`).toBe(1);
    }
  });
});

describe.each(COMBOS)("雛形 %s に html-qa の鍵の mount が無い (#1608)", (combo) => {
  it("html-qa は承認とトークンでつなぐ (csilost2001/html-qa) ので、共有の場所の鍵の mount (#1595) と initializeCommand を持たない", () => {
    expect(read(combo, ".devcontainer/compose.yml")).not.toContain("html-qa");
    expect(read(combo, ".devcontainer/devcontainer.json")).not.toContain("html-qa");
  });
});

describe("共通の Claude Code の許可 (#1597)", () => {
  const SCRIPT_REL = ".devcontainer/scripts/shared-claude-settings.sh";
  const harmonyScript = fs.readFileSync(path.join(REPO, SCRIPT_REL), "utf8");
  const stripComments = (text: string) => text.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");

  it("Harmony 本体の開発コンテナ: managed-settings.json を /etc/claude-code に読み取り専用で差し込み、起こす前に確かめる", () => {
    const d = JSON.parse(stripComments(fs.readFileSync(path.join(REPO, ".devcontainer/devcontainer.json"), "utf8"))) as { initializeCommand: string; mounts: string[] };
    expect(d.mounts).toContain("source=${localEnv:HOME}/.agent-containers/.shared/claude/managed-settings.json,target=/etc/claude-code/managed-settings.json,type=bind,readonly");
    expect(d.initializeCommand).toContain(`bash "\${localWorkspaceFolder}/${SCRIPT_REL}"`);
    // ほかの管理設定の置き場 (managed-settings.d・managed-mcp.json) は差し込まない (確かめの外になるため)。差し込むのはファイル 1 つだけ
    expect(d.mounts.filter((m) => m.includes("/etc/claude-code"))).toHaveLength(1);
    expect(fs.statSync(path.join(REPO, SCRIPT_REL)).mode & 0o111).not.toBe(0);
  });

  describe.each(COMBOS)("雛形 %s", (combo) => {
    it("compose.yml の dev サービスが :ro で差し込み、initializeCommand が確かめのスクリプトを呼ぶ。スクリプトは Harmony 本体と同じ中身", () => {
      const compose = read(combo, ".devcontainer/compose.yml");
      const dev = compose.slice(compose.indexOf("  dev:"), compose.indexOf("  harmony:"));
      // 長い書き方で、読み取り専用・元が無いときにフォルダを作らない
      expect(dev).toContain('      - { type: bind, source: "${HOME}/.agent-containers/.shared/claude/managed-settings.json", target: /etc/claude-code/managed-settings.json, read_only: true, bind: { create_host_path: false } }');
      expect(compose.slice(compose.indexOf("  harmony:"))).not.toContain("managed-settings");
      const d = JSON.parse(stripComments(read(combo, ".devcontainer/devcontainer.json"))) as { initializeCommand: string; mounts: string[] };
      expect(d.initializeCommand).toBe(`bash "\${localWorkspaceFolder}/${SCRIPT_REL}"`);
      // compose 方式では devcontainer.json の mounts の readonly が落ちるので、そちらには置かない
      expect(d.mounts.some((m) => m.includes("managed-settings"))).toBe(false);
      expect(read(combo, SCRIPT_REL)).toBe(harmonyScript);
      expect(fs.statSync(path.join(TEMPLATES, combo, SCRIPT_REL)).mode & 0o111).not.toBe(0);
    });
  });
});
