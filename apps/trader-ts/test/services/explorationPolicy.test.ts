import { describe, expect, it } from 'vitest';

import {
  computeExplorationDecision,
  parseExplorationReasonSet,
} from '../../src/services/explorationPolicy';
import type { SignalResult } from '../../src/signal/signalEngine';

const makeHoldSignal = (overrides: Partial<SignalResult> = {}): SignalResult => ({
  marketId: '0xabc',
  timestamp: '2026-03-12T00:00:00.000Z',
  pUp: 0.52,
  edge: 0.044,
  action: 'hold',
  reason: 'edge_below_side_threshold',
  thresholds: {
    minEdge: 0.04,
    minLiqScore: 0.7,
    maxSpread: 0.02,
    minRequiredEdge: 0.043,
    sideMinRequiredEdge: 0.05,
    sideEdgeMultiplier: 1.2,
  },
  ...overrides,
});

describe('parseExplorationReasonSet', () => {
  it('returns defaults when unset', () => {
    const reasons = parseExplorationReasonSet(undefined);
    expect(reasons.has('edge_below_threshold')).toBe(true);
    expect(reasons.has('edge_below_cost_floor')).toBe(true);
    expect(reasons.has('edge_below_side_threshold')).toBe(true);
  });

  it('filters unknown reasons', () => {
    const reasons = parseExplorationReasonSet('edge_below_threshold,foo,bar');
    expect(reasons.size).toBe(1);
    expect(reasons.has('edge_below_threshold')).toBe(true);
  });
});

describe('computeExplorationDecision', () => {
  it('is deterministic for same inputs', () => {
    const signal = makeHoldSignal();
    const policy = {
      enabled: true,
      rate: 0.2,
      maxEdgeGap: 0.01,
      eligibleReasons: parseExplorationReasonSet(undefined),
    };

    const one = computeExplorationDecision('0xabc', signal.timestamp, signal, policy);
    const two = computeExplorationDecision('0xabc', signal.timestamp, signal, policy);

    expect(one.sample).toBe(two.sample);
    expect(one.selected).toBe(two.selected);
  });

  it('blocks when edge gap is too large', () => {
    const signal = makeHoldSignal({ edge: 0.02, reason: 'edge_below_side_threshold' });
    const decision = computeExplorationDecision('0xabc', signal.timestamp, signal, {
      enabled: true,
      rate: 1,
      maxEdgeGap: 0.01,
      eligibleReasons: parseExplorationReasonSet(undefined),
    });

    expect(decision.eligible).toBe(false);
    expect(decision.selected).toBe(false);
  });

  it('selects when enabled, eligible, and sample below rate', () => {
    const signal = makeHoldSignal();
    const decision = computeExplorationDecision('0xabc', signal.timestamp, signal, {
      enabled: true,
      rate: 1,
      maxEdgeGap: 0.01,
      eligibleReasons: parseExplorationReasonSet(undefined),
    });

    expect(decision.eligible).toBe(true);
    expect(decision.selected).toBe(true);
  });

  it('does not select when disabled', () => {
    const signal = makeHoldSignal();
    const decision = computeExplorationDecision('0xabc', signal.timestamp, signal, {
      enabled: false,
      rate: 1,
      maxEdgeGap: 0.01,
      eligibleReasons: parseExplorationReasonSet(undefined),
    });

    expect(decision.eligible).toBe(true);
    expect(decision.selected).toBe(false);
  });
});
