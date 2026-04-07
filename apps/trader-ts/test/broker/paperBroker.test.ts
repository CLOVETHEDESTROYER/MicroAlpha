import { describe, expect, it } from 'vitest';

import { PaperBroker } from '../../src/broker/paperBroker';

describe('PaperBroker', () => {
  it('fills trade and updates metrics', () => {
    const broker = new PaperBroker({
      initialCapital: 10_000,
      tradeSize: 10,
      slippageBps: 0,
      maxPositionPctPerMarket: 0.1,
      maxTotalExposurePct: 0.2,
    });

    const execution = broker.executeTrade({
      marketId: 'm1',
      side: 'buy_yes',
      yesMid: 0.5,
      spread: 0.02,
      timestamp: '2026-03-06T12:00:00.000Z',
    });

    expect(execution.executed).toBe(true);
    expect(execution.reason).toBe('filled');

    broker.applyMark('m1', 0.6);
    const metrics = broker.getMetrics();

    expect(metrics.tradesExecuted).toBe(1);
    expect(metrics.unrealizedPnl).toBeGreaterThan(0);
    expect(metrics.openPositions).toBe(1);
  });

  it('supports overriding size per trade', () => {
    const broker = new PaperBroker({
      initialCapital: 10_000,
      tradeSize: 1,
      slippageBps: 0,
      maxPositionPctPerMarket: 0.2,
      maxTotalExposurePct: 0.4,
    });

    const execution = broker.executeTrade({
      marketId: 'm1',
      side: 'buy_yes',
      yesMid: 0.5,
      spread: 0,
      timestamp: '2026-03-06T12:00:00.000Z',
      size: 12,
    });

    expect(execution.executed).toBe(true);
    expect(execution.size).toBe(12);

    const positions = broker.getPositions();
    expect(positions[0]?.yesQty).toBeCloseTo(12, 8);
  });

  it('blocks trade when exposure limit is exceeded', () => {
    const broker = new PaperBroker({
      initialCapital: 100,
      tradeSize: 50,
      slippageBps: 0,
      maxPositionPctPerMarket: 0.1,
      maxTotalExposurePct: 0.2,
    });

    const execution = broker.executeTrade({
      marketId: 'm1',
      side: 'buy_yes',
      yesMid: 0.5,
      spread: 0.02,
      timestamp: '2026-03-06T12:00:00.000Z',
    });

    expect(execution.executed).toBe(false);
    expect(execution.reason).toBe('market_exposure_limit');
  });

  it('settles market and realizes pnl', () => {
    const broker = new PaperBroker({
      initialCapital: 10_000,
      tradeSize: 10,
      slippageBps: 0,
      maxPositionPctPerMarket: 0.2,
      maxTotalExposurePct: 0.4,
    });

    const buyYes = broker.executeTrade({
      marketId: 'm1',
      side: 'buy_yes',
      yesMid: 0.4,
      spread: 0,
      timestamp: '2026-03-06T12:00:00.000Z',
    });

    expect(buyYes.executed).toBe(true);

    const settlement = broker.settleMarket('m1', 'yes', '2026-03-06T12:05:00.000Z');

    expect(settlement.settled).toBe(true);
    expect(settlement.pnl).toBeCloseTo(6, 6);

    const metrics = broker.getMetrics();
    expect(metrics.realizedPnl).toBeCloseTo(6, 6);
    expect(metrics.openPositions).toBe(0);
  });
});