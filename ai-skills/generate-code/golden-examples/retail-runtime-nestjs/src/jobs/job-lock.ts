/**
 * ジョブどうしの重なりを防ぐ鍵 (#1645)。生成物に 1 つだけ置き、すべてのジョブが使う。依存なし。
 * 鍵は処理フロー単位 (`flow:<processFlowId>`)。同じ処理フローを呼ぶジョブは、飛ばさずに順に待つ。
 * job-definition に同時に動かさない組 (`exclusionGroup`) があれば `group:<名前>` も持ち、別の処理フローを呼ぶ同じ組のジョブとも重ならない。
 * 防げるのは同じプロセスの中の、ジョブどうしの重なりだけ (JOB.md「複数台で動かすとき」)。
 * 鍵を持ったまま、同じ鍵をもう一度待たない (処理フローの中から、同じ処理フローを呼ぶジョブの run() を await すると、終わらなくなる)。
 */
export class JobLock {
  /** 鍵ごとの、最後に並んだ人が手を放すと解決する約束 */
  private readonly tails = new Map<string, Promise<void>>();

  /**
   * keys のすべてが空くのを待ってから task を動かす。並んだ順 (呼んだ順) に動く。
   * 全部の鍵に一度に並ぶので、鍵が複数でも行き詰まらない。
   */
  async run<T>(keys: readonly string[], task: () => Promise<T>): Promise<T> {
    const ahead = keys.flatMap((key) => this.tails.get(key) ?? []);
    let release!: () => void;
    const mine = new Promise<void>((resolve) => { release = resolve; });
    for (const key of keys) this.tails.set(key, mine);
    try {
      if (ahead.length) await Promise.all(ahead);
      return await task();
    } finally {
      release();
      for (const key of keys) if (this.tails.get(key) === mine) this.tails.delete(key);
    }
  }
}
