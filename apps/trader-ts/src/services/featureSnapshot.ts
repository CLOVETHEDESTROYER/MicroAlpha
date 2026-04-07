import type { FeatureSnapshot } from '../signal/signalEngine';

const REQUIRED_NUMBER_FIELDS = [
  'yes_mid',
  'yes_spread',
  'imbalance_top5',
  'momentum_30s',
  'rv_60s',
  'time_to_expiry',
  'liq_score',
] as const;

export const parseFeatureSnapshot = (raw: string): FeatureSnapshot | null => {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;

    if (typeof parsed.timestamp !== 'string' || typeof parsed.marketId !== 'string') {
      return null;
    }

    for (const field of REQUIRED_NUMBER_FIELDS) {
      if (typeof parsed[field] !== 'number' || !Number.isFinite(parsed[field] as number)) {
        return null;
      }
    }

    return parsed as unknown as FeatureSnapshot;
  } catch {
    return null;
  }
};
