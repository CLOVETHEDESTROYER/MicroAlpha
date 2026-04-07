import { createLogger, type Market, type VenueAdapter } from '@microalpha/core';

import type { TraderRuntimeConfig } from '../config';
import { isBtcFiveMinuteMarket, isLikelyFiveMinuteMarket } from '../marketFilters';
import type { EventStreamPublisher } from './eventStreamPublisher';
import { marketToEvent, type BotEvent, type OrderbookTopEvent } from './eventTypes';

const logger = createLogger('market-data');

export interface MarketDataOptions {
  marketIds: string[];
  btc5mOnly: boolean;
}

interface MarketState {
  lastOrderbookTs: string;
  bestBid: number;
  bestAsk: number;
}

interface MarketSubscription {
  market: Market;
  orderbookUnsub: () => void;
  tradesUnsub: () => void;
}

const dedupeMarkets = (markets: Market[]): Market[] => {
  const byId = new Map<string, Market>();
  for (const market of markets) {
    byId.set(market.id, market);
  }

  return Array.from(byId.values());
};

const discoverBtcFiveMinuteMarkets = async (adapter: VenueAdapter, gammaApiUrl: string): Promise<Market[]> => {
  const [bitcoinCandidates, btcCandidates] = await Promise.all([
    adapter.listMarkets({ search: 'bitcoin' }),
    adapter.listMarkets({ search: 'btc' }),
  ]);

  const merged = dedupeMarkets([...bitcoinCandidates, ...btcCandidates]);
  const cadenceFiltered = merged.filter((market) => isLikelyFiveMinuteMarket(market));

  if (cadenceFiltered.length > 0) {
    return cadenceFiltered;
  }

  const discovered = await adapter.listMarkets();
  const broadFiltered = discovered.filter((market) => isBtcFiveMinuteMarket(market));
  if (broadFiltered.length > 0) {
    return broadFiltered;
  }

  return discoverBtcFiveMinuteBySlugWindow(gammaApiUrl, Date.now());
};

interface GammaMarketRaw {
  id?: string;
  conditionId?: string;
  condition_id?: string;
  slug?: string;
  question?: string;
  endDate?: string;
  end_date_iso?: string;
  active?: boolean;
  closed?: boolean;
  archived?: boolean;
  clobTokenIds?: string[] | string;
  clob_token_ids?: string[] | string;
  outcomes?: string[] | string;
}

interface GammaEventRaw {
  slug?: string;
  question?: string;
  title?: string;
  endDate?: string;
  end_date_iso?: string;
  active?: boolean;
  closed?: boolean;
  archived?: boolean;
  markets?: unknown;
}

const DEFAULT_GAMMA_API_URL = 'https://gamma-api.polymarket.com';

const parseArrayField = (value: unknown): string[] => {
  if (Array.isArray(value)) {
    return value
      .map((item) => String(item).trim())
      .filter((item) => item.length > 0);
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      return [];
    }

    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (Array.isArray(parsed)) {
          return parsed
            .map((item) => String(item).trim())
            .filter((item) => item.length > 0);
        }
      } catch {
        return [];
      }
    }

    return [trimmed];
  }

  return [];
};

const resolveOutcomeTokens = (raw: GammaMarketRaw): { yesToken?: string; noToken?: string } => {
  const outcomes = parseArrayField(raw.outcomes).map((item) => item.toLowerCase());
  const tokens = parseArrayField(raw.clobTokenIds ?? raw.clob_token_ids);

  let yesToken: string | undefined;
  let noToken: string | undefined;

  for (let i = 0; i < outcomes.length; i += 1) {
    const outcome = outcomes[i];
    const token = tokens[i];
    if (!token) {
      continue;
    }

    if (!yesToken && (outcome === 'yes' || outcome === 'up')) {
      yesToken = token;
      continue;
    }

    if (!noToken && (outcome === 'no' || outcome === 'down')) {
      noToken = token;
    }
  }

  if (!yesToken && tokens[0]) {
    yesToken = tokens[0];
  }

  if (!noToken && tokens[1]) {
    noToken = tokens[1];
  }

  return { yesToken, noToken };
};

const toMarketFromGamma = (raw: GammaMarketRaw): Market | null => {
  const id = String(raw.conditionId ?? raw.condition_id ?? raw.id ?? '').trim();
  const slug = String(raw.slug ?? raw.question ?? '').trim();
  const expiryTs = String(raw.endDate ?? raw.end_date_iso ?? '').trim();

  if (!id || !slug || !expiryTs) {
    return null;
  }

  const { yesToken, noToken } = resolveOutcomeTokens(raw);

  return {
    id,
    slug,
    expiryTs,
    yesToken,
    noToken,
  };
};

