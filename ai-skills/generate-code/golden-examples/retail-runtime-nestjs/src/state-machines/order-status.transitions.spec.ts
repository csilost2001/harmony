import { OrderStatusTransitions } from './order-status.transitions';
import { InvalidOrderStatusTransitionError } from './order-status.machine';

describe('OrderStatusTransitions (遷移として動かす入口)', () => {
  const setup = () => {
    const store = { transition: jest.fn(async (_id: bigint, to: string) => ({ from: 'x', to, trigger: 't' })) };
    const shipmentDispatch = { execute: jest.fn(async () => ({ trackingNumber: 'T-1' })) };
    return { store, shipmentDispatch, transitions: new OrderStatusTransitions(store as never, shipmentDispatch as never) };
  };

  it('処理フローのある遷移は、その処理フローを呼ぶ (状態の更新は処理フローの中)', async () => {
    const { store, shipmentDispatch, transitions } = setup();
    await transitions.perform(5n, 'confirmed', 'shipped', { 'shipment-dispatch': { carrierId: 'yamato' } as never });
    expect(shipmentDispatch.execute).toHaveBeenCalledWith(expect.objectContaining({ orderId: 5, carrierId: 'yamato' }));
    expect(store.transition).not.toHaveBeenCalled();
  });

  it('処理フローの無い遷移は、状態だけを変える', async () => {
    const { store, shipmentDispatch, transitions } = setup();
    await transitions.perform(5n, 'shipped', 'delivered');
    expect(store.transition).toHaveBeenCalledWith(5n, 'delivered');
    expect(shipmentDispatch.execute).not.toHaveBeenCalled();
  });

  it('行けない遷移は、処理フローを呼ばずに 409', async () => {
    const { store, shipmentDispatch, transitions } = setup();
    await expect(transitions.perform(5n, 'delivered', 'shipped', { 'shipment-dispatch': { carrierId: 'yamato' } as never })).rejects.toBeInstanceOf(InvalidOrderStatusTransitionError);
    expect(shipmentDispatch.execute).not.toHaveBeenCalled();
    expect(store.transition).not.toHaveBeenCalled();
  });
});
