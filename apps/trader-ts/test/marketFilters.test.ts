import { describe, expect, it } from 'vitest';

import { isBtcFiveMinuteMarket, isLikelyFiveMinuteMarket } from '../src/marketFilters';

describe('marketFilters', () => {
  it('matches explicit 5 minute markets', () => {
    expect(isBtcFiveMinuteMarket({ slug: 'btc-updown-5m-1772940900' })).toBe(true);
    expect(isLikelyFiveMinuteMarket({ slug: 'bitcoin-up-or-down-5-minute-cycle' })).toBe(true);
  });

  it('does not match 15 minute markets', () => {
    expect(isBtcFiveMinuteMarket({ slug: 'btc-updown-15m-1772940900' })).toBe(false);
    expect(isLikelyFiveMinuteMarket({ slug: 'eth-updown-15m-1772940900' })).toBe(false);
  });
});
