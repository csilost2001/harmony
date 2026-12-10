/**
 * カードの状態 (card.state) を変える、ただ 1 つの入口。card は版 (version) を持つ表なので、状態を変えたら版も上げる。
 * 呼ぶ側の SQL がもう版を上げているときだけ { bumpVersion: false } を渡す (STATE_MACHINE.md「版を持つ表」)。
 * orm: prisma の形。
 */
import { Injectable, NotFoundException, ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { assertCardStateTransition, type CardState, type CardStateTransition } from './card-state.machine';

type Db = Pick<Prisma.TransactionClient, 'card'>;

@Injectable()
export class CardStateStore {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * カード cardId の状態を to に変える。今の状態から行けない遷移なら 409、行が無ければ 404。
   * 読んでから書くまでに別の要求が状態を変えていたら 409 (条件つき更新: WHERE state = 読んだ状態)。
   * transactionScope の中から呼ぶときは、その tx を渡す。
   */
  async transition(
    cardId: bigint,
    to: CardState,
    db: Db = this.prisma,
    options: { bumpVersion?: boolean } = {},
  ): Promise<CardStateTransition> {
    const row = await db.card.findUnique({ where: { id: cardId }, select: { state: true } });
    if (!row) throw new NotFoundException({ code: 'NOT_FOUND', message: `カード ${cardId} がありません` });
    const transition = assertCardStateTransition(row.state, to);
    const { count } = await db.card.updateMany({
      where: { id: cardId, state: row.state },
      data: { state: to, updated_at: new Date(), ...(options.bumpVersion === false ? {} : { version: { increment: 1 } }) },
    });
    if (count === 0) throw new ConflictException({ code: 'CONCURRENT_UPDATE', message: 'カードの状態が、ほかの操作で先に変わりました。読み直してください' });
    return transition;
  }
}
