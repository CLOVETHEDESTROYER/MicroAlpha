import { describe, expect, it } from 'vitest';

import { computeFeatureVector, pruneMidHistory, type MidpointSample } from '../../src/features/compute';

describe('computeFeatureVector', () => {
  it('computes baseline features from top-of-book', () => {
    const now = new Date('2026-03-06T15:00:30.000Z');
    const history: MidpointSample[] = [
      { timestampMs: new Date('2026-03-06T15:00:00.000Z').getTime(), mid: 0.49 },
      { timestampMs: new Date('2026-03-06T15:00:10.000Z').getTime(), mid: 0.50 },
      { timestampMs: new Date('2026-03-06T15:00:20.000Z').getTime(), mid: 0.52 },
      { timestampMs: new Date('2026-03-06T15:00:30.000Z').getTime(), mid: 0.53 },
    ];

    const vector = computeFeatureVector({
      marketId: 'm1',
      now,
      expiryTs: '2026-03-06T15:05:00.000Z',
      orderbook: {
        timestamp: now.toISOString(),
        marketId: 'm1',
        bestBid: 0.52,
        bestAsk: 0.54,
        bidSize: 90,
        askSize: 60,
      },
      midHistory: history,
      liqDepthTarget: 200,
    });

    expect(vector.yes_mid).toBe(0.53);
    expect(vector.yes_spread).toBeCloseTo(0.02, 10);
    expect(vector.imbalance_top5).toBeCloseTo(0.2, 10);
    expect(vector.momentum_30s).toBeCloseTo(0.04, 10);
    expect(vector.time_to_expiry).toBe(270);
    expect(vector.liq_score).toBeCloseTo(0.75, 10);
    expect(vector.rv_60s).toBeGreaterThan(0);
  });

  it('prunes midpoint history to a 120-second window', () => {
    const nowMs = new Date('2026-03-06T15:05:00.000Z').getTime();
    const pruned = pruneMidHistory(
      [
        { timestampMs: nowMs - 180_000, mid: 0.4 },
        { timestampMs: nowMs - 100_000, mid: 0.5 },
      ],
      nowMs,
    );

    expect(pruned).toEqual([{ timestampMs: nowMs - 100_000, mid: 0.5 }]);
  });
});
