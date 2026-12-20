import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import net from "node:net";
import os from "node:os";
import { freePort, isBadPort } from "./ports.js";
import { makeTmpDir, rmTmp, unusedTmpPath } from "./tmp.js";

describe("試験の道具: 空きの口・一時フォルダ", () => {
  it("freePort: OS が選んだ空きの口を返す。bad port でなく、実際に待てる (127.0.0.1)", async () => {
    for (let i = 0; i < 20; i++) {
      const port = await freePort();
      expect(port).toBeGreaterThan(1023);
      expect(isBadPort(port)).toBe(false);
      await new Promise<void>((resolve, reject) => { const s = net.createServer(); s.once("error", reject); s.listen(port, "127.0.0.1", () => s.close(() => resolve())); });
    }
  });
  it("isBadPort: fetch が断る番号を知っている", () => {
    for (const p of [6566, 6665, 6669, 6679, 6697, 10080, 5060]) expect(isBadPort(p), String(p)).toBe(true);
    for (const p of [5179, 5173, 6700, 40000]) expect(isBadPort(p), String(p)).toBe(false);
  });
  it("makeTmpDir: 毎回違う名前で作り、rmTmp で消える。unusedTmpPath は作らない", () => {
    const a = makeTmpDir("t"), b = makeTmpDir("t");
    try {
      expect(a).not.toBe(b);
      expect(a.startsWith(os.tmpdir())).toBe(true);
      expect(fs.statSync(a).isDirectory()).toBe(true);
    } finally { rmTmp(a); rmTmp(b); }
    expect(fs.existsSync(a)).toBe(false);
    rmTmp(a); // 無くても失敗しない
    const u = unusedTmpPath("t");
    expect(fs.existsSync(u)).toBe(false);
    expect(unusedTmpPath("t")).not.toBe(u);
  });

  it("見張り: 試験が、口を乱数・決まった値で選んだり、決まった名前の /tmp に書いたりしていない (新しい試験の衝突を、足した時点で知らせる)", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const src = path.resolve(here, "..");
    const files: string[] = [];
    const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (e.name.endsWith(".test.ts") && f !== fileURLToPath(import.meta.url)) files.push(f); } };
    walk(src);
    const badPortUse = /(?:TEST_PORT|\bPORT|\bport)\s*=\s*\d{4,5}\b|\d{4}\s*\+\s*Math\.(?:floor|random)/;
    const fixedTmpName = /["'`]\/tmp\/__\w+/;
    const offenders = files.flatMap((f) => fs.readFileSync(f, "utf8").split("\n").map((l, i) => ({ f: path.relative(src, f), i: i + 1, l }))
      .filter(({ l }) => !/^\s*(\/\/|\*)/.test(l) && (badPortUse.test(l) || fixedTmpName.test(l)))
      .map(({ f, i, l }) => `${f}:${i}: ${l.trim().slice(0, 100)}`));
    expect(offenders, "口は test-helpers/ports.ts の freePort、一時フォルダは test-helpers/tmp.ts を使ってください").toEqual([]);
  });
});
