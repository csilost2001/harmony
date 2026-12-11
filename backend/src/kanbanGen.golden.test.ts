/**
 * カンバンの生成 (#1636) を、ai-skills/generate-code/golden-examples/kanban-react の見本と照合する。
 * - 設定 (board-kanban.kanban.ts) は generateKanbanConfig の出力と同じ
 * - 部品 (Kanban.tsx・kanban-model.ts) は雛形 (templates/frontend/react-tailwind-next/kanban/) の写しと同じ
 * - 書き出しの道具 (scripts/export-kanban.mjs) は、同じ 3 つのファイルを書く
 * 道具を意図して変えたあとは `UPDATE_GOLDEN=1 npm --prefix backend test -- kanbanGen` で書き直す。
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildKanbanPlans, checkKanbans, generateKanbanConfig, type DesignDocInput } from "@harmony/shared";
import { loadDesignInputFromRoot } from "./designInput.js";
import { afterAll, describe, expect, it } from "vitest";

const repo = join(dirname(fileURLToPath(import.meta.url)), "../..");
const golden = join(repo, "ai-skills/generate-code/golden-examples/kanban-react");
const templates = join(repo, "ai-skills/generate-code/templates/frontend/react-tailwind-next/kanban");
const design = (): DesignDocInput => JSON.parse(readFileSync(join(golden, "design.json"), "utf8")) as DesignDocInput;
const work = mkdtempSync(join(tmpdir(), "kanban-gen-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe("カンバンの生成の見本", () => {
  it("設定は generateKanbanConfig の出力と同じ (UPDATE_GOLDEN=1 で書き直す)", () => {
    const [plan] = buildKanbanPlans(design());
    const text = generateKanbanConfig(plan);
    const file = join(golden, "generated/board-kanban.kanban.ts");
    if (process.env.UPDATE_GOLDEN) writeFileSync(file, text);
    expect(text).toBe(readFileSync(file, "utf8"));
  });

  it("部品は雛形の写しと同じ", () => {
    for (const f of readdirSync(templates)) expect(readFileSync(join(golden, "generated", f), "utf8"), f).toBe(readFileSync(join(templates, f), "utf8"));
    expect(readdirSync(join(golden, "generated")).sort()).toEqual(["Kanban.tsx", "board-kanban.kanban.ts", "kanban-model.ts"]);
  });

  /** 見本の設計を、ワークスペースのファイルに広げる */
  const writeWorkspace = (ws: string): void => {
    const data = join(ws, "harmony");
    const d = design();
    const w = (p: string, v: unknown) => { mkdirSync(dirname(join(data, p)), { recursive: true }); writeFileSync(join(data, p), JSON.stringify(v)); };
    mkdirSync(data, { recursive: true });
    const screens = (d.screens ?? []) as Array<{ id: string; name?: string; kind?: string; path?: string }>;
    writeFileSync(join(ws, "harmony.json"), JSON.stringify({ meta: { name: "見本" }, dataDir: "harmony", entities: { screens: screens.map((s) => ({ id: s.id, name: s.name, kind: s.kind, path: s.path })) } }));
    for (const sc of screens) w(`screens/${sc.id}.json`, sc);
    for (const t of d.tables) w(`tables/${t.id}.json`, t);
    for (const f of d.flows) w(`process-flows/${f.meta.id}.json`, f);
    for (const g of d.genericDefinitions ?? []) w(`generic-definitions/${g.kind}/${g.name}.json`, g);
    for (const v of d.viewDefinitions ?? []) w(`view-definitions/${String((v as { id: string }).id)}.json`, v);
  };

  it("書き出しの道具 (export-kanban) は、同じ 3 つのファイルを書き、見本の設計では error が無い", () => {
    const ws = join(work, "ws");
    writeWorkspace(ws);
    const out = join(work, "out");
    execFileSync(process.execPath, [join(repo, "scripts/export-kanban.mjs"), ws, "--out", out], { encoding: "utf8" });
    for (const f of ["Kanban.tsx", "kanban-model.ts", "board-kanban.kanban.ts"]) expect(readFileSync(join(out, f), "utf8"), f).toBe(readFileSync(join(golden, "generated", f), "utf8"));
  });

  it("backend の設計の入力 (check_design・設計書) にビュー定義が入り、カンバンの点検が効く", async () => {
    const ws = join(work, "ws-backend");
    writeWorkspace(ws);
    const { input } = await loadDesignInputFromRoot(ws);
    expect((input.viewDefinitions ?? []).map((v) => v.id)).toEqual(["board-kanban"]);
    expect(checkKanbans(input).filter((i) => i.severity !== "info")).toEqual([]);
    const f = join(ws, "harmony/view-definitions/board-kanban.json");
    const v = JSON.parse(readFileSync(f, "utf8")) as { kanban: Record<string, unknown> };
    delete v.kanban.moveAction;
    writeFileSync(f, JSON.stringify(v));
    const again = await loadDesignInputFromRoot(ws);
    expect(checkKanbans(again.input).some((i) => i.severity === "error" && i.section === "ビュー定義 board-kanban")).toBe(true);
  });

  it("カードのリンク先の画面 (#1684) が設計の入力に入り、画面が無くなれば点検の error になる", async () => {
    const ws = join(work, "ws-link");
    writeWorkspace(ws);
    const { input } = await loadDesignInputFromRoot(ws);
    expect(input.screens.map((s) => s.id)).toEqual(["card-detail"]);
    expect(buildKanbanPlans(input)[0].cardLink).toEqual({ screenId: "card-detail", path: "/cards/:cardId", args: [{ name: "cardId", column: "id" }] });
    const f = join(ws, "harmony/view-definitions/board-kanban.json");
    const v = JSON.parse(readFileSync(f, "utf8")) as { kanban: { cardLink: { screenId: string } } };
    v.kanban.cardLink.screenId = "gone";
    writeFileSync(f, JSON.stringify(v));
    const again = await loadDesignInputFromRoot(ws);
    expect(checkKanbans(again.input).some((i) => i.severity === "error" && i.message.includes("「gone」"))).toBe(true);
  });

  it("部品と設定は、生成先の厳しい型検査 (strict + exactOptionalPropertyTypes + noUncheckedIndexedAccess) を通る。描く関数・印・tabs・カードごとの操作を使う画面も通る (#1691・#1696)", () => {
    const dir = join(work, "tsc");
    mkdirSync(dir, { recursive: true });
    const gen = join(golden, "generated");
    // 生成先の画面の例: 描く関数 (renderCard・renderColumnHeader)・印 (badges)・携帯の幅のタブ・カードごとの操作 (renderCardActions)
    writeFileSync(join(dir, "page.tsx"), [
      "import { Kanban, type KanbanBadge } from " + JSON.stringify(join(gen, "Kanban")) + ";",
      "import { boardKanbanConfig } from " + JSON.stringify(join(gen, "board-kanban.kanban")) + ";",
      "const badges = (row: Record<string, unknown>): KanbanBadge[] => (row.priority === 1 ? [{ label: '急ぎ', tone: 'danger' }, { label: 'P1' }] : []);",
      "export function Board({ rows }: { rows: Array<Record<string, unknown>> }) {",
      "  return <Kanban config={{ ...boardKanbanConfig, narrowLayout: 'tabs' }} rows={rows} reload={() => undefined} badges={badges}",
      "    renderCard={(row, ctx) => <span>{String(row.title)}{ctx.stateLabel}{ctx.readOnly ? '!' : ''}{ctx.href ?? ''}{ctx.targets.length}</span>}",
      "    renderColumnHeader={(lane, ctx) => <>{lane.label}{ctx.count}</>}",
      "    renderCardActions={(row, ctx) => (ctx.readOnly ? null : <button type='button' disabled={ctx.moving} aria-label={`そのほか ${String(row.id)}`}>…</button>)} />;",
      "}",
      "",
    ].join("\n"));
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
      compilerOptions: {
        target: "es2022", lib: ["ES2022", "DOM", "DOM.Iterable"], module: "esnext", moduleResolution: "bundler", jsx: "react-jsx",
        strict: true, exactOptionalPropertyTypes: true, noUncheckedIndexedAccess: true, noUnusedLocals: true, noUnusedParameters: true, noImplicitReturns: true,
        noEmit: true, skipLibCheck: true, types: [], typeRoots: [join(repo, "node_modules/@types")],
        paths: { "next/link": [join(repo, "frontend/src/test/stubs/next-link.tsx")] },
      },
      files: [join(dir, "page.tsx"), join(gen, "Kanban.tsx"), join(gen, "kanban-model.ts"), join(gen, "board-kanban.kanban.ts")],
    }));
    const tsc = join(repo, "node_modules/typescript/bin/tsc");
    let out = "";
    try {
      execFileSync(process.execPath, [tsc, "-p", join(dir, "tsconfig.json")], { encoding: "utf8", stdio: "pipe" });
    } catch (e) {
      const x = e as { stdout?: string; stderr?: string };
      out = `${x.stdout ?? ""}${x.stderr ?? ""}`;
    }
    expect(out).toBe("");
  }, 60_000);
});
