import { ConflictException } from '@nestjs/common';
import { CardStateStore } from './card-state.store';
import { InvalidCardStateTransitionError } from './card-state.machine';

/** card の 1 行だけを持つ偽の DB。version の increment も写す */
function fakeDb(state: string, opts: { raceTo?: string } = {}) {
  const row = { state, version: 3 };
  const db = {
    card: {
      findUnique: jest.fn(async () => ({ state: row.state })),
      updateMany: jest.fn(async ({ where, data }: { where: { state: string }; data: { state: string; version?: { increment: number } } }) => {
        if (opts.raceTo) row.state = opts.raceTo;
        if (row.state !== where.state) return { count: 0 };
        row.state = data.state;
        row.version += data.version?.increment ?? 0;
        return { count: 1 };
      }),
    },
  };
  return { db, row };
}

describe('CardStateStore (版を持つ表の状態を変える入口)', () => {
  const store = new CardStateStore({} as never);

  it('状態を変えると、版も 1 上がる', async () => {
    const { db, row } = fakeDb('Working');
    await store.transition(1n, 'Stopped', db as never);
    expect(row).toEqual({ state: 'Stopped', version: 4 });
  });

  it('bumpVersion: false なら版は上げない (呼ぶ側の SQL がもう上げている)', async () => {
    const { db, row } = fakeDb('Working');
    await store.transition(1n, 'Stopped', db as never, { bumpVersion: false });
    expect(row).toEqual({ state: 'Stopped', version: 3 });
  });

  it('行けない遷移は、状態も版も変えずに 409', async () => {
    const { db, row } = fakeDb('Done');
    await expect(store.transition(1n, 'Ready', db as never)).rejects.toBeInstanceOf(InvalidCardStateTransitionError);
    expect(db.card.updateMany).not.toHaveBeenCalled();
    expect(row).toEqual({ state: 'Done', version: 3 });
  });

  it('読んでから書くまでに状態が変わっていたら 409 (版も上げない)', async () => {
    const { db, row } = fakeDb('Working', { raceTo: 'Reviewing' });
    await expect(store.transition(1n, 'Stopped', db as never)).rejects.toBeInstanceOf(ConflictException);
    expect(row).toEqual({ state: 'Reviewing', version: 3 });
  });
});
