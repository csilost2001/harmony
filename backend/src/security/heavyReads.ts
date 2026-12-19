/**
 * 重い読み取りの同時実行の上限 (#1557 の 51)。
 *
 * 全件を読む・検査する計算 (設計書の入力・スキーマ違反の検査・ファイルの健全性・検索の副の対象) を、いっせいに何十本も求められると、
 * 単一スレッドの backend で順番待ちが積み上がり、メモリも膨らみ、保存などの軽い操作まで待たされる。
 * そこで、これらの計算 (メモの使い回しで外れたときの、実際の計算だけ) を、同時に N 本までにし、残りは順番待ちにする。
 * 軽い操作 (1 件の読み書き・一覧) と、使い回しの結果を返すだけの呼び出しは、上限の外 (待たない)。
 *
 * - HARMONY_MAX_HEAVY_READS: 同時に走らせる本数 (既定 4。正の整数。不正な値は既定に戻る)
 * - HARMONY_HEAVY_READ_WAIT_MS: 順番待ちの上限 (ミリ秒。既定 60000。0 で無期限)。超えたら HeavyReadBusyError (分かる日本語。code は TIMEOUT)
 * 計算の中から別の重い計算を呼ぶ形にはしない (上限いっぱいの計算が、順番待ちの計算を待って止まるのを避けるため)。
 */
import { AsyncLocalStorage } from "node:async_hooks";

const envInt = (name: string, fallback: number, min: number, env: NodeJS.ProcessEnv = process.env): number => {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  return Number.isInteger(n) && n >= min ? n : fallback;
};
export const maxHeavyReads = (env: NodeJS.ProcessEnv = process.env): number => envInt("HARMONY_MAX_HEAVY_READS", 4, 1, env);
export const heavyReadWaitMs = (env: NodeJS.ProcessEnv = process.env): number => envInt("HARMONY_HEAVY_READ_WAIT_MS", 60_000, 0, env);

export class HeavyReadBusyError extends Error {
  constructor(waitedMs: number, limit: number) {
    super(`いま重い読み取り (全件の読み込み・検査) が混み合っていて、${Math.round(waitedMs / 1000)} 秒待っても順番が来ませんでした (同時に ${limit} 本まで)。処理は始まっていません。少し待って、もう一度呼んでください`);
    this.name = "HeavyReadBusyError";
  }
}

/** 重い読み取りの中で走っているか (中からもう一度呼ばれたときに、自分の枠を待って止まらないため) */
const inside = new AsyncLocalStorage<true>();

/** 同時に走る本数を数える待ち行列。枠 (lane) ごとに 1 つ */
class Lane {
  running = 0;
  waiting: Array<() => void> = [];

  private async acquire(): Promise<void> {
    const limit = maxHeavyReads();
    if (this.running < limit) { this.running++; return; }
    const waitMs = heavyReadWaitMs();
    await new Promise<void>((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;
      const grant = () => { if (timer) clearTimeout(timer); resolve(); }; // 枠は、渡した側が数えたまま引き継ぐ
      this.waiting.push(grant);
      if (waitMs > 0) {
        timer = setTimeout(() => {
          const i = this.waiting.indexOf(grant);
          if (i >= 0) { this.waiting.splice(i, 1); reject(new HeavyReadBusyError(waitMs, limit)); }
        }, waitMs);
        timer.unref?.();
      }
    });
  }
  private release(): void {
    const next = this.waiting.shift();
    if (next) next(); // 枠を次の人へ渡す (running は減らさない)
    else this.running--;
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (inside.getStore()) return fn();
    await this.acquire();
    try {
      // 順番が来たら、まず I/O の待ち (軽い操作の読み書きなど) に番を譲ってから走る。譲らないと、順番待ちの計算が続けて走り、軽い操作の応答が計算の列の最後まで待たされる
      await new Promise<void>((r) => setImmediate(r));
      return await inside.run(true, fn);
    } finally { this.release(); }
  }
}

const compute = new Lane();
const signature = new Lane();

/** いま走っている本数・順番待ちの本数 (試験・診断用。計算の枠) */
export const heavyReadStats = (): { running: number; waiting: number } => ({ running: compute.running, waiting: compute.waiting.length });

/** 重い読み取りの計算を、上限の中で走らせる。上限いっぱいなら順番待ち (先に来た順) */
export const runHeavyRead = <T,>(fn: () => Promise<T>): Promise<T> => compute.run(fn);

/**
 * データの署名 (全ファイルの stat。大きなワークスペースで数千件) の計算を、上限の中で走らせる。計算とは別の枠:
 * 使い回しの結果を返すだけの呼び出し (署名の確かめだけ) が、重い計算の終わりを待たされないように、別に数える。
 * 同時に来た署名の計算を 1 つにまとめない (まとめると、書いた直後の読み取りが、書く前の署名を受け取ってしまう)
 */
export const runSignatureScan = <T,>(fn: () => Promise<T>): Promise<T> => signature.run(fn);
