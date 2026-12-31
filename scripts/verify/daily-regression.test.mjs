// scripts/verify/daily-regression.mjs の試験 (#1850)。本物の回帰は流さず、流す部分を差し替えて確かめる。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decideRun, exitCodeOf, parseDailyArgs, readLatest, runDaily, runWithTimeout, summarizePlaywright, writeResult } from "./daily-regression.mjs";

const A = "a".repeat(40), B = "b".repeat(40);
const report = {
  stats: { expected: 3, flaky: 1, unexpected: 1, skipped: 2 },
  suites: [{ title: "foo.spec.ts", file: "e2e/foo.spec.ts", specs: [
    { title: "通る", file: "e2e/foo.spec.ts", line: 3, tests: [{ status: "expected", results: [{ status: "passed" }] }] },
    { title: "落ちる", file: "e2e/foo.spec.ts", line: 9, tests: [{ status: "unexpected", results: [{ status: "failed" }] }] },
  ], suites: [] }],
};

function fakeDeps({ main = A, head = A, latest = null, gate = { exitCode: 0, timedOut: false }, rep = report } = {}) {
  const calls = { kill: 0, gate: 0, written: [], git: [] };
  let t = 0;
  return {
    calls,
    deps: {
      git: (args) => { calls.git.push(args.join(" ")); if (args[0] === "rev-parse") return args[1] === "HEAD" ? head : main; return ""; },
      now: () => new Date(Date.UTC(2026, 11, 31, 3, 0, t++)),
      killPorts: async () => { calls.kill++; },
      runGate: async (ms) => { calls.gate++; calls.timeoutMs = ms; return gate; },
      readReport: () => rep,
      readLatest: () => latest,
      writeResult: (r) => { calls.written.push(r); return "/x/latest.json"; },
      removeReport: () => {},
    },
  };
}
const opt = (extra = {}) => ({ ...parseDailyArgs(["--no-fetch"]), ...extra });

test("main が前回から変わっていなければ、流さずに「変わっていない」と残す", async () => {
  const { deps, calls } = fakeDeps({ latest: { lastRunCommit: A } });
  const { result } = await runDaily(opt(), deps);
  assert.equal(result.status, "skipped-unchanged");
  assert.equal(result.ran, false);
  assert.equal(calls.gate, 0);
  assert.equal(calls.kill, 0);
  assert.equal(result.lastRunCommit, A);
  assert.match(result.message, /変わっていないので、流しませんでした/);
  assert.equal(exitCodeOf(result.status), 0);
});

test("main が変わっていれば流し、前後で口を止め、通った数・落ちた試験の名前・commit を残す", async () => {
  const { deps, calls } = fakeDeps({ latest: { lastRunCommit: B }, gate: { exitCode: 1, timedOut: false } });
  const { result } = await runDaily(opt(), deps);
  assert.equal(calls.gate, 1);
  assert.equal(calls.kill, 2);
  assert.equal(calls.timeoutMs, 60 * 60_000);
  assert.equal(result.status, "failed");
  assert.equal(result.commit, A);
  assert.equal(result.lastRunCommit, A);
  assert.equal(result.passed, 4);
  assert.equal(result.failed, 1);
  assert.deepEqual(result.failedTests, ["e2e/foo.spec.ts:9 落ちる"]);
  assert.equal(result.timedOut, false);
  assert.ok(result.ranAt && result.finishedAt);
  assert.equal(exitCodeOf(result.status), 1);
});

test("--force なら、変わっていなくても流す。通れば passed", async () => {
  const ok = { stats: { expected: 5, unexpected: 0, skipped: 0, flaky: 0 }, suites: [] };
  const { deps, calls } = fakeDeps({ latest: { lastRunCommit: A }, rep: ok });
  const { result } = await runDaily(opt({ force: true }), deps);
  assert.equal(calls.gate, 1);
  assert.equal(result.status, "passed");
  assert.equal(exitCodeOf(result.status), 0);
});

test("打ち切ったら timed-out と残し、口は止める", async () => {
  const { deps, calls } = fakeDeps({ gate: { exitCode: null, timedOut: true } });
  const { result } = await runDaily(opt({ timeoutMin: 1 }), deps);
  assert.equal(result.status, "timed-out");
  assert.equal(result.timedOut, true);
  assert.equal(calls.kill, 2);
  assert.equal(calls.timeoutMs, 60_000);
  assert.match(result.message, /打ち切りました/);
});

