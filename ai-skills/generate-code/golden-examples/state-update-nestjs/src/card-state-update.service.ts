/**
 * 状態のカラムを変える UPDATE を持つ処理フローの写し方の見本 (#1644。STATE_MACHINE.md「処理フローの UPDATE も、store を通す」)。
 * どちらも元の SQL の WHERE を写し、先に行と to を読んでから、他の SET を更新し、最後に store を通す。0 行なら store を呼ばない。
 */
import { Injectable, ConflictException } from '@nestjs/common';
import { PrismaService } from './prisma/prisma.service';
import type { CardState } from './state-machines/card-state.machine';
import { CardStateStore } from './state-machines/card-state.store';

const concurrentUpdate = () =>
  new ConflictException({ code: 'CONCURRENT_UPDATE', message: 'ほかの操作で先に変わりました。読み直してください' });

@Injectable()
export class CardStateUpdateService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cardStateStore: CardStateStore,
  ) {}

  /**
   * 元の SQL (状態の条件つき・CASE・affectedRowsCheck なし):
   *   UPDATE card SET state = CASE WHEN attempts + 1 > @setting.retryMax THEN 'Stopped' ELSE 'Ready' END,
   *     attempts = attempts + 1, version = version + 1
   *   WHERE id = @inputs.cardId AND state IN ('Working', 'Reviewing')
   */
  async requeue(cardId: bigint, retryMax: number): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      // CASE は attempts の更新の前の値を見るので、更新より先に読む
      const rows = await tx.$queryRaw<{ id: bigint; state: string; to_state: CardState }[]>`
        SELECT id, state, CASE WHEN attempts + 1 > ${retryMax} THEN 'Stopped' ELSE 'Ready' END AS to_state
          FROM card WHERE id = ${cardId} AND state IN ('Working', 'Reviewing') FOR UPDATE`;
      const count = await tx.$executeRaw`
        UPDATE card SET attempts = attempts + 1, version = version + 1
         WHERE id = ${cardId} AND state IN ('Working', 'Reviewing')`;
      if (count !== rows.length) throw concurrentUpdate();
      for (const row of rows) {
        if (row.to_state !== row.state) await this.cardStateStore.transition(row.id, row.to_state, tx, { bumpVersion: false });
      }
    });
  }

  /**
   * 元の SQL (transactionScope の外・値が @inputs.to・版の確かめ。affectedRowsCheck: = 1、throw CARD_CONFLICT):
   *   UPDATE card SET state = @inputs.to, version = version + 1, updated_at = CURRENT_TIMESTAMP
   *   WHERE id = @inputs.id AND version = @inputs.version
   */
  async move(id: bigint, to: CardState, version: number): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: bigint; state: string }[]>`
        SELECT id, state FROM card WHERE id = ${id} AND version = ${version} FOR UPDATE`;
      const count = await tx.$executeRaw`
        UPDATE card SET version = version + 1, updated_at = CURRENT_TIMESTAMP
         WHERE id = ${id} AND version = ${version}`;
      if (count !== 1) throw new ConflictException({ code: 'CARD_CONFLICT', message: 'カードが先に変わりました。読み直してください' });
      if (count !== rows.length) throw concurrentUpdate();
      for (const row of rows) {
        if (to !== row.state) await this.cardStateStore.transition(row.id, to, tx, { bumpVersion: false });
      }
    });
  }
}
