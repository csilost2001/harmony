import { describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { HeavyReadBusyError, heavyReadStats, heavyReadWaitMs, maxHeavyReads, runHeavyRead } from "./heavyReads.js";
import { classifyError } from "../mcpGuard.js";

const gate = () => { let open!: () => void; const p = new Promise<void>((r) => { open = r; }); return { p, open }; };
const tick = () => new Promise((r) => setTimeout(r, 5));

describe("重い読み取りの同時実行の上限", () => {
  it("環境の値: 既定 4 本・待ち 60 秒。不正な値は既定に戻る", () => {
    expect(maxHeavyReads({})).toBe(4);
    expect(maxHeavyReads({ HARMONY_MAX_HEAVY_READS: "2" })).toBe(2);
    expect(maxHeavyReads({ HARMONY_MAX_HEAVY_READS: "0" })).toBe(4);
    expect(maxHeavyReads({ HARMONY_MAX_HEAVY_READS: "x" })).toBe(4);
    expect(heavyReadWaitMs({})).toBe(60_000);
    expect(heavyReadWaitMs({ HARMONY_HEAVY_READ_WAIT_MS: "0" })).toBe(0);
    expect(heavyReadWaitMs({ HARMONY_HEAVY_READ_WAIT_MS: "-1" })).toBe(60_000);
  });

  it("上限を超えた本数は順番待ちになり、先に来た順に走る。軽い操作は待たされない", async () => {
    process.env.HARMONY_MAX_HEAVY_READS = "2";
    try {
      const g = gate(); const started: number[] = []; let peak = 0; let active = 0;
      const jobs = Array.from({ length: 6 }, (_, i) => runHeavyRead(async () => { started.push(i); active++; peak = Math.max(peak, active); await g.p; active--; return i; }));
      await tick();
      expect(started).toEqual([0, 1]);
      expect(heavyReadStats()).toEqual({ running: 2, waiting: 4 });
      g.open();
      expect(await Promise.all(jobs)).toEqual([0, 1, 2, 3, 4, 5]);
      expect(started).toEqual([0, 1, 2, 3, 4, 5]);
      expect(peak).toBe(2);
      expect(heavyReadStats()).toEqual({ running: 0, waiting: 0 });
    } finally { delete process.env.HARMONY_MAX_HEAVY_READS; }
  });

  it("失敗しても枠は返る。中から呼んでも、自分の枠を待って止まらない", async () => {
    process.env.HARMONY_MAX_HEAVY_READS = "1";
    try {
      await expect(runHeavyRead(async () => { throw new Error("x"); })).rejects.toThrow("x");
      expect(await runHeavyRead(async () => runHeavyRead(async () => "inner"))).toBe("inner");
      expect(heavyReadStats()).toEqual({ running: 0, waiting: 0 });
    } finally { delete process.env.HARMONY_MAX_HEAVY_READS; }
  });

  it("順番待ちが長すぎたら、分かる日本語で断る (code は TIMEOUT)。始まっていない読み取りは走らない", async () => {
    process.env.HARMONY_MAX_HEAVY_READS = "1"; process.env.HARMONY_HEAVY_READ_WAIT_MS = "20";
    try {
      const g = gate(); let ran = false;
      const holder = runHeavyRead(() => g.p);
      await tick();
      const err = await runHeavyRead(async () => { ran = true; }).catch((e) => e);
      expect(err).toBeInstanceOf(HeavyReadBusyError);
      expect(err.message).toContain("混み合って");
      expect(classifyError(err.message)).toBe("TIMEOUT");
      expect(ran).toBe(false);
      expect(heavyReadStats().waiting).toBe(0);
      g.open(); await holder;
      expect(heavyReadStats()).toEqual({ running: 0, waiting: 0 });
    } finally { delete process.env.HARMONY_MAX_HEAVY_READS; delete process.env.HARMONY_HEAVY_READ_WAIT_MS; }
  });

  it("軽い操作 (I/O) は、重い読み取りの列が全部終わるのを待たない (順番が来るたびに I/O へ番を譲る)", async () => {
    process.env.HARMONY_MAX_HEAVY_READS = "1";
    try {
      const busy = (ms: number) => { const end = performance.now() + ms; while (performance.now() < end) { /* 同期の重い計算 */ } };
      const order: string[] = [];
      // 上限より多い重い読み取り (それぞれ同期で 30 ms 計算する)。番を譲らなければ、微小タスクだけで続けて走り、列の最後まで I/O が回ってこない
      const jobs = Array.from({ length: 8 }, (_, i) => runHeavyRead(async () => { busy(30); order.push(`heavy${i}`); }));
      // そのあとに始めた軽い操作 (タイマーと、実際のファイルの読み込み)
      const lightTimer = new Promise<void>((r) => setTimeout(() => { order.push("light-timer"); r(); }, 0));
      const lightIo = fs.readFile(fileURLToPath(import.meta.url)).then(() => { order.push("light-io"); });
      await Promise.all([...jobs, lightTimer, lightIo]);
      const lastHeavy = order.lastIndexOf("heavy7");
      expect(order.indexOf("light-timer"), order.join(",")).toBeLessThan(lastHeavy);
      expect(order.indexOf("light-io"), order.join(",")).toBeLessThan(lastHeavy);
    } finally { delete process.env.HARMONY_MAX_HEAVY_READS; }
  });
});