test("HEAD が main と違えば流さない。--ff は作業ツリーがきれいなときだけ進める", async () => {
  const r1 = fakeDeps({ head: B });
  assert.equal((await runDaily(opt(), r1.deps)).result.status, "skipped-head-mismatch");
  assert.equal(r1.calls.gate, 0);
  const r2 = fakeDeps({ head: B });
  r2.deps.git = (args) => { r2.calls.git.push(args.join(" ")); if (args[0] === "rev-parse") return args[1] === "HEAD" ? (r2.calls.git.some((g) => g.startsWith("merge")) ? A : B) : A; return ""; };
  assert.equal((await runDaily(opt({ ff: true }), r2.deps)).result.status, "failed");
  assert.ok(r2.calls.git.some((g) => g.startsWith("merge --ff-only")));
});

test("decideRun: 前回が無ければ流す", () => {
  assert.deepEqual(decideRun({ mainCommit: A, head: A, lastRunCommit: null, force: false }), { run: true });
});

test("runWithTimeout は上限を越えた子を止め、timedOut を返す", async () => {
  const r = await runWithTimeout(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { timeoutMs: 200 });
  assert.equal(r.timedOut, true);
  const ok = await runWithTimeout(process.execPath, ["-e", "process.exit(3)"], { timeoutMs: 10_000 });
  assert.deepEqual(ok, { exitCode: 3, timedOut: false });
});

test("結果は latest.json (最新の 1 か所) と日時つきの履歴に書き、読み戻せる", () => {
  const dir = mkdtempSync(join(tmpdir(), "daily-reg-"));
  try {
    const where = writeResult(dir, { ranAt: "2026-12-31T03:00:00.000Z", status: "passed", lastRunCommit: A });
    assert.equal(where, join(dir, "latest.json"));
    assert.equal(JSON.parse(readFileSync(where, "utf8")).status, "passed");
    assert.ok(readdirSync(dir).includes("2026-12-31T03-00-00-000Z.json"));
    assert.equal(readLatest(dir).lastRunCommit, A);
    assert.equal(readLatest(join(dir, "none")), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("summarizePlaywright と選択の読み取り", () => {
  assert.deepEqual(summarizePlaywright(null), { passed: 0, failed: 0, skipped: 0, failedTests: [] });
  assert.throws(() => parseDailyArgs(["--timeout-min", "0"]));
  assert.throws(() => parseDailyArgs(["--bogus"]));
  assert.equal(parseDailyArgs([]).timeoutMin, 60);
});

test("落ちた回のあとに main が変わらなければ流さないが、前回の結果を引き継ぎ、終了コードは 1", async () => {
  const first = fakeDeps({ latest: null, gate: { exitCode: 1, timedOut: false } });
  const r1 = (await runDaily(opt(), first.deps)).result;
  assert.equal(r1.status, "failed");
  assert.equal(r1.lastRunCommit, A);
  const second = fakeDeps({ latest: r1 });
  const r2 = (await runDaily(opt(), second.deps)).result;
  assert.equal(r2.status, "skipped-unchanged");
  assert.equal(second.calls.gate, 0);
  assert.equal(r2.lastRun.status, "failed");
  assert.deepEqual(r2.lastRun.failedTests, ["e2e/foo.spec.ts:9 落ちる"]);
  assert.match(r2.message, /failed のままです/);
  assert.equal(exitCodeOf(r2.status, r2.lastRun), 1);
  // 通った回のあとなら 0
  const ok = { stats: { expected: 2, unexpected: 0, skipped: 0, flaky: 0 }, suites: [] };
  const passed = (await runDaily(opt(), fakeDeps({ rep: ok }).deps)).result;
  const after = (await runDaily(opt(), fakeDeps({ latest: passed }).deps)).result;
  assert.equal(exitCodeOf(after.status, after.lastRun), 0);
});

test("打ち切った回・結果を読めなかった回は lastRunCommit を進めず、同じ commit でも次の日に流し直す", async () => {
  for (const [gate, rep] of [[{ exitCode: null, timedOut: true }, report], [{ exitCode: 2, timedOut: false }, null]]) {
    const r1 = (await runDaily(opt(), fakeDeps({ latest: { lastRunCommit: B }, gate, rep }).deps)).result;
    assert.ok(r1.status === "timed-out" || r1.status === "error", r1.status);
    assert.equal(r1.lastRunCommit, B);
    assert.equal(r1.lastRun.status, r1.status);
    const next = fakeDeps({ latest: r1 });
    await runDaily(opt(), next.deps);
    assert.equal(next.calls.gate, 1);
  }
});
