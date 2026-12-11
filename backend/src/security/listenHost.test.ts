/**
 * 待ち受けの宛先 (HARMONY_LISTEN_HOST): 値の読み方 (未設定・loopback・複数・不正) と、食い違いの警告。
 * 実際に待ち受けたときの振る舞いは listenHost.wiring.test.ts
 */
import { describe, it, expect } from "vitest";
import { formatListenAddress, isLoopbackOnly, listenHostWarning, parseListenHosts } from "./listenHost.js";

const parse = (v: string | undefined) => parseListenHosts(v === undefined ? {} : { HARMONY_LISTEN_HOST: v });

describe("parseListenHosts", () => {
  it("未設定・空は、今までどおり 0.0.0.0 (設定なしの扱い)", () => {
    expect(parse(undefined)).toEqual({ ok: true, hosts: ["0.0.0.0"], configured: false, optional: [] });
    expect(parse("")).toEqual({ ok: true, hosts: ["0.0.0.0"], configured: false, optional: [] });
    expect(parse("  ")).toEqual({ ok: true, hosts: ["0.0.0.0"], configured: false, optional: [] });
  });

  it("loopback は 127.0.0.1 と ::1。::1 は待てなくても続けてよい宛先", () => {
    expect(parse("loopback")).toEqual({ ok: true, hosts: ["127.0.0.1", "::1"], configured: true, optional: ["::1"] });
    expect(parse(" LoopBack ")).toEqual({ ok: true, hosts: ["127.0.0.1", "::1"], configured: true, optional: ["::1"] });
  });

  it("IP のリテラルを 1 つ・カンマで複数。重なりは 1 つにまとめる", () => {
    expect(parse("127.0.0.1")).toEqual({ ok: true, hosts: ["127.0.0.1"], configured: true, optional: [] });
    expect(parse("::1")).toEqual({ ok: true, hosts: ["::1"], configured: true, optional: [] });
    expect(parse("127.0.0.1, ::1")).toEqual({ ok: true, hosts: ["127.0.0.1", "::1"], configured: true, optional: [] });
    expect(parse("192.168.1.10,127.0.0.1,127.0.0.1")).toEqual({ ok: true, hosts: ["192.168.1.10", "127.0.0.1"], configured: true, optional: [] });
    // ::1 を明示したら、待てなければ起動しない (optional にしない)
    expect(parse("loopback,::1")).toEqual({ ok: true, hosts: ["127.0.0.1", "::1"], configured: true, optional: [] });
    expect(parse("0.0.0.0")).toEqual({ ok: true, hosts: ["0.0.0.0"], configured: true, optional: [] });
    expect(parse("::")).toEqual({ ok: true, hosts: ["::"], configured: true, optional: [] });
  });

  it("不正な値は ok: false (起動しない)。名前・空の宛先・番号つき・全部の口とほかの並び", () => {
    for (const v of ["localhost", "my-host", "127.0.0.1:5179", "[::1]", "127.0.0.1,", ",::1", "256.0.0.1", "0.0.0.0,127.0.0.1", "::,::1", "loopback,0.0.0.0"]) {
      const r = parse(v);
      expect(r.ok, v).toBe(false);
      if (!r.ok) expect(r.error).toContain("HARMONY_LISTEN_HOST");
    }
  });
});

describe("isLoopbackOnly / listenHostWarning / formatListenAddress", () => {
  it("loopback だけかどうか", () => {
    expect(isLoopbackOnly(["127.0.0.1", "::1"])).toBe(true);
    expect(isLoopbackOnly(["127.0.0.2"])).toBe(true);
    expect(isLoopbackOnly(["0.0.0.0"])).toBe(false);
    expect(isLoopbackOnly(["127.0.0.1", "192.168.1.10"])).toBe(false);
    expect(isLoopbackOnly([])).toBe(false);
  });

  it("公開ポートの経路を信じる設定と loopback だけの待ち受けが同時なら警告。どちらか片方なら警告しない", () => {
    const trust = { HARMONY_TRUST_LOCALHOST_PUBLISHED_PORT: "1" };
    expect(listenHostWarning(["127.0.0.1", "::1"], trust)).toContain("HARMONY_TRUST_LOCALHOST_PUBLISHED_PORT");
    expect(listenHostWarning(["0.0.0.0"], trust)).toBeNull();
    expect(listenHostWarning(["127.0.0.1"], {})).toBeNull();
  });

  it("ログ・/health の形", () => {
    expect(formatListenAddress("127.0.0.1", 5179)).toBe("127.0.0.1:5179");
    expect(formatListenAddress("::1", 5179)).toBe("[::1]:5179");
  });
});
