/**
 * ジョブ: DashboardKpiNightly (generic-definitions/job-definition/DashboardKpiNightly.json)
 * ダッシュボードの KPI を毎朝集計し直す。
 * - 時刻: cron "0 6 * * *" (Asia/Tokyo)
 * - 再実行: 3 回まで (最初の 1 回を含む)・間隔を延ばしながら (60 秒から)
 * - 処理フロー: dashboard-kpi-summary (DashboardKpiSummaryService)。同じ処理フローを呼ぶジョブとは重ならない (JobLock)
 */
import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DashboardKpiSummaryService } from '../../dashboard-kpi-summary.service';
import { JobLock } from './job-lock';
import { runWithRetry, type RetryPolicy } from './run-with-retry';

export const DASHBOARD_KPI_NIGHTLY_RETRY: RetryPolicy = { maxAttempts: 3, backoff: 'exponential', intervalSeconds: 60 };
export const DASHBOARD_KPI_NIGHTLY_LOCK = ['flow:dashboard-kpi-summary'] as const;

@Injectable()
export class DashboardKpiNightlyJob {
  private readonly logger = new Logger(DashboardKpiNightlyJob.name);
  /** 前の回が動いているあいだは、次の回を飛ばす (同じプロセスの中の重なりを防ぐ) */
  private running = false;

  constructor(
    private readonly dashboardKpiSummary: DashboardKpiSummaryService,
    private readonly lock: JobLock,
  ) {}

  @Cron('0 6 * * *', { name: 'DashboardKpiNightly', timeZone: 'Asia/Tokyo' })
  async onSchedule(): Promise<void> {
    try {
      await this.run();
    } catch (error) {
      // スケジューラに例外を返さない (次の回は動く)。失敗は 1 件のログに残す
      this.logger.error('DashboardKpiNightly が失敗しました (再実行を使い切りました)', error instanceof Error ? error.stack : String(error));
    }
  }

  /** 1 回分を動かす (時刻の契機・手での起動・テストの共通の入口)。前の回が動いていれば 'skipped' */
  async run(wait?: (ms: number) => Promise<void>): Promise<'done' | 'skipped'> {
    if (this.running) {
      this.logger.warn('DashboardKpiNightly: 前の回が終わっていないので、この回を飛ばします');
      return 'skipped';
    }
    this.running = true;
    try {
      await runWithRetry(
        // 鍵は 1 回の試行の間だけ持つ (再実行を待つ間は、ほかのジョブに譲る)
        () => this.lock.run(DASHBOARD_KPI_NIGHTLY_LOCK, () => this.dashboardKpiSummary.execute()),
        DASHBOARD_KPI_NIGHTLY_RETRY,
        (attempt, error, waitMs) => this.logger.warn(`DashboardKpiNightly: ${attempt} 回目が失敗。${waitMs / 1000} 秒後に試し直します (${error instanceof Error ? error.message : String(error)})`),
        wait,
      );
      return 'done';
    } finally {
      this.running = false;
    }
  }
}
