import type { OrderbookTopEvent } from '../services/eventTypes';

export interface MidpointSample {
  timestampMs: number;
  mid: number;
}

export interface FeatureVector {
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

export interface ComputeFeatureParams {
  marketId: string;
  now: Date;
  expiryTs: string;
  orderbook: OrderbookTopEvent;
  midHistory: MidpointSample[];
  liqDepthTarget: number;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

const findMidAtOrBefore = (history: MidpointSample[], targetTimestampMs: number): number | null => {
  for (let index = history.length - 1; index >= 0; index -= 1) {
    if (history[index].timestampMs <= targetTimestampMs) {
      return history[index].mid;
    }
  }

  return null;
};

const computeRv60 = (history: MidpointSample[], nowMs: number): number => {
  const cutoff = nowMs - 60_000;
  const window = history.filter((sample) => sample.timestampMs >= cutoff);

  if (window.length < 2) {
    return 0;
  }

  let sumSquares = 0;
  for (let index = 1; index < window.length; index += 1) {
    const previous = window[index - 1].mid;
    const current = window[index].mid;

    if (previous <= 0 || current <= 0) {
      continue;
    }

    const logReturn = Math.log(current / previous);
    sumSquares += logReturn * logReturn;
  }

  return Math.sqrt(sumSquares);
};

export const pruneMidHistory = (history: MidpointSample[], nowMs: number): MidpointSample[] =>
  history.filter((sample) => sample.timestampMs >= nowMs - 120_000);

export const computeFeatureVector = (params: ComputeFeatureParams): FeatureVector => {
  const nowMs = params.now.getTime();
  const yesMid = (params.orderbook.bestBid + params.orderbook.bestAsk) / 2;
  const yesSpread = params.orderbook.bestAsk - params.orderbook.bestBid;

  const depthDenominator = params.orderbook.bidSize + params.orderbook.askSize;
  const imbalance = depthDenominator > 0
    ? (params.orderbook.bidSize - params.orderbook.askSize) / depthDenominator
    : 0;

  const mid30sAgo = findMidAtOrBefore(params.midHistory, nowMs - 30_000);
  const momentum30s = mid30sAgo === null ? 0 : yesMid - mid30sAgo;

  const rv60s = computeRv60(params.midHistory, nowMs);
  const timeToExpiry = Math.max(0, (new Date(params.expiryTs).getTime() - nowMs) / 1000);

  const liqRaw = params.liqDepthTarget > 0
    ? (params.orderbook.bidSize + params.orderbook.askSize) / params.liqDepthTarget
    : 0;

  return {
    timestamp: params.now.toISOString(),
    marketId: params.marketId,
    yes_mid: yesMid,
    yes_spread: yesSpread,
    imbalance_top5: clamp(imbalance, -1, 1),
    momentum_30s: momentum30s,
    rv_60s: rv60s,
    time_to_expiry: timeToExpiry,
    liq_score: clamp(liqRaw, 0, 1),
  };
};
