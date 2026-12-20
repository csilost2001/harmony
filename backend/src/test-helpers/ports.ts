/**
 * 試験用の空きの口 (#1557 の 38)。口を乱数や決まった値で選ぶと、並べて流した別の試験・開発の backend・E2E の口と重なる。
 * OS に空きを選ばせ (listen(0) のあと、実際の口を読む)、その口を環境の値 (DESIGNER_MCP_PORT など) で渡す試験に使う。
 *
 * 使い方 (環境の値は、対象の module を読み込む前に決まっている必要がある。vi.hoisted は await できる):
 *   const PORT = await vi.hoisted(async () => {
 *     const { freePort } = await import("./test-helpers/ports.js");
 *     const port = await freePort();
 *     process.env.DESIGNER_MCP_PORT = String(port);
 *     return port;
 *   });
 */
import net from "node:net";

/**
 * fetch (undici) が断る番号 (fetch の仕様の bad port)。OS が選ぶ口 (一時的な口 = 32768 以降) には入らないが、
 * OS の設定で範囲が変わっていても、これに当たった口は使わない (「fetch failed: bad port」で落ちた過去: PR #1708)
 */
const BAD_PORTS = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123,
  135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995,
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
]);
export const isBadPort = (port: number): boolean => BAD_PORTS.has(port);

/** host で listen(0) して、OS が選んだ口を読み、閉じる */
function pick(host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, host, () => {
      const addr = s.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      s.close(() => resolve(port));
    });
  });
}

/** 指定の宛先 (host) で、その口が空いているか */
function isFree(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once("error", () => resolve(false));
    s.listen(port, host, () => s.close(() => resolve(true)));
  });
}

/**
 * 空きの口を 1 つ返す (OS に選ばせる)。全部の IPv4 の宛先 (0.0.0.0 = 127.0.0.1 も含む) で選び、
 * ::1 で待てる機器なら ::1 でも空いている口にする (127.0.0.1 と ::1 の両方で待つ試験のため)。
 * 返したあとに別のプロセスが取る隙間はあるが、OS の選ぶ口は直後に別のプロセスへ渡りにくい
 */
export async function freePort(): Promise<number> {
  const v6 = await isFree(0, "::1").then((ok) => ok, () => false); // ::1 で待てる機器か
  for (let i = 0; i < 50; i++) {
    const port = await pick("0.0.0.0");
    if (port > 0 && !isBadPort(port) && (!v6 || await isFree(port, "::1"))) return port;
  }
  throw new Error("空きの口を選べませんでした (50 回試しました)");
}
