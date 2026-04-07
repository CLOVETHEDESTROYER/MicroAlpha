export interface FeatureVector {
  timestamp: string;
  marketId: string;
  yesMid: number;
  yesSpread: number;
  imbalanceTop5: number;
  momentum30s: number;
  rv60s: number;
  timeToExpiry: number;
  liqScore: number;
}

export const emptyFeatureVector = (marketId: string, timestamp: string): FeatureVector => ({
  timestamp,
  marketId,
  yesMid: 0,
  yesSpread: 0,
  imbalanceTop5: 0,
  momentum30s: 0,
  rv60s: 0,
  timeToExpiry: 0,
  liqScore: 0,
});
