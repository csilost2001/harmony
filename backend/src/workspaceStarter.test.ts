/**
 * 最初の画面の「サンプルを開く」「名前で新しく作る」の守り (#1782)。
 * 名前の決まり・既定のフォルダの外に出ないこと・上書きしないこと・シンボリックリンク・作りかけの片付け・同時の作成。
 * RPC の守り (道を受け取らない・固定モード・権限) は wsHandlers/workspaceStarter.handlers.test.ts。
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  workspaceFolderName,
  previewCreate,
  createNamedWorkspace,
  listSamples,
  copySample,
  findPreviousCopy,
  resolveWorkspacesBaseDir,
  baseDirProblem,
  displayLocation,
  DEFAULT_EXAMPLES_DIR,
  StarterError,
} from "./workspaceStarter.js";
import { initializeWorkspace } from "./workspaceInit.js";

const isRoot = typeof process.getuid === "function" && process.getuid() === 0;

let tmp: string;
let base: string;
let examples: string;
const ORIGINAL_RECENT = process.env.DESIGNER_RECENT_FILE;

/** 試験用のサンプルを 1 つ作る (harmony.json と設計のファイル 1 つ・隠しファイル・下書き) */
async function makeSample(id: string, name: string): Promise<string> {
  const dir = path.join(examples, id);
  await initializeWorkspace(dir, { name });
  await fs.writeFile(path.join(dir, "harmony", "screens", "s1.json"), JSON.stringify({ id: "s1" }), "utf-8");
  await fs.writeFile(path.join(dir, "README.md"), `# ${name}\n`, "utf-8");
  await fs.mkdir(path.join(dir, ".drafts"), { recursive: true });
  await fs.writeFile(path.join(dir, ".drafts", "x.json"), "{}", "utf-8");
  await fs.mkdir(path.join(dir, "generated", "node_modules"), { recursive: true });
  await fs.writeFile(path.join(dir, "generated", "node_modules", "big.js"), "x", "utf-8");
  await fs.writeFile(path.join(dir, "generated", "app.ts"), "export {}\n", "utf-8");
  return dir;
}

async function snapshot(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  async function walk(d: string): Promise<void> {
    for (const e of await fs.readdir(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile()) out[path.relative(dir, p)] = await fs.readFile(p, "utf-8");
      else if (e.isSymbolicLink()) out[path.relative(dir, p)] = `-> ${await fs.readlink(p)}`;
    }
  }
  await walk(dir);
  return out;
}

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "ws-starter-"));
  base = path.join(tmp, "workspaces");
  examples = path.join(tmp, "examples");
  await fs.mkdir(examples, { recursive: true });
  process.env.DESIGNER_RECENT_FILE = path.join(tmp, "state", "recent-workspaces.json");
});

afterEach(async () => {
  if (ORIGINAL_RECENT === undefined) delete process.env.DESIGNER_RECENT_FILE;
  else process.env.DESIGNER_RECENT_FILE = ORIGINAL_RECENT;
  await fs.chmod(tmp, 0o755).catch(() => undefined);
  await fs.rm(tmp, { recursive: true, force: true });
});