const parseRawExpiryTsMs = (raw: GammaMarketRaw): number | null => {
  const expiryTs = String(raw.endDate ?? raw.end_date_iso ?? '').trim();
  if (expiryTs.length === 0) {
    return null;
  }

  const expiryTsMs = Date.parse(expiryTs);
  if (!Number.isFinite(expiryTsMs)) {
    return null;
  }

  return expiryTsMs;
};

const fetchGammaMarkets = async (
  gammaApiUrl: string,
  params: Record<string, string>,
): Promise<GammaMarketRaw[]> => {
  const query = new URLSearchParams(params).toString();
  const response = await fetch(`${gammaApiUrl}/markets?${query}`);
  if (!response.ok) {
    return [];
  }

  const payload = (await response.json()) as unknown;
  if (!Array.isArray(payload)) {
    return [];
  }

  return payload as GammaMarketRaw[];
};

const fetchGammaEvents = async (
  gammaApiUrl: string,
  params: Record<string, string>,
): Promise<GammaEventRaw[]> => {
  const query = new URLSearchParams(params).toString();
  const response = await fetch(`${gammaApiUrl}/events?${query}`);
  if (!response.ok) {
    return [];
  }

  const payload = (await response.json()) as unknown;
  if (!Array.isArray(payload)) {
    return [];
  }

  return payload as GammaEventRaw[];
};

const toEventMarketCandidates = (raw: GammaEventRaw): GammaMarketRaw[] => {
  const candidates: GammaMarketRaw[] = [];
  if (Array.isArray(raw.markets)) {
    for (const item of raw.markets) {
      if (!item || typeof item !== 'object') {
        continue;
      }

      candidates.push(item as GammaMarketRaw);
    }
  }

  if (candidates.length > 0) {
    return candidates;
  }

  return [raw as GammaMarketRaw];
};

const discoverBtcFiveMinuteBySlugWindow = async (gammaApiUrl: string, nowMs: number): Promise<Market[]> => {
  const eventPages = await Promise.all([
    fetchGammaEvents(gammaApiUrl, {
      tag_slug: 'up-or-down',
      closed: 'false',
      archived: 'false',
      limit: '500',
      offset: '0',
    }),
    fetchGammaEvents(gammaApiUrl, {
      tag_slug: 'up-or-down',
      closed: 'false',
      archived: 'false',
      limit: '500',
      offset: '500',
    }),
  ]);

  const minExpiryMs = nowMs - 15 * 60 * 1_000;
  const maxExpiryMs = nowMs + 90 * 60 * 1_000;
  const resolved = new Map<string, { market: Market; expiryTsMs: number }>();

  for (const page of eventPages) {
    for (const eventRaw of page) {
      if (eventRaw.archived) {
        continue;
      }

      for (const marketRaw of toEventMarketCandidates(eventRaw)) {
        if (marketRaw.archived) {
          continue;
        }

        const market = toMarketFromGamma(marketRaw);
        if (!market || !isBtcFiveMinuteMarket(market)) {
          continue;
        }

        const expiryTsMs = parseRawExpiryTsMs(marketRaw) ?? parseRawExpiryTsMs(eventRaw as GammaMarketRaw);
        if (expiryTsMs === null) {
          continue;
        }

        if (expiryTsMs < minExpiryMs || expiryTsMs > maxExpiryMs) {
          continue;
        }

        resolved.set(market.id, { market, expiryTsMs });
      }
    }
  }

  if (resolved.size === 0) {
    const marketFallback = await fetchGammaMarkets(gammaApiUrl, {
      closed: 'false',
      archived: 'false',
      active: 'true',
      limit: '300',
      offset: '0',
    });

    for (const raw of marketFallback) {
      const market = toMarketFromGamma(raw);
      if (!market || !isBtcFiveMinuteMarket(market)) {
        continue;
      }

      const expiryTsMs = parseRawExpiryTsMs(raw);
      if (expiryTsMs === null) {
        continue;
      }

      if (expiryTsMs < minExpiryMs || expiryTsMs > maxExpiryMs) {
        continue;
      }

      resolved.set(market.id, { market, expiryTsMs });
    }
  }

  return Array.from(resolved.values())
    .sort((a, b) => a.expiryTsMs - b.expiryTsMs)
    .map((entry) => entry.market);
};

