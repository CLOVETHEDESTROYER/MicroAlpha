import type { ModelArtifact } from './artifactLoader';

export interface FeatureSnapshot {
  timestamp: string;
  marketId: string;
  yes_mid: number;
  yes_spread: number;
  imbalance_top5: number;
  momentum_30s: number;
  rv_60s: number;
  time_to_expiry: number;
  liq_score: number;
}

export interface SignalPolicy {
  maxSpread: number;
  minEdgeOverride?: number;
  minLiqScoreOverride?: number;
  feeRate?: number;
  slippageBps?: number;
  enforceCostFloor?: boolean;
  costFloorMultiplier?: number;
  minExpectedEdgeBuffer?: number;
  buyYesEdgeMultiplier?: number;
  buyNoEdgeMultiplier?: number;
  buyNoMinAbsEdge?: number;
  extremeContrarianMidThreshold?: number;
}

export interface SignalResult {
  marketId: string;
  timestamp: string;
  pUp: number;
  edge: number;
  action: 'buy_yes' | 'buy_no' | 'hold';
  reason:
    | 'edge_positive'
    | 'edge_negative'
    | 'edge_below_threshold'
    | 'edge_below_cost_floor'
    | 'edge_below_side_threshold'
    | 'liq_below_threshold'
    | 'spread_above_limit'
    | 'extreme_contrarian';
  thresholds: {
    minEdge: number;
    minLiqScore: number;
    maxSpread: number;
    minRequiredEdge: number;
    sideMinRequiredEdge: number;
    sideEdgeMultiplier: number;
    costFloor: number;
    costFloorMultiplier: number;
    minExpectedEdgeBuffer: number;
    buyNoMinAbsEdge: number;
  };
}

const sigmoid = (value: number): number => 1 / (1 + Math.exp(-value));

const featureValue = (feature: FeatureSnapshot, name: string): number => {
  const raw = (feature as unknown as Record<string, unknown>)[name];
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return 0;
  }

  return raw;
};

export const computeProbability = (artifact: ModelArtifact, feature: FeatureSnapshot): number => {
  let score = artifact.intercept;

  for (let index = 0; index < artifact.features.length; index += 1) {
    score += artifact.coef[index] * featureValue(feature, artifact.features[index]);
  }

  return sigmoid(score);
};

