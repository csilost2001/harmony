import { ConflictException } from '@nestjs/common';
import { CardStateUpdateService } from './card-state-update.service';

/** SELECT が返す行と、他の SET の UPDATE が返す件数を決める偽の DB */
function setup(rows: object[], count = rows.length) {
  const tx = { $queryRaw: jest.fn(async () => rows), $executeRaw: jest.fn(async () => count) };
  const prisma = { $transaction: jest.fn(async (fn: (t: typeof tx) => Promise<void>) => fn(tx)) };
  const store = { transition: jest.fn(async () => ({})) };
  return { tx, prisma, store, service: new CardStateUpdateService(prisma as never, store as never) };
}

describe('状態のカラムを他の SET と一緒に変える UPDATE の写し方', () => {
  it('他の SET を更新してから、版を二重に上げずに store を通す', async () => {
    const { tx, store, service } = setup([{ id: 1n, state: 'Working', to_state: 'Stopped' }]);
    await service.requeue(1n, 3);
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.$executeRaw.mock.invocationCallOrder[0]);
    expect(store.transition).toHaveBeenCalledWith(1n, 'Stopped', tx, { bumpVersion: false });
  });

  it('状態の条件に合う行が無ければ、store を呼ばない (409 にしない)', async () => {
    const { store, service } = setup([]);
    await expect(service.requeue(1n, 3)).resolves.toBeUndefined();
    expect(store.transition).not.toHaveBeenCalled();
  });

  it('to が今の状態と同じなら、store を呼ばない', async () => {
    const { tx, store, service } = setup([{ id: 1n, state: 'Ready' }]);
    await service.move(1n, 'Ready', 3);
    expect(tx.$executeRaw).toHaveBeenCalled();
    expect(store.transition).not.toHaveBeenCalled();
  });

  it('版が違えば (0 行) CARD_CONFLICT で、store を呼ばない', async () => {
    const { store, service } = setup([]);
    await expect(service.move(1n, 'Working', 2)).rejects.toMatchObject({ response: { code: 'CARD_CONFLICT' } });
    expect(store.transition).not.toHaveBeenCalled();
  });

  it('読んだ行数と更新の件数が違えば 409', async () => {
    const { store, service } = setup([], 1);
    await expect(service.requeue(1n, 3)).rejects.toBeInstanceOf(ConflictException);
    expect(store.transition).not.toHaveBeenCalled();
  });
});