const resolveTrackedMarketFromGamma = async (gammaApiUrl: string, marketRef: string): Promise<Market | null> => {
  const queries = [
    new URLSearchParams({ condition_ids: marketRef, limit: '1' }).toString(),
    new URLSearchParams({ id: marketRef, limit: '1' }).toString(),
    new URLSearchParams({ slug: marketRef, limit: '1' }).toString(),
    new URLSearchParams({ search: marketRef, limit: '25' }).toString(),
  ];

  for (const query of queries) {
    const response = await fetch(`${gammaApiUrl}/markets?${query}`);
    if (!response.ok) {
      continue;
    }

    const payload = (await response.json()) as unknown;
    if (!Array.isArray(payload) || payload.length === 0) {
      continue;
    }

    const exact =
      payload.find((entry) => {
        if (!entry || typeof entry !== 'object') {
          return false;
        }

        const raw = entry as GammaMarketRaw;
        const id = String(raw.conditionId ?? raw.condition_id ?? raw.id ?? '');
        const slug = String(raw.slug ?? '');
        return id === marketRef || slug === marketRef;
      })
      ?? payload[0];

    if (!exact || typeof exact !== 'object') {
      continue;
    }

    const market = toMarketFromGamma(exact as GammaMarketRaw);
    if (market) {
      return market;
    }
  }

  return null;
};

const resolveTrackedMarkets = async (
  adapter: VenueAdapter,
  options: MarketDataOptions,
  gammaApiUrl: string,
): Promise<Market[]> => {
  if (options.marketIds.length > 0) {
    const resolved: Market[] = [];

    for (const marketRef of options.marketIds) {
      const candidates = await adapter.listMarkets({ search: marketRef });
      const matched = candidates.find((item) => item.id === marketRef || item.slug === marketRef);

      if (matched) {
        resolved.push(matched);
        continue;
      }

      const fallback = await resolveTrackedMarketFromGamma(gammaApiUrl, marketRef);
      if (fallback) {
        resolved.push(fallback);
        continue;
      }

      throw new Error(`Market '${marketRef}' not found via Polymarket market discovery.`);
    }

    return resolved;
  }

  if (options.btc5mOnly) {
    return discoverBtcFiveMinuteMarkets(adapter, gammaApiUrl);
  }

  return adapter.listMarkets();
};

const buildBotEvent = (
  level: BotEvent['level'],
  message: string,
  metaJson: Record<string, unknown>,
): BotEvent => ({
  timestamp: new Date().toISOString(),
  level,
  service: 'market-data',
  message,
  metaJson,
});

const toTopOfBook = (marketId: string, timestamp: string, bids: number[], asks: number[]): OrderbookTopEvent => ({
  marketId,
  timestamp,
  bestBid: bids[0] ?? 0,
  bestAsk: asks[0] ?? 0,
  bidSize: bids[1] ?? 0,
  askSize: asks[1] ?? 0,
});

const sleep = async (milliseconds: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });

const parseExpiryTsMs = (market: Market): number | null => {
  const parsed = Date.parse(market.expiryTs);
  if (!Number.isFinite(parsed)) {
    return null;
  }

  return parsed;
};

