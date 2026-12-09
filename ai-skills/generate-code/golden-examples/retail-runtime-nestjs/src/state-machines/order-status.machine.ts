/**
 * 状態遷移: OrderStatus (generic-definitions/state-machine/OrderStatus.json)
 * 注文 (orders.status) が取る状態と、遷移できる先。状態のカラムを変えるときは、必ずこの表を通す (order-status.store.ts)。
 * この file は設計から機械的に写したもの。状態・遷移を変えるときは、設計 (状態遷移) を直して生成し直す。
 */
import { ConflictException } from '@nestjs/common';

export const ORDER_STATUSES = ['pending', 'confirmed', 'shipped', 'delivered', 'cancelled'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_STATUS_INITIAL: OrderStatus = 'pending';
export const ORDER_STATUS_FINAL: readonly OrderStatus[] = ['delivered', 'cancelled'];

export const ORDER_STATUS_LABELS: Readonly<Record<OrderStatus, string>> = {
  pending: '注文済み',
  confirmed: '確認済み',
  shipped: '出荷済み',
  delivered: '配達済み',
  cancelled: 'キャンセル',
};

export interface OrderStatusTransition {
  from: OrderStatus;
  to: OrderStatus;
  trigger: string;
  /** 遷移できる条件 (言葉)。確かめるのは、遷移を起こす処理フロー (processFlowId) の工程 */
  guard?: string;
  /** この遷移を起こす処理フロー と そのアクション */
  processFlowId?: string;
  actionId?: string;
}

export const ORDER_STATUS_TRANSITIONS: readonly OrderStatusTransition[] = [
  { from: 'pending', to: 'confirmed', trigger: '注文を確認する', guard: '在庫が引き当て済み' },
  { from: 'confirmed', to: 'shipped', trigger: '配送を指示する', processFlowId: 'shipment-dispatch', actionId: 'act-001' },
  { from: 'pending', to: 'shipped', trigger: '配送を指示する', guard: '確認を待たずに出荷する (配送指示は、注文済み・確認済みのどちらからでもできる)', processFlowId: 'shipment-dispatch', actionId: 'act-001' },
  { from: 'shipped', to: 'delivered', trigger: '配達完了を受け取る' },
  { from: 'pending', to: 'cancelled', trigger: 'キャンセルする' },
  { from: 'confirmed', to: 'cancelled', trigger: 'キャンセルする', guard: '出荷前' },
];

export function isOrderStatus(value: unknown): value is OrderStatus {
  return typeof value === 'string' && (ORDER_STATUSES as readonly string[]).includes(value);
}

/** from から行ける遷移 (終わりの状態からは無い) */
export function orderStatusTransitionsFrom(from: OrderStatus): OrderStatusTransition[] {
  return ORDER_STATUS_TRANSITIONS.filter((t) => t.from === from);
}

export function findOrderStatusTransition(from: OrderStatus, to: OrderStatus): OrderStatusTransition | undefined {
  return ORDER_STATUS_TRANSITIONS.find((t) => t.from === from && t.to === to);
}

/** 今の状態から行けない遷移 (409) */
export class InvalidOrderStatusTransitionError extends ConflictException {
  constructor(readonly from: string, readonly to: string) {
    super({
      code: 'INVALID_STATE_TRANSITION',
      stateMachine: 'OrderStatus',
      from,
      to,
      message: `注文の状態を「${ORDER_STATUS_LABELS[from as OrderStatus] ?? from}」から「${ORDER_STATUS_LABELS[to as OrderStatus] ?? to}」には変えられません`,
    });
  }
}

/** 行ける遷移なら、その遷移を返す。行けなければ InvalidOrderStatusTransitionError (409) */
export function assertOrderStatusTransition(from: string, to: string): OrderStatusTransition {
  const t = isOrderStatus(from) && isOrderStatus(to) ? findOrderStatusTransition(from, to) : undefined;
  if (!t) throw new InvalidOrderStatusTransitionError(from, to);
  return t;
}