describe("名前からフォルダ名を決める", () => {
  it("日本語の名前はそのまま使い、空白の並びは - 1 つにする (NFC にそろえる)", () => {
    expect(workspaceFolderName("  受注 管理　システム ")).toEqual({ ok: true, folder: "受注-管理-システム", displayName: "受注 管理　システム" });
    // 濁点を分けて書いた (NFD) 名前も、NFC にそろう
    const r = workspaceFolderName("カ\u3099ード");
    expect(r.ok && r.folder).toBe("ガード");
  });

  it.each([
    ["", "名前を入れてください"],
    ["   ", "名前を入れてください"],
    ["a/b", "使えません"],
    ["a\\b", "使えません"],
    ["..", "先頭"],
    ["../outside", "使えません"],
    [".hidden", "先頭"],
    ["末尾.", "末尾"],
    ["CON", "予約"],
    ["nul.txt", "予約"],
    ["com1", "予約"],
    ["a:b", "使えません"],
    ["a*b", "使えません"],
    ["改行\nあり", "制御文字"],
    ["タブ\tあり", "制御文字"],
    ["/etc", "使えません"],
    ["C:\\Windows", "使えません"],
  ])("「%s」は断る", (name, why) => {
    const r = workspaceFolderName(name);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain(why);
  });

  it("フォルダ名で 200 バイト (UTF-8) を超える名前を断る", () => {
    expect(workspaceFolderName("あ".repeat(64)).ok).toBe(true); // 192 バイト
    const r = workspaceFolderName("𠮷".repeat(51)); // 51 文字・204 バイト
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("長すぎ");
  });

  it("64 文字までは通り、65 文字は断る", () => {
    expect(workspaceFolderName("a".repeat(64)).ok).toBe(true);
    expect(workspaceFolderName("a".repeat(65)).ok).toBe(false);
  });

  it("文字列でないものは断る", () => {
    expect(workspaceFolderName(undefined).ok).toBe(false);
    expect(workspaceFolderName({ path: "/etc" }).ok).toBe(false);
  });
});

describe("既定のフォルダ", () => {
  it("HARMONY_WORKSPACES_DIR があればそれ、無ければホームの harmony-workspaces", () => {
    expect(resolveWorkspacesBaseDir({ HARMONY_WORKSPACES_DIR: "/data/workspaces" })).toBe(path.resolve("/data/workspaces"));
    expect(resolveWorkspacesBaseDir({})).toBe(path.join(os.homedir(), "harmony-workspaces"));
    // 作る場所だけを分ける設定が先 (サイドカーでは、最初に見せる場所が業務アプリのリポジトリの根のため)
    expect(resolveWorkspacesBaseDir({ HARMONY_WORKSPACES_DIR: "/workspaces/app", HARMONY_NEW_WORKSPACES_DIR: "/home/node/.harmony/workspaces" })).toBe(path.resolve("/home/node/.harmony/workspaces"));
  });

  it("画面に出す場所は、ホームの中を ~ に置き換える", () => {
    expect(displayLocation(path.join(os.homedir(), "harmony-workspaces", "x"))).toBe(`~${path.sep}harmony-workspaces${path.sep}x`);
    expect(displayLocation("/data/workspaces/x")).toBe("/data/workspaces/x");
  });

  it("作る前の確かめ (previewCreate) では、何も作らない", async () => {
    const r = await previewCreate("受注管理", { baseDir: base });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.location).toContain("受注管理");
    await expect(fs.access(base)).rejects.toThrow(); // 既定のフォルダさえ作らない
  });
});

describe("作る場所がワークスペースか git のリポジトリの根なら、作らない", () => {
  it("harmony.json のあるフォルダ (業務アプリと同居する構成の根) には作らず、理由を返す", async () => {
    await initializeWorkspace(base);
    const before = (await fs.readdir(base)).sort();
    expect(await baseDirProblem(base)).toMatch(/それ自体がワークスペース/);
    const p = await previewCreate("x", { baseDir: base });
    expect(p.ok).toBe(false);
    if (!p.ok) expect(p.reason).toMatch(/HARMONY_NEW_WORKSPACES_DIR/);
    await expect(createNamedWorkspace("x", { baseDir: base })).rejects.toThrow(/それ自体がワークスペース/);
    await makeSample("diary", "日記");
    await expect(copySample("diary", { baseDir: base, examplesDir: examples })).rejects.toThrow(/それ自体がワークスペース/);
    expect((await fs.readdir(base)).sort()).toEqual(before);
  });

  it(".git のあるフォルダ (リポジトリの根) には作らない", async () => {
    await fs.mkdir(path.join(base, ".git"), { recursive: true });
    expect(await baseDirProblem(base)).toMatch(/git のリポジトリの根/);
    await expect(createNamedWorkspace("x", { baseDir: base })).rejects.toThrow(/git のリポジトリの根/);
    expect(await fs.readdir(base)).toEqual([".git"]);
  });

  it("ふつうのフォルダ・まだ無いフォルダは作れる", async () => {
    expect(await baseDirProblem(base)).toBeNull();
    await fs.mkdir(base);
    expect(await baseDirProblem(base)).toBeNull();
  });
});

