import type { SignalResult } from '../signal/signalEngine';

export type ExplorationEligibleReason =
  | 'edge_below_threshold'
  | 'edge_below_cost_floor'
  | 'edge_below_side_threshold';

export interface ExplorationPolicyConfig {
  enabled: boolean;
  rate: number;
  maxEdgeGap: number;
  eligibleReasons: Set<ExplorationEligibleReason>;
}

export interface ExplorationDecision {
  eligible: boolean;
  selected: boolean;
  sample: number;
  threshold: number;
  edgeGap: number;
}

const DEFAULT_ELIGIBLE_REASONS: ExplorationEligibleReason[] = [
  'edge_below_threshold',
  'edge_below_cost_floor',
  'edge_below_side_threshold',
];

const hashToUnitInterval = (value: string): number => {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }

  return (hash >>> 0) / 4294967296;
};

const normalizeRate = (value: number): number => Math.max(0, Math.min(1, value));

const thresholdForReason = (
  reason: ExplorationEligibleReason,
  thresholds: SignalResult['thresholds'],
): number => {
  if (reason === 'edge_below_side_threshold') {
    return thresholds.sideMinRequiredEdge;
  }

  if (reason === 'edge_below_cost_floor') {
    return thresholds.minRequiredEdge;
  }

  return thresholds.minEdge;
};

export const parseExplorationReasonSet = (value: string | undefined): Set<ExplorationEligibleReason> => {
  if (!value || value.trim().length === 0) {
    return new Set(DEFAULT_ELIGIBLE_REASONS);
  }

  const output = new Set<ExplorationEligibleReason>();
  const parts = value
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);

  for (const part of parts) {
    if (
      part === 'edge_below_threshold'
      || part === 'edge_below_cost_floor'
      || part === 'edge_below_side_threshold'
    ) {
      output.add(part);
    }
  }

  if (output.size === 0) {
    return new Set(DEFAULT_ELIGIBLE_REASONS);
  }

  return output;
};

export const computeExplorationDecision = (
  marketId: string,
  timestamp: string,
  signal: SignalResult,
  policy: ExplorationPolicyConfig,
): ExplorationDecision => {
  const reason = signal.reason;
  const defaultDecision: ExplorationDecision = {
    eligible: false,
    selected: false,
    sample: 1,
    threshold: signal.thresholds.sideMinRequiredEdge,
    edgeGap: Number.POSITIVE_INFINITY,
  };

  if (signal.action !== 'hold') {
    return defaultDecision;
  }

  if (
    reason !== 'edge_below_threshold'
    && reason !== 'edge_below_cost_floor'
    && reason !== 'edge_below_side_threshold'
  ) {
    return defaultDecision;
  }

  if (!policy.eligibleReasons.has(reason)) {
    return defaultDecision;
  }

  const threshold = thresholdForReason(reason, signal.thresholds);
  const edgeGap = threshold - Math.abs(signal.edge);
  const eligible = edgeGap >= 0 && edgeGap <= policy.maxEdgeGap;
  const sample = hashToUnitInterval(`${marketId}|${timestamp}|${reason}`);

  if (!policy.enabled || !eligible) {
    return {
      eligible,
      selected: false,
      sample,
      threshold,
      edgeGap,
    };
  }

  return {
    eligible,
    selected: sample < normalizeRate(policy.rate),
    sample,
    threshold,
    edgeGap,
  };
};
