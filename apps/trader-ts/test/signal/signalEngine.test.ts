import { describe, expect, it } from 'vitest';

import type { ModelArtifact } from '../../src/signal/artifactLoader';
import { computeProbability, evaluateSignal, type FeatureSnapshot } from '../../src/signal/signalEngine';

const artifact: ModelArtifact = {
  model_type: 'logreg',
  features: [
    'yes_mid',
    'yes_spread',
    'imbalance_top5',
    'momentum_30s',
    'rv_60s',
    'time_to_expiry',
    'liq_score',
  ],
  coef: [-0.5, -2.0, 0.9, 1.2, -1.0, -0.001, 0.8],
  intercept: 0.1,
  thresholds: {
    min_edge: 0.05,
    min_liq_score: 0.7,
  },
  version: 'test',
};

const baseFeature: FeatureSnapshot = {
  timestamp: '2026-03-06T12:00:00.000Z',
  marketId: 'mkt-1',
  yes_mid: 0.5,
  yes_spread: 0.02,
  imbalance_top5: 0.8,
  momentum_30s: 0.1,
  rv_60s: 0.02,
  time_to_expiry: 120,
  liq_score: 0.95,
};

describe('signalEngine', () => {
  it('computes bounded probabilities', () => {
    const probability = computeProbability(artifact, baseFeature);
    expect(probability).toBeGreaterThan(0);
    expect(probability).toBeLessThan(1);
  });

  it('returns buy_yes when edge is above threshold', () => {
    const result = evaluateSignal(artifact, baseFeature, { maxSpread: 0.05 });
    expect(result.action).toBe('buy_yes');
    expect(result.reason).toBe('edge_positive');
    expect(result.thresholds.minRequiredEdge).toBeGreaterThanOrEqual(result.thresholds.minEdge);
  });

  it('holds when liquidity is below threshold', () => {
    const result = evaluateSignal(
      artifact,
      {
        ...baseFeature,
        liq_score: 0.2,
      },
      { maxSpread: 0.05 },
    );

    expect(result.action).toBe('hold');
    expect(result.reason).toBe('liq_below_threshold');
  });

  it('holds when spread is above limit', () => {
    const result = evaluateSignal(
      artifact,
      {
        ...baseFeature,
        yes_spread: 0.15,
      },
      { maxSpread: 0.05 },
    );

    expect(result.action).toBe('hold');
    expect(result.reason).toBe('spread_above_limit');
  });

  it('holds when edge does not clear cost floor', () => {
    const neutralArtifact: ModelArtifact = {
      ...artifact,
      coef: artifact.features.map(() => 0),
      intercept: 0,
    };

    const result = evaluateSignal(
      neutralArtifact,
      {
        ...baseFeature,
        yes_mid: 0.52,
        yes_spread: 0.03,
      },
      {
        maxSpread: 0.05,
        minEdgeOverride: 0.01,
        feeRate: 0.01,
        slippageBps: 30,
        enforceCostFloor: true,
      },
    );

    expect(result.action).toBe('hold');
    expect(result.reason).toBe('edge_below_cost_floor');
    expect(result.thresholds.minRequiredEdge).toBeGreaterThan(result.thresholds.minEdge);
    expect(result.thresholds.costFloor).toBeGreaterThan(0);
  });

  it('holds when strict EV buffer raises required edge', () => {
    const neutralArtifact: ModelArtifact = {
      ...artifact,
      coef: artifact.features.map(() => 0),
      intercept: 0,
    };

    const result = evaluateSignal(
      neutralArtifact,
      {
        ...baseFeature,
        yes_mid: 0.49,
        yes_spread: 0.01,
      },
      {
        maxSpread: 0.05,
        minEdgeOverride: 0.005,
        enforceCostFloor: true,
        costFloorMultiplier: 2,
        minExpectedEdgeBuffer: 0.01,
      },
    );

    expect(result.action).toBe('hold');
    expect(result.reason).toBe('edge_below_cost_floor');
    expect(result.thresholds.minRequiredEdge).toBeGreaterThanOrEqual(0.02);
  });

  it('holds when side-specific edge multiplier requires stronger edge', () => {
    const neutralArtifact: ModelArtifact = {
      ...artifact,
      coef: artifact.features.map(() => 0),
      intercept: 0,
    };

    const result = evaluateSignal(
      neutralArtifact,
      {
        ...baseFeature,
        yes_mid: 0.53,
        yes_spread: 0.01,
      },
      {
        maxSpread: 0.05,
        minEdgeOverride: 0.02,
        buyNoEdgeMultiplier: 2,
      },
    );

    expect(result.action).toBe('hold');
    expect(result.reason).toBe('edge_below_side_threshold');
    expect(result.thresholds.sideMinRequiredEdge).toBeGreaterThan(result.thresholds.minRequiredEdge);
  });

  it('holds buy_no when absolute edge is below side clamp', () => {
    const neutralArtifact: ModelArtifact = {
      ...artifact,
      coef: artifact.features.map(() => 0),
      intercept: 0,
    };

    const result = evaluateSignal(
      neutralArtifact,
      {
        ...baseFeature,
        yes_mid: 0.53,
        yes_spread: 0.01,
      },
      {
        maxSpread: 0.05,
        minEdgeOverride: 0.02,
        buyNoEdgeMultiplier: 1,
        buyNoMinAbsEdge: 0.05,
      },
    );

    expect(result.action).toBe('hold');
    expect(result.reason).toBe('edge_below_side_threshold');
    expect(result.thresholds.sideMinRequiredEdge).toBeGreaterThanOrEqual(0.05);
  });

  it('holds extreme contrarian signal near market boundary', () => {
    const neutralArtifact: ModelArtifact = {
      ...artifact,
      coef: artifact.features.map(() => 0),
      intercept: 0,
    };

    const result = evaluateSignal(
      neutralArtifact,
      {
        ...baseFeature,
        yes_mid: 0.1,
        yes_spread: 0.01,
      },
      {
        maxSpread: 0.05,
        minEdgeOverride: 0.02,
        extremeContrarianMidThreshold: 0.2,
      },
    );

    expect(result.action).toBe('hold');
    expect(result.reason).toBe('extreme_contrarian');
  });
});
