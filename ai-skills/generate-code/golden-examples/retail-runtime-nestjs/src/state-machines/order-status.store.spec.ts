import { ConflictException, NotFoundException } from '@nestjs/common';
import { OrderStatusStore } from './order-status.store';
import { InvalidOrderStatusTransitionError, OrderStatusGuardFailedError } from './order-status.machine';

/** orders の 1 行だけを持つ偽の DB (findUnique / updateMany) */
function fakeDb(status: string | null, opts: { raceTo?: string; raceAddress?: string | null; shippingAddress?: string | null; totalAmount?: unknown } = {}) {
  const row = status === null ? null : {
    status,
    shipping_address: opts.shippingAddress === undefined ? '東京都千代田区1-1' : opts.shippingAddress,
    total_amount: opts.totalAmount === undefined ? '1000.00' : opts.totalAmount, // pg の DECIMAL は文字列で来ることがある (#1677 の M3)
  };
  const db = {
    order: {
      findUnique: jest.fn(async () => (row ? { ...row } : null)),
      updateMany: jest.fn(async ({ where, data }: { where: { status: string; shipping_address?: unknown; total_amount?: unknown }; data: { status: string } }) => {
        if (opts.raceTo && row) row.status = opts.raceTo; // 読んだあとに、別の要求が状態を変えた
        if (opts.raceAddress !== undefined && row) row.shipping_address = opts.raceAddress; // 読んだあとに、式が読む列を変えた
        if (!row || row.status !== where.status || ('shipping_address' in where && row.shipping_address !== where.shipping_address) || ('total_amount' in where && row.total_amount !== where.total_amount)) return { count: 0 };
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
    expect(db.order.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 1n, status: 'confirmed', shipping_address: '東京都千代田区1-1' } }));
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

  it('pg の文字列の DECIMAL も数として比べる (#1677 の M3): 金額 0 の注文は確認できない', async () => {
    await expect(store.transition(1n, 'confirmed', fakeDb('pending', { totalAmount: '0.00' }).db as never)).rejects.toBeInstanceOf(OrderStatusGuardFailedError);
    await expect(store.transition(1n, 'confirmed', fakeDb('pending', { totalAmount: '12.50' }).db as never)).resolves.toMatchObject({ to: 'confirmed' });
  });

  it('読んだあとに式が読む列が変わっていたら 409 (#1677 の 4。届け先を消されたまま出荷しない)', async () => {
    const { db, row } = fakeDb('confirmed', { raceAddress: null });
    const error = await store.transition(1n, 'shipped', db as never).catch((e: unknown) => e);
    expect((error as ConflictException).getResponse()).toMatchObject({ code: 'CONCURRENT_UPDATE' });
    expect(row?.status).toBe('confirmed');
  });

  it('式の無い遷移は、式の列が読んだあとに変わっても止めない (#1677 v2 の 3。WHERE はその遷移の式の列だけ)', async () => {
    const { db, row } = fakeDb('confirmed', { raceAddress: '大阪府' });
    await expect(store.transition(1n, 'cancelled', db as never)).resolves.toMatchObject({ to: 'cancelled' });
    expect(row?.status).toBe('cancelled');
    expect(db.order.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 1n, status: 'confirmed' } }));
  });

  it('assertCanTransition (#1677 の M1): 状態を変えずに、行けるか・条件の式を満たすかだけを確かめる', async () => {
    const ok = fakeDb('confirmed');
    await expect(store.assertCanTransition(1n, 'shipped', ok.db as never)).resolves.toMatchObject({ from: 'confirmed', to: 'shipped' });
    expect(ok.db.order.updateMany).not.toHaveBeenCalled();
    await expect(store.assertCanTransition(1n, 'shipped', fakeDb('confirmed', { shippingAddress: '' }).db as never)).rejects.toBeInstanceOf(OrderStatusGuardFailedError);
    await expect(store.assertCanTransition(1n, 'shipped', fakeDb('delivered').db as never)).rejects.toBeInstanceOf(InvalidOrderStatusTransitionError);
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
