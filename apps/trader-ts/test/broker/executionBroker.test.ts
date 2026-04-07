import { describe, expect, it, vi } from 'vitest';

import type { OpenOrder, Position, VenueAdapter } from '@microalpha/core';

import { ExecutionBroker } from '../../src/broker/executionBroker';

const buildAdapter = () => {
  const placeOrder = vi.fn<
    (order: {
      marketId: string;
      outcome: 'yes' | 'no';
      side: 'buy' | 'sell';
      price: number;
      size: number;
      clientOrderId?: string;
    }) => Promise<OpenOrder>
  >();

  const cancelOrder = vi.fn<(orderId: string) => Promise<void>>();
  const getOpenOrders = vi.fn<() => Promise<OpenOrder[]>>();
  const getPositions = vi.fn<() => Promise<Position[]>>();

  const adapter: VenueAdapter = {
    listMarkets: vi.fn(async () => []),
    subscribeOrderbook: vi.fn(async () => async () => {}),
    subscribeTrades: vi.fn(async () => async () => {}),
    placeOrder,
    cancelOrder,
    getOpenOrders,
    getPositions,
  };

  return { adapter, placeOrder, cancelOrder, getOpenOrders, getPositions };
};

describe('ExecutionBroker', () => {
  it('maps buy_no to no-outcome buy order', async () => {
    const { adapter, placeOrder } = buildAdapter();

    placeOrder.mockResolvedValue({
      id: 'o-1',
      marketId: 'm1',
      side: 'buy',
      price: 0.5,
      size: 10,
      status: 'open',
      createdAt: new Date().toISOString(),
    });

    const broker = new ExecutionBroker(adapter, {
      tradeSize: 10,
      slippageBps: 0,
      staleOrderTimeoutSeconds: 20,
      reconcileIntervalSeconds: 10,
    });

    const result = await broker.executeSignalTrade({
      marketId: 'm1',
      action: 'buy_no',
      yesMid: 0.6,
      spread: 0.04,
      timestamp: new Date().toISOString(),
    });

    expect(result.executed).toBe(true);
    expect(placeOrder).toHaveBeenCalledTimes(1);
    expect(placeOrder.mock.calls[0]?.[0].outcome).toBe('no');
    expect(placeOrder.mock.calls[0]?.[0].side).toBe('buy');
  });

  it('cancels stale tracked orders', async () => {
    const { adapter, placeOrder, cancelOrder } = buildAdapter();

    const createdAt = '2026-03-06T10:00:00.000Z';

    placeOrder.mockResolvedValue({
      id: 'o-1',
      marketId: 'm1',
      side: 'buy',
      price: 0.5,
      size: 10,
      status: 'open',
      createdAt,
    });

    cancelOrder.mockResolvedValue();

    const broker = new ExecutionBroker(adapter, {
      tradeSize: 10,
      slippageBps: 0,
      staleOrderTimeoutSeconds: 10,
      reconcileIntervalSeconds: 10,
    });

    await broker.executeSignalTrade({
      marketId: 'm1',
      action: 'buy_yes',
      yesMid: 0.5,
      spread: 0.02,
      timestamp: createdAt,
    });

    const cancelled = await broker.cancelStaleOrders(Date.parse('2026-03-06T10:00:15.000Z'));

    expect(cancelled).toBe(1);
    expect(cancelOrder).toHaveBeenCalledWith('o-1');
  });

  it('reconciles open orders and positions', async () => {
    const { adapter, getOpenOrders, getPositions } = buildAdapter();

    getOpenOrders.mockResolvedValue([
      {
        id: 'o-1',
        marketId: 'm1',
        side: 'buy',
        price: 0.5,
        size: 10,
        status: 'open',
        createdAt: new Date().toISOString(),
      },
    ]);

    getPositions.mockResolvedValue([
      {
        marketId: 'm1',
        yesSize: 10,
        noSize: 0,
        avgEntryPrice: 0.5,
        unrealizedPnl: 0,
      },
    ]);

    const broker = new ExecutionBroker(adapter, {
      tradeSize: 10,
      slippageBps: 0,
      staleOrderTimeoutSeconds: 20,
      reconcileIntervalSeconds: 0,
    });

    await broker.reconcile(Date.now());

    expect(broker.getOpenOrders()).toHaveLength(1);
    expect(broker.getPositions()).toHaveLength(1);
  });
});
