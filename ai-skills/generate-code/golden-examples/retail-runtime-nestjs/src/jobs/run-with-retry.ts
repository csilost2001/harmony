/**
 * ジョブの再実行 (job-definition の retry)。生成物に 1 つだけ置き、すべてのジョブが使う。
 * maxAttempts は最初の 1 回を含む。待ち時間: none = 0 / fixed = intervalSeconds / exponential = intervalSeconds × 2^(n-1)
 */
export interface RetryPolicy {
  maxAttempts: number;
  backoff: 'none' | 'fixed' | 'exponential';
  intervalSeconds: number;
}

/** 再実行しない (retry の無いジョブ) */
export const NO_RETRY: RetryPolicy = { maxAttempts: 1, backoff: 'none', intervalSeconds: 0 };

export function retryWaitMs(policy: RetryPolicy, failedAttempt: number): number {
  switch (policy.backoff) {
    case 'none': return 0;
    case 'fixed': return policy.intervalSeconds * 1000;
    case 'exponential': return policy.intervalSeconds * 1000 * 2 ** (failedAttempt - 1);
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * task を、失敗したら policy に従って試し直す。最後の失敗はそのまま投げる。
 * onRetry: 試し直す前に呼ぶ (ログ用)。wait: 待ち方 (テストで差し替える)
 */
export async function runWithRetry<T>(
  task: () => Promise<T>,
  policy: RetryPolicy,
  onRetry?: (failedAttempt: number, error: unknown, waitMs: number) => void,
  wait: (ms: number) => Promise<void> = sleep,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await task();
    } catch (error) {
      if (attempt >= policy.maxAttempts) throw error;
      const waitMs = retryWaitMs(policy, attempt);
      onRetry?.(attempt, error, waitMs);
      if (waitMs > 0) await wait(waitMs);
    }
  }
}
