import { ConflictException, NotFoundException } from '@nestjs/common';
import { OrderStatusStore } from './order-status.store';
import { InvalidOrderStatusTransitionError, OrderStatusGuardFailedError } from './order-status.machine';

/** orders の 1 行だけを持つ偽の DB (findUnique / updateMany) */
function fakeDb(status: string | null, opts: { raceTo?: string; shippingAddress?: string | null } = {}) {
  const row = status === null ? null : { status, shipping_address: opts.shippingAddress === undefined ? '東京都千代田区1-1' : opts.shippingAddress };
  const db = {
    order: {
      findUnique: jest.fn(async () => (row ? { status: row.status, shipping_address: row.shipping_address } : null)),
      updateMany: jest.fn(async ({ where, data }: { where: { status: string }; data: { status: string } }) => {
        if (opts.raceTo && row) row.status = opts.raceTo; // 読んだあとに、別の要求が状態を変えた
        if (!row || row.status !== where.status) return { count: 0 };
        row.status = data.status;
        return { count: 1 };
      }),
    },
  };
  return { db, row };
}

describe('OrderStatusStore (注文の状態を変える、ただ 1 つの入口)', () => {
  const store = new OrderStatusStore({} as never);

  it('行ける遷移なら、条件つきで更新する', async () => {
    const { db, row } = fakeDb('confirmed');
    await expect(store.transition(1n, 'shipped', db as never)).resolves.toMatchObject({ from: 'confirmed', to: 'shipped' });
    expect(row?.status).toBe('shipped');
    expect(db.order.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 1n, status: 'confirmed' } }));
  });

  it('行けない遷移は、更新せずに 409', async () => {
    const { db, row } = fakeDb('delivered');
    await expect(store.transition(1n, 'shipped', db as never)).rejects.toBeInstanceOf(InvalidOrderStatusTransitionError);
    expect(db.order.updateMany).not.toHaveBeenCalled();
    expect(row?.status).toBe('delivered');
  });

  it.each([[null], ['   ']])('条件の式 (#1646) が偽なら、更新せずに 409 (届け先 %p)', async (shippingAddress) => {
    const { db, row } = fakeDb('confirmed', { shippingAddress });
    const error = await store.transition(1n, 'shipped', db as never).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OrderStatusGuardFailedError);
    expect((error as OrderStatusGuardFailedError).getResponse()).toMatchObject({ code: 'TRANSITION_GUARD_FAILED', from: 'confirmed', to: 'shipped' });
    expect(db.order.updateMany).not.toHaveBeenCalled();
    expect(row?.status).toBe('confirmed');
  });

  it('条件の式の無い遷移は、式のカラムに関わらず通る', async () => {
    const { db, row } = fakeDb('pending', { shippingAddress: null });
    await store.transition(1n, 'cancelled', db as never);
    expect(row?.status).toBe('cancelled');
  });

  it('注文が無ければ 404', async () => {
    const { db } = fakeDb(null);
    await expect(store.transition(9n, 'shipped', db as never)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('読んでから書くまでに状態が変わっていたら 409 (上書きしない)', async () => {
    const { db, row } = fakeDb('pending', { raceTo: 'cancelled' });
    await expect(store.transition(1n, 'confirmed', db as never)).rejects.toBeInstanceOf(ConflictException);
    expect(row?.status).toBe('cancelled');
  });
});
