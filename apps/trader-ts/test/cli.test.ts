import { describe, expect, it } from 'vitest';

import { parseCliCommand } from '../src/cli';
import { isBtcFiveMinuteMarket } from '../src/marketFilters';

describe('parseCliCommand', () => {
  it('parses list-markets with btc filter', () => {
    expect(parseCliCommand(['list-markets', '--btc-5m'])).toEqual({
      kind: 'list-markets',
      btc5mOnly: true,
    });
  });

  it('parses watch-market with required market arg', () => {
    expect(parseCliCommand(['watch-market', '--market', 'abc-123'])).toEqual({
      kind: 'watch-market',
      marketId: 'abc-123',
    });
  });

  it('parses market-data defaults', () => {
    expect(parseCliCommand(['market-data'])).toEqual({
      kind: 'market-data',
      marketIds: [],
      btc5mOnly: true,
    });
  });

  it('parses market-data explicit market ids', () => {
    expect(parseCliCommand(['market-data', '--market', 'm1', '--market', 'm2'])).toEqual({
      kind: 'market-data',
      marketIds: ['m1', 'm2'],
      btc5mOnly: false,
    });
  });

  it('parses storage-writer command', () => {
    expect(parseCliCommand(['storage-writer'])).toEqual({
      kind: 'storage-writer',
    });
  });

  it('parses feature-engine command', () => {
    expect(parseCliCommand(['feature-engine'])).toEqual({
      kind: 'feature-engine',
    });
  });

  it('parses paper-trader command', () => {
    expect(parseCliCommand(['paper-trader'])).toEqual({
      kind: 'paper-trader',
    });
  });

  it('parses live-trader command', () => {
    expect(parseCliCommand(['live-trader'])).toEqual({
      kind: 'live-trader',
    });
  });

  it('parses signal-trader command', () => {
    expect(parseCliCommand(['signal-trader'])).toEqual({
      kind: 'signal-trader',
    });
  });

  it('throws on unknown command', () => {
    expect(() => parseCliCommand(['unknown'])).toThrowError(/Unknown command/);
  });
});

describe('isBtcFiveMinuteMarket', () => {
  it('matches btc 5-minute market slugs with explicit duration', () => {
    expect(isBtcFiveMinuteMarket({ slug: 'bitcoin-up-or-down-5-minute' })).toBe(true);
    expect(isBtcFiveMinuteMarket({ slug: 'btc-up-down-5m' })).toBe(true);
  });

  it('rejects btc intraday slugs without explicit 5 minute token', () => {
    expect(isBtcFiveMinuteMarket({ slug: 'btc-up-or-down-mar-6-10-30am-et' })).toBe(false);
    expect(isBtcFiveMinuteMarket({ slug: 'bitcoin-up-down-mar-8-9pm-et' })).toBe(false);
  });

  it('rejects non-btc or long-horizon slugs', () => {
    expect(isBtcFiveMinuteMarket({ slug: 'eth-up-down-5m' })).toBe(false);
    expect(isBtcFiveMinuteMarket({ slug: 'bitcoin-up-down-daily' })).toBe(false);
    expect(isBtcFiveMinuteMarket({ slug: 'bitcoin-weekly-up-or-down-mar-6-10-30am-et' })).toBe(false);
  });
});
