import type { Market } from '@microalpha/core';

const hasFiveMinuteCadence = (text: string): boolean => {
  const patterns = [
    /(?:^|[^0-9])5m(?:$|[^0-9a-z])/,
    /5[-\s]?minute(?:s)?/,
    /5[-\s]?min(?:s)?/,
  ];

  return patterns.some((pattern) => pattern.test(text));
};

export const isLikelyFiveMinuteMarket = (market: Pick<Market, 'slug'>): boolean => {
  const text = market.slug.toLowerCase();
  return hasFiveMinuteCadence(text);
};

export const isBtcFiveMinuteMarket = (market: Pick<Market, 'slug'>): boolean => {
  const text = market.slug.toLowerCase();
  const isBtc = text.includes('bitcoin') || text.includes('btc');

  return isBtc && hasFiveMinuteCadence(text);
};
