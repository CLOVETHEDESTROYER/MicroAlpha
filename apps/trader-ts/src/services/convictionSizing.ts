export interface ConvictionSizingConfig {
  minNotionalUsd: number;
  maxNotionalUsd: number;
  edgeLow: number;
  edgeHigh: number;
  enabled: boolean;
}

export interface ConvictionSizingResult {
  targetNotionalUsd: number;
  convictionScore: number;
}

const clamp = (value: number, low: number, high: number): number => Math.max(low, Math.min(high, value));
const FULL_SIZE_CONVICTION_SCORE = 0.75;

export const computeConvictionSizing = (
  absEdge: number,
  config: ConvictionSizingConfig,
): ConvictionSizingResult => {
  const minNotionalUsd = Math.max(0, config.minNotionalUsd);
  const maxNotionalUsd = Math.max(minNotionalUsd, config.maxNotionalUsd);
  const edgeLow = Math.max(0, config.edgeLow);
  const edgeHigh = Math.max(edgeLow, config.edgeHigh);

  if (!config.enabled || edgeHigh === edgeLow) {
    return {
      targetNotionalUsd: maxNotionalUsd,
      convictionScore: 1,
    };
  }

  const normalized = clamp((absEdge - edgeLow) / (edgeHigh - edgeLow), 0, 1);
  const sizingScore = clamp(normalized / FULL_SIZE_CONVICTION_SCORE, 0, 1);
  return {
    targetNotionalUsd: minNotionalUsd + sizingScore * (maxNotionalUsd - minNotionalUsd),
    convictionScore: normalized,
  };
};
