/**
 * 状態遷移: OrderStatus (generic-definitions/state-machine/OrderStatus.json)
 * 注文 (orders.status) が取る状態と、遷移できる先。状態のカラムを変えるときは、必ずこの表を通す (order-status.store.ts)。
 * この file は設計から機械的に写したもの。状態・遷移を変えるときは、設計 (状態遷移) を直して生成し直す。
 */
import { ConflictException, InternalServerErrorException, UnprocessableEntityException } from '@nestjs/common';
import { guardNumber } from '../common/guard-values';

export const ORDER_STATUSES = ['pending', 'confirmed', 'shipped', 'delivered', 'cancelled'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_STATUS_INITIAL: OrderStatus = 'pending';
export const ORDER_STATUS_FINAL: readonly OrderStatus[] = ['delivered', 'cancelled'];
/** 行を作るときに入れてよい状態 (#1644): 先頭に最初の状態、続けて creatable の印のある状態。OrderStatus には印が無いので最初の状態だけ */
export const ORDER_STATUS_CREATABLE: readonly OrderStatus[] = ['pending'];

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
  /** 遷移できる条件 (言葉)。式で書けない部分を確かめるのは、遷移を起こす処理フロー (processFlowId) の工程 */
  guard?: string;
  /** 遷移できる条件の式 (#1646)。判定は ORDER_STATUS_GUARDS (store が状態を変える前に呼ぶ) */
  guardExpression?: string;
  /** この遷移を起こす処理フロー と そのアクション */
  processFlowId?: string;
  actionId?: string;
}

