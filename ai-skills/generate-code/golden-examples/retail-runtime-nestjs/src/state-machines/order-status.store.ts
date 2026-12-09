/**
 * 注文の状態 (orders.status) を変える、ただ 1 つの入口 (状態遷移 OrderStatus の stateColumn)。
 * 処理フローの UPDATE で orders.status を変える工程も、直接 update せず、これを呼ぶ (遷移の表を必ず通すため)。
 * orm: prisma の形。orm: typeorm では DataSource / EntityManager で同じことをする (STATE_MACHINE.md)。
 */
import { Injectable, NotFoundException, ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { assertOrderStatusTransition, type OrderStatus, type OrderStatusTransition } from './order-status.machine';

type Db = Pick<Prisma.TransactionClient, 'order'>;

@Injectable()
export class OrderStatusStore {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * 注文 orderId の状態を to に変える。今の状態から行けない遷移なら 409 (InvalidOrderStatusTransitionError)、注文が無ければ 404。
   * 読んでから書くまでに別の要求が状態を変えていたら 409 (条件つき更新: WHERE status = 読んだ状態)。
   * transactionScope の中から呼ぶときは、その tx を渡す。
   */
  async transition(orderId: bigint, to: OrderStatus, db: Db = this.prisma): Promise<OrderStatusTransition> {
    const row = await db.order.findUnique({ where: { id: orderId }, select: { status: true } });
    if (!row) throw new NotFoundException({ code: 'NOT_FOUND', message: `注文 ${orderId} がありません` });
    const transition = assertOrderStatusTransition(row.status, to);
    const { count } = await db.order.updateMany({
      where: { id: orderId, status: row.status },
      data: { status: to, updated_at: new Date() },
    });
    if (count === 0) throw new ConflictException({ code: 'CONCURRENT_UPDATE', message: '注文の状態が、ほかの操作で先に変わりました。読み直してください' });
    return transition;
  }
}
