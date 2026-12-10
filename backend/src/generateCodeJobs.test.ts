/**
 * generate-code のジョブの土台と手順書の検査 (#1645)。
 * 見本の鍵 (JobLock) と呼び出し元の文脈は、生成物がそのまま写すコードなので、読み込んで動かす。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const SKILL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../ai-skills/generate-code");
const GOLDEN = path.join(SKILL, "golden-examples/retail-runtime-nestjs/src");
// 型検査の範囲 (rootDir) の外なので、道は組み立てて渡す
const load = async <T>(rel: string) => (await import(/* @vite-ignore */ pathToFileURL(path.join(GOLDEN, rel)).href)) as T;
const read = (rel: string) => fs.readFileSync(path.join(SKILL, rel), "utf8");

interface Lock {
  run<T>(keys: string[], task: () => Promise<T>): Promise<T>;
}

describe("見本の JobLock", () => {
  it("同じ処理フローの鍵は順に待ち、違う鍵は並んで動く。失敗しても次が動く", async () => {
    const { JobLock } = await load<{ JobLock: new () => Lock }>("jobs/job-lock.ts");
    const lock = new JobLock();
    const log: string[] = [];
    let release!: () => void;
    const first = lock.run(["flow:reconcile"], () => new Promise<void>((_, reject) => { log.push("interval"); release = () => reject(new Error("down")); }));
    const second = lock.run(["flow:reconcile"], async () => { log.push("startup"); });
    await lock.run(["flow:other"], async () => { log.push("other"); });
    expect(log).toEqual(["interval", "other"]);
    release();
    await expect(first).rejects.toThrow("down");
    await second;
    expect(log).toEqual(["interval", "other", "startup"]);
  });
});

describe("見本の呼び出し元の文脈", () => {
  it("ジョブは system:<名前>・役も権限も無し", async () => {
    const { systemContext, claimValue } = await load<{ systemContext(n: string): unknown; claimValue(c: unknown, n: string): unknown }>("common/caller-context.ts");
    const ctx = systemContext("Reconcile");
    expect(ctx).toEqual({ kind: "system", sub: "system:Reconcile", role: null, scopes: [], via: null, claims: {} });
    expect(claimValue(ctx, "constructor")).toBeNull();
  });
});

describe("手順書と雛形", () => {
  const job = read("templates/backend/typescript-nestjs/JOB.md");

  it("JOB.md に、重なりの単位・呼ぶ文脈・複数台の節があり、雛形は JobLock を通して呼ぶ", () => {
    for (const heading of ["## 重なりの単位", "## 処理フローを呼ぶ文脈", "## 複数台で動かすとき"]) expect(job).toContain(heading);
    expect(job).toContain("this.lock.run({{NAME}}_LOCK, () => this.{{flow}}.execute())");
    expect(job).toContain("this.lock.run({{NAME}}_LOCK.fallback,");
    // 流れの受け手も、鍵を通さずに呼ばない
    expect(job).not.toMatch(/=> this\.\{\{(eventFlow|flow)\}\}\.execute\(this\.payload\(e\)\),\n/);
    expect(read("templates/backend/typescript-nestjs/SERVICE.md")).toContain("systemContext(");
  });

  it("見本のジョブは JobLock を通して呼び、Module に 1 つ登録する", () => {
    const nightly = fs.readFileSync(path.join(GOLDEN, "jobs/dashboard-kpi-nightly.job.ts"), "utf8");
    expect(nightly).toContain("this.lock.run(DASHBOARD_KPI_NIGHTLY_LOCK,");
    expect(fs.readFileSync(path.join(GOLDEN, "jobs/jobs.module.ts"), "utf8")).toContain("providers: [JobLock, ");
  });
});
