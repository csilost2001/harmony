import { HttpStatus } from '@nestjs/common';
import {
  ORDER_STATUSES, ORDER_STATUS_FINAL, ORDER_STATUS_TRANSITIONS,
  assertOrderStatusTransition, InvalidOrderStatusTransitionError, orderStatusTransitionsFrom,
  ORDER_STATUS_CREATABLE, ORDER_STATUS_INITIAL, assertOrderStatusCreatable,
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
