import { Test, type TestingModule } from '@nestjs/testing';
import { ScheduleModule, SchedulerRegistry } from '@nestjs/schedule';
import { DashboardKpiNightlyJob, DASHBOARD_KPI_NIGHTLY_RETRY as RETRY } from './dashboard-kpi-nightly.job';
import { DashboardKpiSummaryService } from '../../dashboard-kpi-summary.service';
import { retryWaitMs } from './run-with-retry';
import { JobLock } from './job-lock';

describe('ジョブ DashboardKpiNightly', () => {
  const noWait = jest.fn(async (_ms: number) => undefined);
  beforeEach(() => noWait.mockClear());
  // 途中の expect が落ちても close する (cron の予約が残ると jest が終わらない)
  let opened: TestingModule | undefined;
  afterEach(async () => {
    await opened?.close();
    opened = undefined;
  });

  async function build(execute: jest.Mock) {
    const moduleRef = await Test.createTestingModule({
      imports: [ScheduleModule.forRoot()],
      providers: [JobLock, DashboardKpiNightlyJob, { provide: DashboardKpiSummaryService, useValue: { execute } }],
    }).compile();
    await moduleRef.init();
    opened = moduleRef;
    return moduleRef;
  }

  it('時刻の契機が、設計の cron とタイムゾーンで登録される', async () => {
    const moduleRef = await build(jest.fn());
    const cron = moduleRef.get(SchedulerRegistry).getCronJob('DashboardKpiNightly');
    expect(cron.cronTime.source).toBe('0 6 * * *');
    expect(cron.cronTime.timeZone).toBe('Asia/Tokyo');
    // 次の実行は、日本時間の 6:00
    const next = cron.nextDate().setZone('Asia/Tokyo');
    expect([next.hour, next.minute]).toEqual([6, 0]);
  });

  it('処理フローを 1 回呼ぶ', async () => {
    const execute = jest.fn(async () => ({}));
    const moduleRef = await build(execute);
    await expect(moduleRef.get(DashboardKpiNightlyJob).run(noWait)).resolves.toBe('done');
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('失敗したら、間隔を延ばしながら 3 回まで試す (60 秒 → 120 秒)', async () => {
    const execute = jest.fn().mockRejectedValueOnce(new Error('db')).mockRejectedValueOnce(new Error('db')).mockResolvedValue({});
    const moduleRef = await build(execute);
    await expect(moduleRef.get(DashboardKpiNightlyJob).run(noWait)).resolves.toBe('done');
    expect(execute).toHaveBeenCalledTimes(3);
    expect(noWait.mock.calls.map((c) => c[0])).toEqual([60_000, 120_000]);
    expect([retryWaitMs(RETRY, 1), retryWaitMs(RETRY, 2)]).toEqual([60_000, 120_000]);
  });

  it('3 回とも失敗したら、最後の失敗を返す (時刻の契機からは、ログに残して投げない)', async () => {
    const execute = jest.fn().mockRejectedValue(new Error('down'));
    const moduleRef = await build(execute);
    const job = moduleRef.get(DashboardKpiNightlyJob);
    await expect(job.run(noWait)).rejects.toThrow('down');
    expect(execute).toHaveBeenCalledTimes(3);
    // 時刻の契機 (onSchedule) は、使い切った失敗を投げずにログに残す
    jest.spyOn(job, 'run').mockRejectedValueOnce(new Error('down'));
    await expect(job.onSchedule()).resolves.toBeUndefined();
  });

  it('前の回が終わっていなければ、次の回を飛ばす (重ならない)', async () => {
    let release!: () => void;
    const execute = jest.fn(() => new Promise<void>((r) => { release = r; }));
    const moduleRef = await build(execute);
    const job = moduleRef.get(DashboardKpiNightlyJob);
    const first = job.run(noWait);
    try {
      await expect(job.run(noWait)).resolves.toBe('skipped');
    } finally {
      release(); // 途中で落ちても、止めた処理を終わらせる (jest が終わらなくならないように)
    }
    await expect(first).resolves.toBe('done');
    expect(execute).toHaveBeenCalledTimes(1);
    execute.mockImplementationOnce(async () => undefined);
    await expect(job.run(noWait)).resolves.toBe('done'); // 終われば、次は動く
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('同じ処理フローを呼ぶ別のジョブが動いている間は、終わるのを待ってから動く (飛ばさない)', async () => {
    const execute = jest.fn(async () => ({}));
    const moduleRef = await build(execute);
    let release!: () => void;
    const other = moduleRef.get(JobLock).run(['flow:dashboard-kpi-summary'], () => new Promise<void>((r) => { release = r; }));
    const run = moduleRef.get(DashboardKpiNightlyJob).run(noWait);
    try {
      await new Promise((r) => setImmediate(r));
      expect(execute).not.toHaveBeenCalled();
    } finally {
      release(); // 途中で落ちても、止めた処理を終わらせて close まで届くように
      await other;
    }
    await expect(run).resolves.toBe('done');
    expect(execute).toHaveBeenCalledTimes(1);
  });
});