describe("途中の段がすり替わったとき、ほかのフォルダの中身を消さない", () => {
  it("作った直後の確かめが合わないとき、再帰で消さない (空のフォルダだけを消す)", async () => {
    await fs.mkdir(base);
    const outside = path.join(tmp, "outside");
    await fs.mkdir(path.join(outside, "swap"), { recursive: true });
    await fs.writeFile(path.join(outside, "swap", "keep.txt"), "大事");
    const orig = fs.mkdir;
    (fs as unknown as { mkdir: typeof fs.mkdir }).mkdir = (async (...args: Parameters<typeof fs.mkdir>) => {
      const r = await orig(...args);
      if (String(args[0]).endsWith(`${path.sep}swap`) && !args[1]) {
        // 作った直後に、既定のフォルダを、中身のある別のフォルダへのリンクにすり替える
        await fs.rename(base, `${base}-moved`);
        await fs.symlink(outside, base);
      }
      return r;
    }) as typeof fs.mkdir;
    try {
      await expect(createNamedWorkspace("swap", { baseDir: base })).rejects.toThrow(/場所が変わっています[\s\S]*消さずに残しました/);
    } finally {
      (fs as unknown as { mkdir: typeof fs.mkdir }).mkdir = orig;
    }
    expect(await fs.readFile(path.join(outside, "swap", "keep.txt"), "utf-8")).toBe("大事");
  });

  it("複製の途中で失敗して片付けるとき、道が自分の作ったフォルダでなくなっていれば消さない", async () => {
    await makeSample("diary", "日記");
    const orig = fs.copyFile;
    let swapped = false;
    (fs as unknown as { copyFile: typeof fs.copyFile }).copyFile = (async (...args: Parameters<typeof fs.copyFile>) => {
      if (!swapped) {
        swapped = true;
        // 作ったフォルダを退け、同じ道に、中身のある別のフォルダを置いてから失敗する
        const target = path.join(await fs.realpath(base), "diary");
        await fs.rename(target, path.join(tmp, "moved-away"));
        await fs.mkdir(target);
        await fs.writeFile(path.join(target, "keep.txt"), "大事");
        throw Object.assign(new Error("disk"), { code: "ENOSPC" });
      }
      return orig(...args);
    }) as typeof fs.copyFile;
    try {
      await expect(copySample("diary", { baseDir: base, examplesDir: examples })).rejects.toThrow(/空き容量/);
    } finally {
      (fs as unknown as { copyFile: typeof fs.copyFile }).copyFile = orig;
    }
    expect(await fs.readFile(path.join(base, "diary", "keep.txt"), "utf-8")).toBe("大事");
  });
});

