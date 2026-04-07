import type { Market } from '@microalpha/core';

export interface StreamEnvelope<TPayload> {
  emittedAt: string;
  payload: TPayload;
}

export interface MarketEvent {
  id: string;
  slug: string;
  expiryTs: string;
  yesToken: string | null;
  noToken: string | null;
  createdAt: string;
}

export interface OrderbookTopEvent {
  timestamp: string;
  marketId: string;
  bestBid: number;
  bestAsk: number;
  bidSize: number;
  askSize: number;
}

export interface TradeEvent {
  timestamp: string;
  marketId: string;
  price: number;
  size: number;
  side: 'buy' | 'sell';
}

export interface BotEvent {
  timestamp: string;
  level: 'debug' | 'info' | 'warn' | 'error';
  service: string;
  message: string;
  metaJson: Record<string, unknown>;
}

export const marketToEvent = (market: Market): MarketEvent => ({
  id: market.id,
  slug: market.slug,
  expiryTs: market.expiryTs,
  yesToken: market.yesToken ?? null,
  noToken: market.noToken ?? null,
  createdAt: new Date().toISOString(),
});