export const evaluateSignal = (
  artifact: ModelArtifact,
  feature: FeatureSnapshot,
  policy: SignalPolicy,
): SignalResult => {
  const pUp = computeProbability(artifact, feature);
  const edge = pUp - feature.yes_mid;

  const minEdge = policy.minEdgeOverride ?? artifact.thresholds.min_edge;
  const minLiqScore = policy.minLiqScoreOverride ?? artifact.thresholds.min_liq_score;
  const feeRate = policy.feeRate ?? 0;
  const slippageBps = policy.slippageBps ?? 0;
  const enforceCostFloor = policy.enforceCostFloor ?? true;
  const costFloorMultiplier = Math.max(1, policy.costFloorMultiplier ?? 1);
  const minExpectedEdgeBuffer = Math.max(0, policy.minExpectedEdgeBuffer ?? 0);
  const buyYesEdgeMultiplier = policy.buyYesEdgeMultiplier ?? 1;
  const buyNoEdgeMultiplier = policy.buyNoEdgeMultiplier ?? 1;
  const buyNoMinAbsEdge = Math.max(0, policy.buyNoMinAbsEdge ?? 0);
  const extremeContrarianMidThreshold = Math.max(0, Math.min(0.49, policy.extremeContrarianMidThreshold ?? 0));

  const signalSidePrice = edge >= 0 ? feature.yes_mid : 1 - feature.yes_mid;
  const halfSpread = feature.yes_spread / 2;
  const slippage = (signalSidePrice * slippageBps) / 10_000;
  const fee = signalSidePrice * feeRate;
  const costFloor = Math.max(0, halfSpread + slippage + fee);
  const strictCostFloor = (costFloor * costFloorMultiplier) + minExpectedEdgeBuffer;
  const minRequiredEdge = enforceCostFloor ? Math.max(minEdge, strictCostFloor) : minEdge;
  const sideEdgeMultiplier = edge >= 0 ? buyYesEdgeMultiplier : buyNoEdgeMultiplier;
  const sideMinRequiredEdge = edge < 0
    ? Math.max(minRequiredEdge * sideEdgeMultiplier, minRequiredEdge, buyNoMinAbsEdge)
    : Math.max(minRequiredEdge * sideEdgeMultiplier, minRequiredEdge);

  if (feature.liq_score < minLiqScore) {
    return {
      marketId: feature.marketId,
      timestamp: feature.timestamp,
      pUp,
      edge,
      action: 'hold',
      reason: 'liq_below_threshold',
      thresholds: {
        minEdge,
        minLiqScore,
        maxSpread: policy.maxSpread,
        minRequiredEdge,
        sideMinRequiredEdge,
        sideEdgeMultiplier,
        costFloor,
        costFloorMultiplier,
        minExpectedEdgeBuffer,
        buyNoMinAbsEdge,
      },
    };
  }

  if (feature.yes_spread > policy.maxSpread) {
    return {
      marketId: feature.marketId,
      timestamp: feature.timestamp,
      pUp,
      edge,
      action: 'hold',
      reason: 'spread_above_limit',
      thresholds: {
        minEdge,
        minLiqScore,
        maxSpread: policy.maxSpread,
        minRequiredEdge,
        sideMinRequiredEdge,
        sideEdgeMultiplier,
        costFloor,
        costFloorMultiplier,
        minExpectedEdgeBuffer,
        buyNoMinAbsEdge,
      },
    };
  }

  if (Math.abs(edge) <= minEdge) {
    return {
      marketId: feature.marketId,
      timestamp: feature.timestamp,
      pUp,
      edge,
      action: 'hold',
      reason: 'edge_below_threshold',
      thresholds: {
        minEdge,
        minLiqScore,
        maxSpread: policy.maxSpread,
        minRequiredEdge,
        sideMinRequiredEdge,
        sideEdgeMultiplier,
        costFloor,
        costFloorMultiplier,
        minExpectedEdgeBuffer,
        buyNoMinAbsEdge,
      },
    };
  }

  if (Math.abs(edge) <= minRequiredEdge) {
    return {
      marketId: feature.marketId,
      timestamp: feature.timestamp,
      pUp,
      edge,
      action: 'hold',
      reason: 'edge_below_cost_floor',
      thresholds: {
        minEdge,
        minLiqScore,
        maxSpread: policy.maxSpread,
        minRequiredEdge,
        sideMinRequiredEdge,
        sideEdgeMultiplier,
        costFloor,
        costFloorMultiplier,
        minExpectedEdgeBuffer,
        buyNoMinAbsEdge,
      },
    };
  }

  if (Math.abs(edge) <= sideMinRequiredEdge) {
    return {
      marketId: feature.marketId,
      timestamp: feature.timestamp,
      pUp,
      edge,
      action: 'hold',
      reason: 'edge_below_side_threshold',
      thresholds: {
        minEdge,
        minLiqScore,
        maxSpread: policy.maxSpread,
        minRequiredEdge,
        sideMinRequiredEdge,
        sideEdgeMultiplier,
        costFloor,
        costFloorMultiplier,
        minExpectedEdgeBuffer,
        buyNoMinAbsEdge,
      },
    };
  }

  if (
    (edge > 0 && feature.yes_mid <= extremeContrarianMidThreshold)
    || (edge < 0 && feature.yes_mid >= (1 - extremeContrarianMidThreshold))
  ) {
    return {
      marketId: feature.marketId,
      timestamp: feature.timestamp,
      pUp,
      edge,
      action: 'hold',
      reason: 'extreme_contrarian',
      thresholds: {
        minEdge,
        minLiqScore,
        maxSpread: policy.maxSpread,
        minRequiredEdge,
        sideMinRequiredEdge,
        sideEdgeMultiplier,
        costFloor,
        costFloorMultiplier,
        minExpectedEdgeBuffer,
        buyNoMinAbsEdge,
      },
    };
  }

  if (edge > 0) {
    return {
      marketId: feature.marketId,
      timestamp: feature.timestamp,
      pUp,
      edge,
      action: 'buy_yes',
      reason: 'edge_positive',
      thresholds: {
        minEdge,
        minLiqScore,
        maxSpread: policy.maxSpread,
        minRequiredEdge,
        sideMinRequiredEdge,
        sideEdgeMultiplier,
        costFloor,
        costFloorMultiplier,
        minExpectedEdgeBuffer,
        buyNoMinAbsEdge,
      },
    };
  }

  return {
    marketId: feature.marketId,
    timestamp: feature.timestamp,
    pUp,
    edge,
    action: 'buy_no',
    reason: 'edge_negative',
    thresholds: {
      minEdge,
      minLiqScore,
      maxSpread: policy.maxSpread,
      minRequiredEdge,
      sideMinRequiredEdge,
      sideEdgeMultiplier,
      costFloor,
      costFloorMultiplier,
      minExpectedEdgeBuffer,
      buyNoMinAbsEdge,
    },
  };
};