describe("名前で新しく作る", () => {
  it("日本語の名前で作れ、表示名は入れたまま、フォルダは既定のフォルダの直下", async () => {
    const r = await createNamedWorkspace("受注 管理", { baseDir: base });
    expect(r.path).toBe(path.join(await fs.realpath(base), "受注-管理"));
    const h = JSON.parse(await fs.readFile(path.join(r.path, "harmony.json"), "utf-8"));
    expect(h.meta.name).toBe("受注 管理");
  });

  it("同じ名前があれば断り、すでにあるフォルダの中身を変えない", async () => {
    await fs.mkdir(path.join(base, "keep"), { recursive: true });
    await fs.writeFile(path.join(base, "keep", "mine.txt"), "大事", "utf-8");
    await expect(createNamedWorkspace("keep", { baseDir: base })).rejects.toThrow(/同じ名前/);
    expect(await snapshot(path.join(base, "keep"))).toEqual({ "mine.txt": "大事" });
    expect((await previewCreate("keep", { baseDir: base })).ok).toBe(false);
  });

  it("大文字と小文字だけが違う名前も、同じ名前とみなす", async () => {
    await createNamedWorkspace("Sales", { baseDir: base });
    await expect(createNamedWorkspace("sales", { baseDir: base })).rejects.toThrow(/同じ名前/);
    await expect(createNamedWorkspace("SALES", { baseDir: base })).rejects.toThrow(/同じ名前/);
    const p = await previewCreate("sALES", { baseDir: base });
    expect(p.ok).toBe(false);
  });

  it("同じ名前の同時の作成は、片方だけが通る", async () => {
    const results = await Promise.allSettled([
      createNamedWorkspace("同時", { baseDir: base }),
      createNamedWorkspace("同時", { baseDir: base }),
      createNamedWorkspace("同時", { baseDir: base }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(2);
    expect(await fs.readdir(base)).toEqual(["同時"]);
  });

  it("同じ名前のシンボリックリンクがあれば断り、リンクの先に書かない", async () => {
    const outside = path.join(tmp, "outside");
    await fs.mkdir(outside, { recursive: true });
    await fs.mkdir(base, { recursive: true });
    await fs.symlink(outside, path.join(base, "link"));
    await expect(createNamedWorkspace("link", { baseDir: base })).rejects.toThrow(/同じ名前/);
    expect(await fs.readdir(outside)).toEqual([]);
  });

  it("壊れたシンボリックリンクの名前でも断る (リンクの先を作らない)", async () => {
    await fs.mkdir(base, { recursive: true });
    const ghost = path.join(tmp, "ghost");
    await fs.symlink(ghost, path.join(base, "dangling"));
    await expect(createNamedWorkspace("dangling", { baseDir: base })).rejects.toThrow(/同じ名前/);
    await expect(fs.access(ghost)).rejects.toThrow();
  });

  it("使えない名前は、何も作らずに断る (.. で外へ出ない)", async () => {
    for (const n of ["../escape", "..", "a/b", "/abs"]) {
      await expect(createNamedWorkspace(n, { baseDir: base })).rejects.toBeInstanceOf(StarterError);
    }
    await expect(fs.access(base)).rejects.toThrow();
    await expect(fs.access(path.join(tmp, "escape"))).rejects.toThrow();
  });

  it.skipIf(isRoot)("書けないフォルダでは、理由をつけて断り、何も残さない", async () => {
    await fs.mkdir(base, { recursive: true });
    await fs.chmod(base, 0o555);
    try {
      await expect(createNamedWorkspace("x", { baseDir: base })).rejects.toThrow(/作れませんでした: 書き込む権限がありません/);
      expect(await fs.readdir(base)).toEqual([]);
    } finally {
      await fs.chmod(base, 0o755);
    }
  });

  it.skipIf(isRoot)("既定のフォルダを作れないときも、途中まで作った段を残さない", async () => {
    const ro = path.join(tmp, "ro");
    await fs.mkdir(ro);
    await fs.chmod(ro, 0o555);
    try {
      await expect(createNamedWorkspace("x", { baseDir: path.join(ro, "a", "b") })).rejects.toThrow(/作れませんでした/);
      expect(await fs.readdir(ro)).toEqual([]);
    } finally {
      await fs.chmod(ro, 0o755);
    }
  });

  it("既定のフォルダが無ければ押したときに作り、初期化に失敗したら、作ったものをすべて片付ける", async () => {
    const deep = path.join(tmp, "new-a", "new-b");
    const create = createNamedWorkspace;
    const orig = fs.writeFile;
    let failed = false;
    (fs as unknown as { writeFile: typeof fs.writeFile }).writeFile = (async (...args: Parameters<typeof fs.writeFile>) => {
      if (String(args[0]).endsWith("harmony.json") && !failed) { failed = true; throw Object.assign(new Error("disk"), { code: "ENOSPC" }); }
      return orig(...args);
    }) as typeof fs.writeFile;
    try {
      await expect(create("片付け", { baseDir: deep })).rejects.toThrow(/空き容量/);
    } finally {
      (fs as unknown as { writeFile: typeof fs.writeFile }).writeFile = orig;
    }
    await expect(fs.access(path.join(tmp, "new-a"))).rejects.toThrow();
  });

  it("初期化に失敗しても、前からあった既定のフォルダとほかのフォルダは消さない", async () => {
    await fs.mkdir(path.join(base, "other"), { recursive: true });
    const orig = fs.writeFile;
    (fs as unknown as { writeFile: typeof fs.writeFile }).writeFile = (async (...args: Parameters<typeof fs.writeFile>) => {
      if (String(args[0]).endsWith("harmony.json")) throw Object.assign(new Error("disk"), { code: "ENOSPC" });
      return orig(...args);
    }) as typeof fs.writeFile;
    try {
      await expect(createNamedWorkspace("失敗", { baseDir: base })).rejects.toThrow();
    } finally {
      (fs as unknown as { writeFile: typeof fs.writeFile }).writeFile = orig;
    }
    expect(await fs.readdir(base)).toEqual(["other"]);
  });
});

describe("同梱のサンプルを複製する", () => {
  it("一覧には harmony.json のあるフォルダだけが載り、retail が先頭 (勧める)", async () => {
    await makeSample("diary", "日記");
    await makeSample("retail", "リテール");
    await fs.mkdir(path.join(examples, "not-a-workspace"));
    await fs.writeFile(path.join(examples, "PATTERNS.md"), "x");
    const list = await listSamples(examples);
    expect(list.map((s) => s.id)).toEqual(["retail", "diary"]);
    expect(list[0].recommended).toBe(true);
  });

  it("シンボリックリンクのサンプルは一覧に載せず、名前を指定しても複製しない", async () => {
    const real = await makeSample("diary", "日記");
    await fs.symlink(real, path.join(examples, "linked"));
    expect((await listSamples(examples)).map((s) => s.id)).toEqual(["diary"]);
    await expect(copySample("linked", { baseDir: base, examplesDir: examples })).rejects.toThrow(/ありません/);
  });

  it("一覧に無い名前・道は断る (.. や絶対パスを道に使わない)", async () => {
    await makeSample("diary", "日記");
    for (const id of ["../diary", "/etc", "diary/../diary", "DIARY", ""]) {
      await expect(copySample(id, { baseDir: base, examplesDir: examples })).rejects.toThrow(/ありません/);
    }
    await expect(fs.access(base)).rejects.toThrow();
  });

  it("複製は原本を変えず、隠しファイル・node_modules・サンプルの中のシンボリックリンクを写さない", async () => {
    const src = await makeSample("diary", "日記");
    const secret = path.join(tmp, "secret.txt");
    await fs.writeFile(secret, "秘密");
    await fs.symlink(secret, path.join(src, "harmony", "leak.txt"));
    const before = await snapshot(src);
    const r = await copySample("diary", { baseDir: base, examplesDir: examples });
    expect(await snapshot(src)).toEqual(before);
    const copied = await snapshot(r.path);
    expect(Object.keys(copied).sort()).toEqual(["README.md", "generated/app.ts", "harmony.json", "harmony/screens/s1.json"].map((p) => p.split("/").join(path.sep)).sort());
    expect(r.name).toBe("日記");
  });

  it("押すたびに別の複製を作る (diary, diary-2 …)。大文字だけが違うフォルダも避ける", async () => {
    await makeSample("diary", "日記");
    await fs.mkdir(path.join(base, "Diary"), { recursive: true });
    const a = await copySample("diary", { baseDir: base, examplesDir: examples });
    const b = await copySample("diary", { baseDir: base, examplesDir: examples });
    expect(path.basename(a.path)).toBe("diary-2");
    expect(path.basename(b.path)).toBe("diary-3");
  });

  it("同時に複製しても、別々のフォルダになる", async () => {
    await makeSample("diary", "日記");
    const rs = await Promise.all([1, 2, 3].map(() => copySample("diary", { baseDir: base, examplesDir: examples })));
    expect(new Set(rs.map((r) => r.path)).size).toBe(3);
  });

  it("前に作った複製を覚え、いちばん新しく開けるものを返す (中身は変えない)", async () => {
    await makeSample("diary", "日記");
    expect(await findPreviousCopy("diary")).toBeNull();
    await copySample("diary", { baseDir: base, examplesDir: examples });
    await new Promise((r) => setTimeout(r, 5));
    const second = await copySample("diary", { baseDir: base, examplesDir: examples });
    await fs.writeFile(path.join(second.path, "harmony", "screens", "mine.json"), "{}");
    const before = await snapshot(second.path);
    const prev = await findPreviousCopy("diary");
    expect(prev?.path).toBe(second.path);
    expect(await snapshot(second.path)).toEqual(before);
    // 消された複製は返さない
    await fs.rm(second.path, { recursive: true });
    expect((await findPreviousCopy("diary"))?.folder).toBe("diary");
  });

  it("サンプルが 1 つも無ければ、理由をつけて断る", async () => {
    await expect(copySample("retail", { baseDir: base, examplesDir: path.join(tmp, "none") })).rejects.toThrow(/同梱のサンプル/);
  });

  it("複製の途中で失敗したら、作りかけのフォルダを残さない", async () => {
    await makeSample("diary", "日記");
    const orig = fs.copyFile;
    let n = 0;
    (fs as unknown as { copyFile: typeof fs.copyFile }).copyFile = (async (...args: Parameters<typeof fs.copyFile>) => {
      if (++n === 2) throw Object.assign(new Error("disk"), { code: "ENOSPC" });
      return orig(...args);
    }) as typeof fs.copyFile;
    try {
      await expect(copySample("diary", { baseDir: base, examplesDir: examples })).rejects.toThrow(/空き容量/);
    } finally {
      (fs as unknown as { copyFile: typeof fs.copyFile }).copyFile = orig;
    }
    await expect(fs.access(base)).rejects.toThrow(); // 自分が作った既定のフォルダまで片付ける
  });

  it("リポジトリの examples/ の同梱のサンプルが一覧に出る (開発の起動・配布の image は同じ道)", async () => {
    const list = await listSamples(DEFAULT_EXAMPLES_DIR);
    expect(list.map((s) => s.id)).toContain("retail");
    expect(list[0].id).toBe("retail");
  });
});

describe("配布の image (Dockerfile) にサンプルが入る", () => {
  it("examples/ を同梱し、既定のフォルダは /data/workspaces (volume) で、サンプルの中身は .dockerignore で除かれない", async () => {
    const root = path.resolve(import.meta.dirname, "../..");
    const text = await fs.readFile(path.join(root, "Dockerfile"), "utf-8");
    const ignoreText = await fs.readFile(path.join(root, ".dockerignore"), "utf-8");
    // @ts-expect-error -- 型の無い .mjs
    const { parseDockerfile, isIgnored } = await import("../../scripts/verify/dockerfile-check.mjs");
    const ins = parseDockerfile(text) as Array<{ op: string; args: string }>;
    const runtimeFrom = ins.map((x, i) => ({ ...x, i })).filter((x) => x.op === "FROM").pop()!.i;
    const runtime = ins.slice(runtimeFrom + 1);
    expect(runtime.some((x) => x.op === "COPY" && /^examples\s+\.\/examples$/.test(x.args))).toBe(true);
    expect(runtime.some((x) => x.op === "ENV" && x.args === "HARMONY_WORKSPACES_DIR=/data/workspaces")).toBe(true);
    expect(runtime.some((x) => x.op === "VOLUME" && x.args.includes("/data/workspaces"))).toBe(true);
    // backend は /app/backend/dist から 2 つ上の examples/ を読む (= /app/examples)
    expect(path.relative(path.resolve(import.meta.dirname, ".."), DEFAULT_EXAMPLES_DIR)).toBe(path.join("..", "examples"));
    for (const rel of ["examples/retail/harmony.json", "examples/retail/harmony/screens", "examples/PATTERNS.md", "examples/diary/harmony.json"]) {
      expect(isIgnored(rel, ignoreText), rel).toBe(false);
    }
    for (const rel of ["examples/retail/.drafts/x.json", "examples/retail/generated/nextjs/node_modules/a.js", "examples/retail/generated/thymeleaf/target/x.jar"]) {
      expect(isIgnored(rel, ignoreText), rel).toBe(true);
    }
  });
});