export const runMarketDataService = async (
  adapter: VenueAdapter,
  publisher: EventStreamPublisher,
  options: MarketDataOptions,
  config: TraderRuntimeConfig,
): Promise<void> => {
  const gammaApiUrl = process.env.POLYMARKET_GAMMA_API_URL ?? DEFAULT_GAMMA_API_URL;
  const marketState = new Map<string, MarketState>();
  const subscriptions = new Map<string, MarketSubscription>();
  const staleUnsubscribeGraceMs = 2 * 60 * 1_000;

  let stopped = false;
  let discoveryPasses = 0;

  const unsubscribeMarket = (marketId: string): void => {
    const subscription = subscriptions.get(marketId);
    if (!subscription) {
      return;
    }

    subscription.orderbookUnsub();
    subscription.tradesUnsub();
    subscriptions.delete(marketId);
  };

  const subscribeMarket = async (market: Market): Promise<void> => {
    if (subscriptions.has(market.id)) {
      return;
    }

    await publisher.publishMarket(marketToEvent(market));

    const orderbookUnsub = await adapter.subscribeOrderbook(market.id, async (snapshot) => {
      const bestBidLevel = snapshot.bids[0];
      const bestAskLevel = snapshot.asks[0];

      if (!bestBidLevel || !bestAskLevel) {
        return;
      }

      const event = toTopOfBook(
        market.id,
        snapshot.timestamp,
        [bestBidLevel.price, bestBidLevel.size],
        [bestAskLevel.price, bestAskLevel.size],
      );

      marketState.set(market.id, {
        lastOrderbookTs: snapshot.timestamp,
        bestBid: event.bestBid,
        bestAsk: event.bestAsk,
      });

      try {
        await publisher.publishOrderbookTop(event);
      } catch (error) {
        logger.error('failed to publish orderbook event', {
          marketId: market.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    });

    const tradesUnsub = await adapter.subscribeTrades(market.id, async (trade) => {
      try {
        await publisher.publishTrade({
          timestamp: trade.timestamp,
          marketId: market.id,
          price: trade.price,
          size: trade.size,
          side: trade.side,
        });
      } catch (error) {
        logger.error('failed to publish trade event', {
          marketId: market.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    });

    subscriptions.set(market.id, {
      market,
      orderbookUnsub,
      tradesUnsub,
    });

    await publisher.publishBotEvent(
      buildBotEvent('info', 'market-data subscribed market', {
        marketId: market.id,
        slug: market.slug,
        expiryTs: market.expiryTs,
      }),
    );
  };

  const syncDiscoveredMarkets = async (): Promise<void> => {
    const discovered = await resolveTrackedMarkets(adapter, options, gammaApiUrl);
    discoveryPasses += 1;

    logger.info('market-data discovery pass', {
      discoveredCount: discovered.length,
      subscribedCount: subscriptions.size,
      pass: discoveryPasses,
    });

    const discoveredIds = new Set<string>(discovered.map((market) => market.id));

    for (const market of discovered) {
      if (!subscriptions.has(market.id)) {
        await subscribeMarket(market);
      }
    }

    if (discovered.length === 0 && subscriptions.size === 0) {
      await publisher.publishBotEvent(
        buildBotEvent('warn', 'market-data no markets matched filter', {
          btc5mOnly: options.btc5mOnly,
          explicitMarketIds: options.marketIds,
        }),
      );
      return;
    }

    if (options.marketIds.length > 0) {
      return;
    }

    const nowMs = Date.now();

    for (const [marketId, subscription] of subscriptions.entries()) {
      if (discoveredIds.has(marketId)) {
        continue;
      }

      const expiryTsMs = parseExpiryTsMs(subscription.market);
      if (expiryTsMs === null) {
        continue;
      }

      if (nowMs >= expiryTsMs + staleUnsubscribeGraceMs) {
        unsubscribeMarket(marketId);

        await publisher.publishBotEvent(
          buildBotEvent('info', 'market-data unsubscribed stale market', {
            marketId,
            expiryTs: subscription.market.expiryTs,
            staleGraceMs: staleUnsubscribeGraceMs,
          }),
        );
      }
    }
  };

  const stop = async (): Promise<void> => {
    if (stopped) {
      return;
    }

    stopped = true;
    logger.info('market-data shutdown requested');

    for (const marketId of Array.from(subscriptions.keys())) {
      unsubscribeMarket(marketId);
    }

    await publisher.publishBotEvent(
      buildBotEvent('info', 'market-data service stopped', {
        marketCount: subscriptions.size,
        latestState: Array.from(marketState.entries()).map(([marketId, state]) => ({
          marketId,
          lastOrderbookTs: state.lastOrderbookTs,
          bestBid: state.bestBid,
          bestAsk: state.bestAsk,
        })),
      }),
    );
  };

  process.once('SIGINT', () => {
    void stop();
  });

  process.once('SIGTERM', () => {
    void stop();
  });

  await publisher.publishBotEvent(
    buildBotEvent('info', 'market-data service started', {
      btc5mOnly: options.btc5mOnly,
      explicitMarketIds: options.marketIds,
      discoveryIntervalSeconds: config.marketDiscoveryIntervalSeconds,
    }),
  );

  while (!stopped) {
    try {
      await syncDiscoveredMarkets();
    } catch (error) {
      logger.error('market-data discovery error', {
        error: error instanceof Error ? error.message : String(error),
      });
    }

    const waitMs = options.marketIds.length > 0 ? 1_000 : config.marketDiscoveryIntervalSeconds * 1_000;
    await sleep(waitMs);
  }
};



