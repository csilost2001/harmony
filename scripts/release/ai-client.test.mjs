/**
 * release:ai-client の止まる所の試験 (Release を作らずに止まること)。
 * 単価の日が古い・作業の変更が残っている・main でない・同じ版がもうある。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { changelogSection, checkGit, checkPriceDates, checkVersionFree, ReleaseStop } from "./ai-client.mjs";

/** 命令ごとの答えを決めた偽の exec。流れた命令を残す */
function fakeExec(answers) {
  const calls = [];
  const exec = (cmd, args, opts = {}) => {
    const key = `${cmd} ${args.join(" ")}`;
    calls.push(key);
    const hit = Object.entries(answers).find(([k]) => key.startsWith(k));
    const a = hit ? hit[1] : { status: 0, stdout: "" };
    if ((a.status ?? 0) !== 0 && !opts.allowFail) throw new ReleaseStop(`${key} failed`);
    return { status: a.status ?? 0, stdout: a.stdout ?? "", out: a.out ?? a.stdout ?? "" };
  };
  return { exec, calls };
}

test("main で変更が無く、origin/main と同じなら通る", () => {
  const { exec } = fakeExec({ "git rev-parse --abbrev-ref": { stdout: "main" }, "git status": { stdout: "" }, "git rev-parse HEAD": { stdout: "abc123" }, "git rev-parse origin/main": { stdout: "abc123" } });
  assert.deepEqual(checkGit({ exec }), { branch: "main", commit: "abc123" });
});

test("origin/main と違う (push していない) と止まる", () => {
  const { exec } = fakeExec({ "git rev-parse --abbrev-ref": { stdout: "main" }, "git status": { stdout: "" }, "git rev-parse HEAD": { stdout: "abc123" }, "git rev-parse origin/main": { stdout: "def456" } });
  assert.throws(() => checkGit({ exec }), (e) => e instanceof ReleaseStop && /origin\/main/.test(e.message));
});

test("作業の変更が残っていると止まる", () => {
  const { exec } = fakeExec({ "git rev-parse --abbrev-ref": { stdout: "main" }, "git status": { stdout: " M packages/ai-client/src/client.ts" } });
  assert.throws(() => checkGit({ exec }), (e) => e instanceof ReleaseStop && /作業の変更/.test(e.message));
});

test("main でないと止まる (--allow-branch なら通る)", () => {
  const { exec } = fakeExec({ "git rev-parse --abbrev-ref": { stdout: "feat/x" }, "git status": { stdout: "" } });
  assert.throws(() => checkGit({ exec }), (e) => e instanceof ReleaseStop && /main で流して/.test(e.message));
  assert.equal(checkGit({ exec, allowBranch: true }).branch, "feat/x");
});

test("同じ版の Release がもうあると止まる", () => {
  const { exec } = fakeExec({ "gh release view": { status: 0, stdout: '{"tagName":"ai-client-v0.1.0"}' } });
  assert.throws(() => checkVersionFree({ exec, tag: "ai-client-v0.1.0" }), (e) => e instanceof ReleaseStop && /もうあります/.test(e.message));
});

test("同じ tag がもうあると止まる (Release が無くても)", () => {
  const { exec } = fakeExec({ "gh release view": { status: 1, out: "release not found" }, "git ls-remote": { stdout: "deadbeef\trefs/tags/ai-client-v0.1.0" } });
  assert.throws(() => checkVersionFree({ exec, tag: "ai-client-v0.1.0" }), (e) => e instanceof ReleaseStop && /tag/.test(e.message));
});

test("gh で確かめられない (未ログインなど) と止まる", () => {
  const { exec } = fakeExec({ "gh release view": { status: 4, out: "To get started with GitHub CLI, please run:  gh auth login" } });
  assert.throws(() => checkVersionFree({ exec, tag: "ai-client-v0.1.0" }), (e) => e instanceof ReleaseStop && /確かめられません/.test(e.message));
});

test("まだ無い版なら通る", () => {
  const { exec } = fakeExec({ "gh release view": { status: 1, out: "release not found" }, "git ls-remote": { stdout: "" } });
  assert.doesNotThrow(() => checkVersionFree({ exec, tag: "ai-client-v0.1.0" }));
});

const prices = `checkedOn: "2027-01-03",\n checkedOn: "2027-01-03",\n`;
test("単価の日が 30 日以内なら通り、古いと止まる", () => {
  assert.deepEqual(checkPriceDates(prices, new Date("2027-02-02T00:00:00Z")), ["2027-01-03", "2027-01-03"]);
  assert.throws(() => checkPriceDates(prices, new Date("2027-02-03T00:00:01Z")), (e) => e instanceof ReleaseStop && /30 日より古い/.test(e.message));
  assert.throws(() => checkPriceDates("no dates", new Date()), ReleaseStop);
  assert.throws(() => checkPriceDates('checkedOn: "2027-99-99"', new Date("2027-01-03T00:00:00Z")), ReleaseStop);
});

test("いまの src/prices.ts の日が読める", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("../../packages/ai-client/src/prices.ts", import.meta.url), "utf8");
  assert.ok(checkPriceDates(src, new Date("2027-01-03T00:00:00Z")).length >= 3);
});

test("CHANGELOG の版の節を取り出す", () => {
  const md = "# x\n\n## 0.2.0 (2027-02-01)\n\n- b\n\n**使う側で直すこと:** 無し\n\n## 0.1.0 (2027-01-03)\n\n- a\n";
  assert.match(changelogSection(md, "0.2.0"), /使う側で直すこと/);
  assert.equal(changelogSection(md, "0.1.0"), "- a");
  assert.equal(changelogSection(md, "0.3.0"), null);
});
