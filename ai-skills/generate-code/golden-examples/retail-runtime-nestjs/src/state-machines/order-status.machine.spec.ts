import { HttpStatus } from '@nestjs/common';
import {
  ORDER_STATUSES, ORDER_STATUS_FINAL, ORDER_STATUS_TRANSITIONS,
  assertOrderStatusTransition, InvalidOrderStatusTransitionError, orderStatusTransitionsFrom,
  ORDER_STATUS_CREATABLE, ORDER_STATUS_INITIAL, assertOrderStatusCreatable,
  ORDER_STATUS_GUARDS, ORDER_STATUS_GUARD_COLUMNS, assertOrderStatusGuard, findOrderStatusTransition, OrderStatusGuardFailedError, orderStatusGuardRow,
} from './order-status.machine';

describe('状態遷移 OrderStatus の表', () => {
  it.each(ORDER_STATUS_TRANSITIONS.map((t) => [t.from, t.to] as const))('%s → %s は行ける', (from, to) => {
    expect(assertOrderStatusTransition(from, to)).toMatchObject({ from, to });
  });

  it.each([
    ['delivered', 'shipped'],
    ['cancelled', 'pending'],
    ['shipped', 'cancelled'],
    ['confirmed', 'pending'],
    ['pending', 'delivered'],
  ])('%s → %s は弾く (409)', (from, to) => {
    let error: unknown;
    try { assertOrderStatusTransition(from, to); } catch (e) { error = e; }
    expect(error).toBeInstanceOf(InvalidOrderStatusTransitionError);
    expect((error as InvalidOrderStatusTransitionError).getStatus()).toBe(HttpStatus.CONFLICT);
  });

  it('知らない状態は弾く', () => {
    expect(() => assertOrderStatusTransition('pending', 'lost')).toThrow(InvalidOrderStatusTransitionError);
    expect(() => assertOrderStatusTransition('unknown', 'shipped')).toThrow(InvalidOrderStatusTransitionError);
  });

  it('終わりの状態からは、どこにも行けない', () => {
    for (const s of ORDER_STATUS_FINAL) expect(orderStatusTransitionsFrom(s)).toEqual([]);
  });

  it('遷移の表には、状態の一覧にある状態だけが出る', () => {
    for (const t of ORDER_STATUS_TRANSITIONS) {
      expect(ORDER_STATUSES).toContain(t.from);
      expect(ORDER_STATUSES).toContain(t.to);
    }
  });
});

describe('作るときに使える状態 (#1644)', () => {
  it('先頭は最初の状態で、作るときに使える状態は通る', () => {
    expect(ORDER_STATUS_CREATABLE[0]).toBe(ORDER_STATUS_INITIAL);
    for (const s of ORDER_STATUS_CREATABLE) expect(assertOrderStatusCreatable(s)).toBe(s);
  });

  it('使えない状態は、入力なら 422・設定なら 500 で弾く', () => {
    const statusOf = (fn: () => unknown) => { try { fn(); } catch (e) { return (e as { getStatus(): number }).getStatus(); } return undefined; };
    expect(statusOf(() => assertOrderStatusCreatable('shipped'))).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
    expect(statusOf(() => assertOrderStatusCreatable('shipped', 'setting'))).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
    expect(statusOf(() => assertOrderStatusCreatable('unknown'))).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
  });
});

describe('遷移の条件の式 (#1646)', () => {
  const shipped = findOrderStatusTransition('confirmed', 'shipped')!;

  it('式のある遷移は、表の guardExpression と同じ式を持ち、store が読むカラムを並べる', () => {
    for (const t of ORDER_STATUS_TRANSITIONS) {
      expect(ORDER_STATUS_GUARDS[`${t.from}>${t.to}`]?.expression).toBe(t.guardExpression);
    }
    for (const g of Object.values(ORDER_STATUS_GUARDS)) for (const c of g.columns) expect(ORDER_STATUS_GUARD_COLUMNS).toContain(c);
  });

  it('真なら通り、偽なら 409 TRANSITION_GUARD_FAILED', () => {
    expect(() => assertOrderStatusGuard(shipped, { row: orderStatusGuardRow({ shipping_address: '東京都' }) })).not.toThrow();
    for (const v of [null, '', '  ']) {
      let error: unknown;
      try { assertOrderStatusGuard(shipped, { row: { shipping_address: v } }); } catch (e) { error = e; }
      expect(error).toBeInstanceOf(OrderStatusGuardFailedError);
      expect((error as OrderStatusGuardFailedError).getStatus()).toBe(HttpStatus.CONFLICT);
    }
  });

  it('行は物理名の鍵・数の列は number にそろえてから式に渡す (#1677 の M3)', () => {
    const confirm = findOrderStatusTransition('pending', 'confirmed')!;
    expect(orderStatusGuardRow({ total_amount: '1000.00', shipping_address: 'x' })).toEqual({ total_amount: 1000, shipping_address: 'x' });
    expect(orderStatusGuardRow({ total_amount: { toNumber: () => 3.5 } }).total_amount).toBe(3.5);
    expect(() => assertOrderStatusGuard(confirm, { row: orderStatusGuardRow({ total_amount: '0' }) })).toThrow(OrderStatusGuardFailedError);
    expect(() => assertOrderStatusGuard(confirm, { row: orderStatusGuardRow({ total_amount: '1' }) })).not.toThrow();
    expect(() => orderStatusGuardRow({ total_amount: 'abc' })).toThrow(RangeError);
  });

  it('式の無い遷移は判定しない', () => {
    expect(() => assertOrderStatusGuard(findOrderStatusTransition('pending', 'cancelled')!, { row: {} })).not.toThrow();
  });
});
