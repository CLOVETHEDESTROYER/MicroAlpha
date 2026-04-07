import { describe, expect, it } from 'vitest';

import { __internal } from '../src/polymarketAdapter';

describe('polymarket adapter parsing helpers', () => {
  it('parses token arrays from JSON-encoded fields', () => {
    const result = __internal.parseOutcomeTokenMap({
      outcomes: '["Yes", "No"]',
      clobTokenIds: '["yes-token", "no-token"]',
    });

    expect(result.yesToken).toBe('yes-token');
    expect(result.noToken).toBe('no-token');
  });

  it('normalizes a Gamma market into core market shape', () => {
    const market = __internal.toResolvedMarket({
      id: '123',
      conditionId: 'condition-1',
      slug: 'btc-up-or-down-mar-6-10-30am-et',
      endDate: '2026-03-06T17:35:00Z',
      outcomes: ['Up', 'Down'],
      clobTokenIds: ['token-up', 'token-down'],
      tags: [{ slug: 'bitcoin' }],
    });

    expect(market?.market.id).toBe('condition-1');
    expect(market?.market.yesToken).toBe('token-up');
    expect(market?.market.noToken).toBe('token-down');
    expect(market?.tags).toEqual(['bitcoin']);
  });

  it('converts orderbook levels from tuple and object shapes', () => {
    const levels = __internal.toOrderbookLevels([
      ['0.52', '150'],
      { price: '0.53', size: '75' },
      { p: '0.54', s: '20' },
    ]);

    expect(levels).toEqual([
      { price: 0.52, size: 150 },
      { price: 0.53, size: 75 },
      { price: 0.54, size: 20 },
    ]);
  });

  it('builds market websocket endpoint from base websocket URL', () => {
    expect(__internal.marketStreamUrl('wss://ws-subscriptions-clob.polymarket.com/ws')).toBe(
      'wss://ws-subscriptions-clob.polymarket.com/ws/market',
    );
  });

  it('normalizes websocket timestamps into UTC ISO strings', () => {
    expect(__internal.normalizeEventTimestamp(1772940900)).toBe('2026-03-08T03:35:00.000Z');
    expect(__internal.normalizeEventTimestamp('1772940900000')).toBe('2026-03-08T03:35:00.000Z');
  });
});
