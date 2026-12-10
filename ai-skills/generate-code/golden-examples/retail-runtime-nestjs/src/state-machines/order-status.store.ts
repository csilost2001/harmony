/**
 * 注文の状態 (orders.status) を変える、ただ 1 つの入口 (状態遷移 OrderStatus の stateColumn)。
 * 処理フローの UPDATE で orders.status を変える工程も、直接 update せず、これを呼ぶ (遷移の表を必ず通すため)。
 * orm: prisma の形。orm: typeorm では DataSource / EntityManager で同じことをする (STATE_MACHINE.md)。
 */
import { Injectable, NotFoundException, ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  assertOrderStatusGuard, assertOrderStatusTransition, orderStatusGuardRow, type OrderStatus, type OrderStatusGuardContext, type OrderStatusTransition,
} from './order-status.machine';

type Db = Pick<Prisma.TransactionClient, 'order'>;

/**
 * 条件の式が読む、行のほかの値 (#1646)。identity / inputs は呼び手が渡す: 遷移を起こす処理フロー (processFlowId) は自分の ctx.identity と入力の DTO を、
 * ほかの処理フローとジョブは identity だけ (inputs は渡さない。式が @inputs を読めば 500)。setting は渡さない (store が設定の部品から読む。#1677)。
 * OrderStatus の式は行だけを読むので、渡さなくてよい
 */
export type OrderStatusGuardInput = Pick<OrderStatusGuardContext, 'identity' | 'inputs'>;

/** 状態と、条件の式が読むカラム (ORDER_STATUS_GUARD_COLUMNS) */
const SELECT = { status: true, total_amount: true, shipping_address: true } as const;

@Injectable()
export class OrderStatusStore {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * 状態を変えずに、今の状態から to へ行けるか・条件の式を満たすかだけを確かめる (#1677 の M1)。
   * 遷移を起こす処理フローが、外への副作用 (配送の指示など) の前に呼ぶ (export:state-machine の flowInputs[].precheck)。
   * 行けなければ 409 (InvalidOrderStatusTransitionError / OrderStatusGuardFailedError)、注文が無ければ 404。
   */
  async assertCanTransition(orderId: bigint, to: OrderStatus, db: Db = this.prisma, guard: OrderStatusGuardInput = {}): Promise<OrderStatusTransition> {
    const row = await this.read(orderId, db);
    const transition = assertOrderStatusTransition(row.status, to);
    assertOrderStatusGuard(transition, { ...guard, row: orderStatusGuardRow(row) });
    return transition;
  }

  /**
   * 注文 orderId の状態を to に変える。今の状態から行けない遷移なら 409 (InvalidOrderStatusTransitionError)、注文が無ければ 404。
   * 遷移に条件の式 (#1646) があれば、読んだ行で判定し、偽なら更新せずに 409 (OrderStatusGuardFailedError)。先の判定のあとも、ここで判定し直す (最後の守り)。
   * 読んでから書くまでに別の要求が状態か、式が読んだ列を変えていたら 409 (条件つき更新: WHERE status = 読んだ状態 AND 式の列 = 読んだ値。null は IS NULL)。
   * transactionScope の中から呼ぶときは、その tx を渡す。
   */
  async transition(orderId: bigint, to: OrderStatus, db: Db = this.prisma, guard: OrderStatusGuardInput = {}): Promise<OrderStatusTransition> {
    const row = await this.read(orderId, db);
    const transition = assertOrderStatusTransition(row.status, to);
    assertOrderStatusGuard(transition, { ...guard, row: orderStatusGuardRow(row) });
    const { count } = await db.order.updateMany({
      where: { id: orderId, status: row.status, shipping_address: row.shipping_address, total_amount: row.total_amount },
      data: { status: to, updated_at: new Date() },
    });
    if (count === 0) throw new ConflictException({ code: 'CONCURRENT_UPDATE', message: '注文の状態が、ほかの操作で先に変わりました。読み直してください' });
    return transition;
  }

  private async read(orderId: bigint, db: Db) {
    const row = await db.order.findUnique({ where: { id: orderId }, select: SELECT });
    if (!row) throw new NotFoundException({ code: 'NOT_FOUND', message: `注文 ${orderId} がありません` });
    return row;
  }
}
