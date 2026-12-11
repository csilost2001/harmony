/**
 * backend が待ち受ける宛先 (HARMONY_LISTEN_HOST)。仕様: docs/spec/server-security.md「待ち受けの宛先」
 *
 * - 未設定 (空も同じ) は今までどおり `0.0.0.0` (IPv4 の全部の口)
 * - `loopback` は `127.0.0.1,::1` (この機器の中からだけ)
 * - ほかは IP のリテラルだけ。カンマで複数 (`127.0.0.1,::1`・`192.168.1.10`)
 * - 名前 (`localhost` など) は受けない。名前解決の結果の 1 つでしか待たず、思った口で待たないことがあるため
 * - 全部の口 (`0.0.0.0` / `::`) は、ほかの宛先と並べられない (同じ番号で重なって起動できないため)
 * - 不正な値では起動しない。ほかの上限の値 (requestLimits.ts) のように既定へ戻すと、
 *   絞ったつもりで広い方 (`0.0.0.0`) で待つことになるため
 */
import { isIP } from "node:net";

export const DEFAULT_LISTEN_HOST = "0.0.0.0";
const WILDCARDS = new Set(["0.0.0.0", "::"]);

export type ListenHostsResult =
  /** optional: 待てなくても (IPv6 の無い機器の ::1 など) 起動を続けてよい宛先。`loopback` の ::1 だけ */
  | { ok: true; hosts: string[]; configured: boolean; optional: string[] }
  | { ok: false; error: string };

/** HARMONY_LISTEN_HOST を読む。不正な値なら ok: false と理由 */
export function parseListenHosts(env: NodeJS.ProcessEnv = process.env): ListenHostsResult {
  const raw = env.HARMONY_LISTEN_HOST;
  if (raw === undefined || raw.trim() === "") return { ok: true, hosts: [DEFAULT_LISTEN_HOST], configured: false, optional: [] };
  const hosts: string[] = [];
  let loopbackWord = false;
  let explicitV6Loopback = false;
  for (const part of raw.split(",")) {
    const token = part.trim();
    if (token === "") return { ok: false, error: `HARMONY_LISTEN_HOST に空の宛先があります ("${raw}")` };
    const isWord = token.toLowerCase() === "loopback";
    if (isWord) loopbackWord = true;
    const expanded = isWord ? ["127.0.0.1", "::1"] : [token];
    for (const h of expanded) {
      if (isIP(h) === 0) {
        return { ok: false, error: `HARMONY_LISTEN_HOST の "${token}" は IP のリテラルではありません (使えるのは loopback・127.0.0.1・::1・0.0.0.0・:: ・この機器の IP)` };
      }
      const norm = h.toLowerCase();
      if (!isWord && norm === "::1") explicitV6Loopback = true;
      if (!hosts.includes(norm)) hosts.push(norm);
    }
  }
  if (hosts.length > 1 && hosts.some((h) => WILDCARDS.has(h))) {
    return { ok: false, error: `HARMONY_LISTEN_HOST の 0.0.0.0 / :: (全部の口) は、ほかの宛先と並べられません ("${raw}")` };
  }
  // `loopback` の ::1 は、IPv6 の無い機器 (無効にした WSL・名前空間など) では待てない。そのときは 127.0.0.1 だけで続ける。
  // ::1 と明示したときは、待てなければ起動しない
  const optional = loopbackWord && !explicitV6Loopback ? ["::1"] : [];
  return { ok: true, hosts, configured: true, optional };
}

/** この機器の中からだけ届く宛先か (127.0.0.0/8・::1) */
export function isLoopbackHost(host: string): boolean {
  if (host === "::1") return true;
  return isIP(host) === 4 && host.startsWith("127.");
}

/** 宛先がすべて loopback か */
export function isLoopbackOnly(hosts: readonly string[]): boolean {
  return hosts.length > 0 && hosts.every(isLoopbackHost);
}

/** 起動のときの食い違いの警告 (無ければ null)。Docker の公開ポートの経路を信じる設定と、loopback だけの待ち受けは両立しない */
export function listenHostWarning(hosts: readonly string[], env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.HARMONY_TRUST_LOCALHOST_PUBLISHED_PORT === "1" && isLoopbackOnly(hosts)) {
    return "HARMONY_TRUST_LOCALHOST_PUBLISHED_PORT=1 (Docker の公開ポートの経路) と、loopback だけの待ち受け (HARMONY_LISTEN_HOST) が同時に設定されています。コンテナの中で loopback に絞ると、公開ポートからは届きません。コンテナの中では HARMONY_LISTEN_HOST を設定せず、公開の側 (compose の 127.0.0.1:) で絞ってください";
  }
  return null;
}

/** ログ・/health に出す形 (`127.0.0.1:5179` / `[::1]:5179`) */
export function formatListenAddress(host: string, port: number): string {
  return isIP(host) === 6 ? `[${host}]:${port}` : `${host}:${port}`;
}
