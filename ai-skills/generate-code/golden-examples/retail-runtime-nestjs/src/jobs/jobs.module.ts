/**
 * ジョブの Module。job-definition が 1 つ以上あるときだけ生成し、AppModule が import する。
 * ScheduleModule.forRoot() は、cron / interval のジョブがあるときだけ (アプリに 1 回)。
 * ジョブが呼ぶ処理フローは、その処理フローの Module (Service を exports している) を import して使う。
 */
import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { DashboardKpiSummaryModule } from '../../dashboard-kpi-summary.module';
import { DashboardKpiNightlyJob } from './dashboard-kpi-nightly.job';
import { JobLock } from './job-lock';

@Module({
  imports: [ScheduleModule.forRoot(), DashboardKpiSummaryModule],
  providers: [JobLock, DashboardKpiNightlyJob],
})
export class JobsModule {}