export const ORDER_STATUS_TRANSITIONS: readonly OrderStatusTransition[] = [
  { from: 'pending', to: 'confirmed', trigger: '注文を確認する', guard: '在庫が引き当て済み。金額が 0 より大きい', guardExpression: "@row.total_amount > 0" },
  { from: 'confirmed', to: 'shipped', trigger: '配送を指示する', guard: '届け先がある', guardExpression: "@row.shipping_address != null && @row.shipping_address.trim() != ''", processFlowId: 'shipment-dispatch', actionId: 'act-001' },
  { from: 'pending', to: 'shipped', trigger: '配送を指示する', guard: '確認を待たずに出荷する (配送指示は、注文済み・確認済みのどちらからでもできる)。届け先がある', guardExpression: "@row.shipping_address != null && @row.shipping_address.trim() != ''", processFlowId: 'shipment-dispatch', actionId: 'act-001' },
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

/** 入力の値が、作るときに使えない状態 (422) */
export class InvalidOrderStatusCreateStateError extends UnprocessableEntityException {
  constructor(readonly state: string) {
    super({ code: 'INVALID_CREATE_STATE', stateMachine: 'OrderStatus', state, allowed: ORDER_STATUS_CREATABLE, message: createStateMessage(state) });
  }
}

/** 設定の値が、作るときに使えない状態 (500。利用者ではなく設定の誤り) */
export class InvalidOrderStatusCreateStateSettingError extends InternalServerErrorException {
  constructor(readonly state: string) {
    super({ code: 'INVALID_CREATE_STATE_SETTING', stateMachine: 'OrderStatus', state, allowed: ORDER_STATUS_CREATABLE, message: `設定の値が誤っています: ${createStateMessage(state)}` });
  }
}

function createStateMessage(state: string): string {
  const allowed = ORDER_STATUS_CREATABLE.map((s) => ORDER_STATUS_LABELS[s]).join('・');
  return `注文を「${ORDER_STATUS_LABELS[state as OrderStatus] ?? state}」の状態では作れません (作れる状態: ${allowed})`;
}

/** 作るときに使える状態なら、その状態を返す。使えなければ、入力は 422・設定は 500 (#1644) */
export function assertOrderStatusCreatable(value: string, source: 'input' | 'setting' = 'input'): OrderStatus {
  if (isOrderStatus(value) && ORDER_STATUS_CREATABLE.includes(value)) return value;
  throw source === 'setting' ? new InvalidOrderStatusCreateStateSettingError(value) : new InvalidOrderStatusCreateStateError(value);
}

// ───────── 遷移の条件の式 (#1646) ─────────
// 式は設計 (transitions[].guardExpression) のまま、test は `npm run export:state-machine` の ts をそのまま写す (手で書き換えない)。
// 式が 1 つも無い状態遷移でも、ORDER_STATUS_GUARDS は空の {} で作る (store の形をそろえる)。

/**
 * 条件の式が読む値。row は状態の表の行を orderStatusGuardRow でそろえたもの (鍵は物理名・数の列は number)。
 * setting は store が設定の部品から読む (OrderStatus の式は読まない)。identity / inputs は呼び手が渡す
 */
export interface OrderStatusGuardContext {
  row: Readonly<Record<string, unknown>>;
  setting?: Readonly<Record<string, unknown>>;
  identity?: Readonly<Record<string, unknown>>;
  inputs?: Readonly<Record<string, unknown>>;
}

interface OrderStatusGuard {
  expression: string;
  /** 式が読む、状態の表のカラム (物理名) */
  columns: readonly string[];
  /** 条件つき更新の WHERE に読んだ値で入れる列の、ORM の名前 (export の whereColumns[].prismaField。typeorm なら typeormProperty。日時の列は入らない。#1677) */
  where: readonly string[];
  /** 式が読む、行のほかの値 (無ければ判定せずに 500) */
  needs: readonly ('setting' | 'identity' | 'inputs')[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- 式の値の型は設計に無い (式の言葉のまま比べる)
  test: (g: { row: Record<string, any>; setting: Record<string, any>; identity: Record<string, any>; inputs: Record<string, any> }) => unknown;
}

/** 条件の式のある遷移 (キーは `<from>><to>`。同じ元と先の遷移は 1 つだけ = 点検が見る) */
export const ORDER_STATUS_GUARDS: Readonly<Record<string, OrderStatusGuard>> = {
  'pending>confirmed': {
    expression: "@row.total_amount > 0",
    columns: ['total_amount'],
    where: ['total_amount'],
    needs: [],
    test: (g) => g.row.total_amount > 0,
  },
  'confirmed>shipped': {
    expression: "@row.shipping_address != null && @row.shipping_address.trim() != ''",
    columns: ['shipping_address'],
    where: ['shipping_address'],
    needs: [],
    test: (g) => (g.row.shipping_address != null) && (g.row.shipping_address?.trim() !== ""),
  },
  'pending>shipped': {
    expression: "@row.shipping_address != null && @row.shipping_address.trim() != ''",
    columns: ['shipping_address'],
    where: ['shipping_address'],
    needs: [],
    test: (g) => (g.row.shipping_address != null) && (g.row.shipping_address?.trim() !== ""),
  },
};

/** store が状態と一緒に読むカラム (すべての条件の式の columns。物理名) */
export const ORDER_STATUS_GUARD_COLUMNS = ['total_amount', 'shipping_address'] as const;

/**
 * 行を、式に渡す形にそろえる (#1677 の M3)。鍵は物理名、数の列は number (export の rowColumnSpecs[].kind)。
 * 引数は ORM の行 (Prisma のフィールド名 = 物理名。TypeORM ならプロパティ名 totalAmount / shippingAddress から読む)。そろえられない値は RangeError (500)
 */
export function orderStatusGuardRow(row: { total_amount?: unknown; shipping_address?: unknown }): Record<string, unknown> {
  return {
    total_amount: guardNumber(row.total_amount, 'total_amount'),
    shipping_address: row.shipping_address,
  };
}

/**
 * 条件つき更新の WHERE に足す、その遷移の式が読んだ列と読んだ値 (#1677 v2 の 3)。式の無い遷移は {} (式の列の変更で止めない)。
 * row は ORM の行 (そろえる前。鍵は ORM の名前、値は DB の値の形のまま比べる)
 */
export function guardWhere<R extends Record<string, unknown>>(transition: OrderStatusTransition, row: R): Partial<R> {
  const guard = ORDER_STATUS_GUARDS[`${transition.from}>${transition.to}`];
  const out: Partial<R> = {};
  for (const c of guard?.where ?? []) (out as Record<string, unknown>)[c] = row[c];
  return out;
}

/** 条件の式が偽 (409)。状態は変えない */
export class OrderStatusGuardFailedError extends ConflictException {
  constructor(readonly transition: OrderStatusTransition, readonly expression: string) {
    super({
      code: 'TRANSITION_GUARD_FAILED',
      stateMachine: 'OrderStatus',
      from: transition.from,
      to: transition.to,
      guard: transition.guard ?? null,
      guardExpression: expression,
      message: `注文の状態を「${ORDER_STATUS_LABELS[transition.from]}」から「${ORDER_STATUS_LABELS[transition.to]}」には、条件 (${transition.guard ?? expression}) を満たさないので変えられません`,
    });
  }
}

/** 式が読む値を、呼び手が渡していない (500。生成物の呼び方の誤り。偽として扱うと、否定の形の式が通ってしまうので止める) */
export class OrderStatusGuardContextMissingError extends InternalServerErrorException {
  constructor(readonly transition: OrderStatusTransition, readonly missing: string) {
    super({ code: 'GUARD_CONTEXT_MISSING', stateMachine: 'OrderStatus', from: transition.from, to: transition.to, missing, message: `遷移の条件の式が読む @${missing} が渡されていません` });
  }
}

/** 遷移に条件の式があれば判定する。偽なら OrderStatusGuardFailedError (409)。式の無い遷移は何もしない。ctx.row は orderStatusGuardRow でそろえたもの */
export function assertOrderStatusGuard(transition: OrderStatusTransition, ctx: OrderStatusGuardContext): void {
  const guard = ORDER_STATUS_GUARDS[`${transition.from}>${transition.to}`];
  if (!guard) return;
  for (const n of guard.needs) if (ctx[n] === undefined) throw new OrderStatusGuardContextMissingError(transition, n);
  if (!guard.test({ row: { ...ctx.row }, setting: ctx.setting ?? {}, identity: ctx.identity ?? {}, inputs: ctx.inputs ?? {} })) throw new OrderStatusGuardFailedError(transition, guard.expression);
}
