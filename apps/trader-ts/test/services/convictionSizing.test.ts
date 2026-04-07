import { describe, expect, it } from 'vitest';

import { computeConvictionSizing } from '../../src/services/convictionSizing';

describe('computeConvictionSizing', () => {
  it('returns max notional when disabled', () => {
    const result = computeConvictionSizing(0.2, {
      minNotionalUsd: 5,
      maxNotionalUsd: 10,
      edgeLow: 0.05,
      edgeHigh: 0.15,
      enabled: false,
    });

    expect(result.targetNotionalUsd).toBe(10);
    expect(result.convictionScore).toBe(1);
  });

  it('returns min notional at low edge', () => {
    const result = computeConvictionSizing(0.05, {
      minNotionalUsd: 5,
      maxNotionalUsd: 10,
      edgeLow: 0.05,
      edgeHigh: 0.15,
      enabled: true,
    });

    expect(result.targetNotionalUsd).toBe(5);
    expect(result.convictionScore).toBe(0);
  });

  it('reaches two-thirds sizing at 50% conviction because full size is at 75%', () => {
    const result = computeConvictionSizing(0.1, {
      minNotionalUsd: 5,
      maxNotionalUsd: 10,
      edgeLow: 0.05,
      edgeHigh: 0.15,
      enabled: true,
    });

    expect(result.targetNotionalUsd).toBeCloseTo(8.3333333, 5);
    expect(result.convictionScore).toBeCloseTo(0.5, 5);
  });

  it('hits full notional at 75% conviction score', () => {
    const result = computeConvictionSizing(0.125, {
      minNotionalUsd: 5,
      maxNotionalUsd: 20,
      edgeLow: 0.05,
      edgeHigh: 0.15,
      enabled: true,
    });

    expect(result.targetNotionalUsd).toBe(20);
    expect(result.convictionScore).toBeCloseTo(0.75, 5);
  });

  it('caps at max notional for very high edge', () => {
    const result = computeConvictionSizing(0.8, {
      minNotionalUsd: 5,
      maxNotionalUsd: 10,
      edgeLow: 0.05,
      edgeHigh: 0.15,
      enabled: true,
    });

    expect(result.targetNotionalUsd).toBe(10);
    expect(result.convictionScore).toBe(1);
  });
});
