import { describe, expect, it } from 'vitest';

import { assertLiveTradingAllowed, resolveTradingMode } from '../src/index';

describe('resolveTradingMode', () => {
  it('defaults to paper mode', () => {
    expect(resolveTradingMode(undefined)).toBe('paper');
    expect(resolveTradingMode('unknown')).toBe('paper');
  });

  it('returns live only when explicitly set', () => {
    expect(resolveTradingMode('live')).toBe('live');
  });
});

describe('assertLiveTradingAllowed', () => {
  it('throws when live mode is requested without explicit flag', () => {
    expect(() => assertLiveTradingAllowed('live', false)).toThrowError(/LIVE_TRADING=true/);
  });

  it('allows live mode when explicit flag is enabled', () => {
    expect(() => assertLiveTradingAllowed('live', true)).not.toThrow();
  });
});
