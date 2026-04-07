import type { ApiKeyCreds } from '@polymarket/clob-client';
import WebSocket, { type RawData } from 'ws';

import {
  createLogger,
  type Market,
  type MarketFilter,
  type OpenOrder,
  type OrderbookLevel,
  type OrderbookSnapshot,
  type PlaceOrderRequest,
  type Position,
  type TradeTick,
  type VenueAdapter,
} from '@microalpha/core';

const DEFAULT_GAMMA_API_URL = 'https://gamma-api.polymarket.com';
const MAX_RECONNECT_DELAY_MS = 30_000;
const MARKET_PAGE_SIZE = 200;
const MAX_MARKET_PAGES = 20;
const importDynamic = new Function('specifier', 'return import(specifier);') as (
  specifier: string,
) => Promise<unknown>;

interface ClobRuntimeModule {
  ClobClient: new (...args: unknown[]) => ClobRuntimeClient;
  Side: {
    BUY: string;
    SELL: string;
  };
  OrderType: {
    GTC: string;
  };
}

interface ClobRuntimeClient {
  createOrDeriveApiKey(nonce?: number): Promise<ApiKeyCreds>;
  getTickSize(tokenID: string): Promise<string>;
  getNegRisk(tokenID: string): Promise<boolean>;
  createAndPostOrder(
    userOrder: {
      tokenID: string;
      price: number;
      side: string;
      size: number;
    },
    options: {
      tickSize: string;
      negRisk?: boolean;
    },
    orderType: string,
  ): Promise<Record<string, unknown>>;
  cancelOrder(payload: { orderID: string }): Promise<unknown>;
  getOpenOrders(
    params?: {
      id?: string;
      market?: string;
      asset_id?: string;
    },
    onlyFirstPage?: boolean,
    nextCursor?: string,
  ): Promise<unknown>;
  getTrades(
    params?: {
      maker_address?: string;
      market?: string;
      asset_id?: string;
    },
    onlyFirstPage?: boolean,
    nextCursor?: string,
  ): Promise<unknown>;
}

interface InitializedTradingClient {
  client: ClobRuntimeClient;
  module: ClobRuntimeModule;
}

interface ClobOpenOrderLike {
  id?: unknown;
  market?: unknown;
  asset_id?: unknown;
  side?: unknown;
  price?: unknown;
  original_size?: unknown;
  size?: unknown;
  size_matched?: unknown;
  status?: unknown;
  created_at?: unknown;
}

interface ClobTradeLike {
  market?: unknown;
  asset_id?: unknown;
  side?: unknown;
  size?: unknown;
  price?: unknown;
  outcome?: unknown;
}

interface PositionAccumulator {
  marketId: string;
  yesSize: number;
  noSize: number;
  yesNotionalAbs: number;
  yesQtyAbs: number;
  noNotionalAbs: number;
  noQtyAbs: number;
}

interface GammaTag {
  slug?: string;
  label?: string;
  name?: string;
}

interface GammaMarketRaw {
  id?: string;
  slug?: string;
  question?: string;
  endDate?: string;
  end_date_iso?: string;
  closed?: boolean;
  active?: boolean;
  archived?: boolean;
  conditionId?: string;
  condition_id?: string;
  clobTokenIds?: string[] | string;
  clob_token_ids?: string[] | string;
  outcomes?: string[] | string;
  tags?: GammaTag[];
}

interface ResolvedMarket {
  market: Market;
  queryText: string;
  tags: string[];
}

interface SubscriptionState {
  stopped: boolean;
  reconnectAttempts: number;
  reconnectTimer?: NodeJS.Timeout;
  ws?: WebSocket;
}

export interface PolymarketAdapterConfig {
  apiUrl: string;
  wsUrl: string;
  gammaApiUrl?: string;
  privateKey?: string;
  proxyAddress?: string;
  chainId: number;
  signatureType?: number;
  apiKey?: string;
  apiSecret?: string;
  apiPassphrase?: string;
}

const normalizeText = (value: string): string => value.trim().toLowerCase();

const parseArrayField = (value: unknown): string[] => {
  if (Array.isArray(value)) {
    return value
      .map((item) => String(item))
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) {
      return [];
    }

    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (Array.isArray(parsed)) {
          return parsed
            .map((item) => String(item))
            .map((item) => item.trim())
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

const parseOutcomeTokenMap = (raw: GammaMarketRaw): { yesToken?: string; noToken?: string } => {
  const outcomeCandidates = parseArrayField(raw.outcomes).map((entry) => normalizeText(entry));
  const tokenCandidates = parseArrayField(raw.clobTokenIds ?? raw.clob_token_ids);

  let yesToken: string | undefined;
  let noToken: string | undefined;

  for (let i = 0; i < outcomeCandidates.length; i += 1) {
    const label = outcomeCandidates[i];
    const token = tokenCandidates[i];

    if (!token) {
      continue;
    }

    if (!yesToken && (label === 'yes' || label === 'up')) {
      yesToken = token;
      continue;
    }

    if (!noToken && (label === 'no' || label === 'down')) {
      noToken = token;
      continue;
    }
  }

  if (!yesToken && tokenCandidates[0]) {
    yesToken = tokenCandidates[0];
  }

  if (!noToken && tokenCandidates[1]) {
    noToken = tokenCandidates[1];
  }

  return { yesToken, noToken };
};

const collectTagStrings = (tags: unknown): string[] => {
  if (!Array.isArray(tags)) {
    return [];
  }

  return tags
    .map((entry) => {
      if (!entry || typeof entry !== 'object') {
        return '';
      }

      const tag = entry as GammaTag;
      return tag.slug ?? tag.name ?? tag.label ?? '';
    })
    .map((value) => normalizeText(value))
    .filter((value) => value.length > 0);
};

const toResolvedMarket = (raw: GammaMarketRaw): ResolvedMarket | null => {
  const conditionId = raw.conditionId ?? raw.condition_id;
  const fallbackId = raw.id;
  const marketId = conditionId ?? fallbackId;
  const slug = raw.slug ?? raw.question;
  const expiryTs = raw.endDate ?? raw.end_date_iso;

  if (!marketId || !slug || !expiryTs) {
    return null;
  }

  const { yesToken, noToken } = parseOutcomeTokenMap(raw);
  const tags = collectTagStrings(raw.tags);

  return {
    market: {
      id: marketId,
      slug,
      expiryTs,
      yesToken,
      noToken,
    },
    queryText: normalizeText(`${slug} ${raw.question ?? ''} ${marketId}`),
    tags,
  };
};

const encodeQuery = (params: Record<string, string | number | boolean | undefined>): string => {
  const search = new URLSearchParams();

  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) {
      continue;
    }

    search.set(key, String(value));
  }

  const query = search.toString();
  return query.length > 0 ? `?${query}` : '';
};

const marketStreamUrl = (wsUrl: string): string => {
  const base = wsUrl.endsWith('/') ? wsUrl.slice(0, -1) : wsUrl;

  if (base.endsWith('/market')) {
    return base;
  }

  if (base.endsWith('/ws')) {
    return `${base}/market`;
  }

  return `${base}/market`;
};

const parseWsPayload = (data: RawData): unknown[] => {
  const rawText = typeof data === 'string' ? data : data.toString();

  try {
    const parsed = JSON.parse(rawText) as unknown;
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
};

const toEpochMs = (value: number): number => {
  if (value > 1_000_000_000_000) {
    return value;
  }

  if (value > 1_000_000_000) {
    return value * 1_000;
  }

  return value;
};

const normalizeEventTimestamp = (value: unknown): string => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(toEpochMs(value)).toISOString();
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      return new Date().toISOString();
    }

    const numeric = Number(trimmed);
    if (Number.isFinite(numeric)) {
      return new Date(toEpochMs(numeric)).toISOString();
    }

    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed)) {
      return new Date(parsed).toISOString();
    }
  }

  return new Date().toISOString();
};

const toOrderbookLevels = (value: unknown): OrderbookLevel[] => {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((level): OrderbookLevel | null => {
      if (!level) {
        return null;
      }

      if (Array.isArray(level)) {
        const price = Number(level[0]);
        const size = Number(level[1]);
        if (!Number.isFinite(price) || !Number.isFinite(size)) {
          return null;
        }

        return { price, size };
      }

      if (typeof level === 'object') {
        const raw = level as Record<string, unknown>;
        const price = Number(raw.price ?? raw.p);
        const size = Number(raw.size ?? raw.s ?? raw.quantity);
        if (!Number.isFinite(price) || !Number.isFinite(size)) {
          return null;
        }

        return { price, size };
      }

      return null;
    })
    .filter((level): level is OrderbookLevel => level !== null);
};

const sortOrderbookLevels = (levels: OrderbookLevel[], side: 'bid' | 'ask'): OrderbookLevel[] =>
  [...levels].sort((a, b) => {
    if (side === 'bid') {
      return b.price - a.price;
    }

    return a.price - b.price;
  });

export class PolymarketAdapter implements VenueAdapter {
  private readonly logger = createLogger('polymarket-adapter');
  private readonly gammaApiUrl: string;
  private readonly marketCache = new Map<string, ResolvedMarket>();
  private tradingClientPromise?: Promise<InitializedTradingClient>;

  constructor(private readonly config: PolymarketAdapterConfig) {
    this.gammaApiUrl = config.gammaApiUrl ?? DEFAULT_GAMMA_API_URL;

    this.logger.info('initialized adapter', {
      apiUrl: config.apiUrl,
      wsUrl: config.wsUrl,
      gammaApiUrl: this.gammaApiUrl,
      chainId: config.chainId,
      hasPrivateKey: Boolean(config.privateKey),
      hasProxyAddress: Boolean(config.proxyAddress),
      hasApiCreds: Boolean(config.apiKey && config.apiSecret && config.apiPassphrase),
      signatureType: config.signatureType,
    });
  }

  async listMarkets(filter?: MarketFilter): Promise<Market[]> {
    const searchText = filter?.search ? normalizeText(filter.search) : undefined;
    const expectedTags = filter?.tags?.map((tag) => normalizeText(tag)) ?? [];

    const resolvedById = new Map<string, ResolvedMarket>();

    for (let page = 0; page < MAX_MARKET_PAGES; page += 1) {
      const markets = await this.fetchMarketsPage(page * MARKET_PAGE_SIZE, MARKET_PAGE_SIZE, filter?.search);

      const resolvedPage = markets
        .map((market) => toResolvedMarket(market))
        .filter((market): market is ResolvedMarket => market !== null)
        .filter((market) => !searchText || market.queryText.includes(searchText))
        .filter((market) => {
          if (expectedTags.length === 0) {
            return true;
          }

          return expectedTags.every((tag) => market.tags.includes(tag));
        });

      for (const entry of resolvedPage) {
        this.cacheMarket(entry);
        resolvedById.set(entry.market.id, entry);
      }

      if (markets.length < MARKET_PAGE_SIZE) {
        break;
      }
    }

    return Array.from(resolvedById.values()).map((entry) => entry.market);
  }

  async subscribeOrderbook(
    marketId: string,
    handler: (snapshot: OrderbookSnapshot) => void,
  ): Promise<() => void> {
    return this.subscribeMarketChannel(marketId, (event) => {
      const eventType = String(event.event_type ?? event.type ?? '').toLowerCase();
      if (eventType !== 'book') {
        return;
      }

      const bids = sortOrderbookLevels(toOrderbookLevels(event.bids ?? event.buys), 'bid');
      const asks = sortOrderbookLevels(toOrderbookLevels(event.asks ?? event.sells), 'ask');

      handler({
        marketId,
        timestamp: normalizeEventTimestamp(event.timestamp ?? event.ts),
        bids,
        asks,
      });
    });
  }

  async subscribeTrades(marketId: string, handler: (trade: TradeTick) => void): Promise<() => void> {
    return this.subscribeMarketChannel(marketId, (event) => {
      const eventType = String(event.event_type ?? event.type ?? '').toLowerCase();
      if (eventType !== 'last_trade_price' && eventType !== 'trade') {
        return;
      }

      const price = Number(event.price ?? event.last_trade_price);
      if (!Number.isFinite(price)) {
        return;
      }

      const rawSide = String(event.side ?? '').toLowerCase();
      const side: 'buy' | 'sell' = rawSide === 'sell' ? 'sell' : 'buy';

      handler({
        marketId,
        timestamp: normalizeEventTimestamp(event.timestamp ?? event.ts),
        price,
        size: Number(event.size ?? event.amount ?? 0),
        side,
      });
    });
  }

  async placeOrder(order: PlaceOrderRequest): Promise<OpenOrder> {
    this.requireTradingCredentials();

    const market = await this.resolveMarket(order.marketId);
    const tokenId = order.outcome === 'yes' ? market.market.yesToken : market.market.noToken;

    if (!tokenId) {
      throw new Error(`No ${order.outcome.toUpperCase()} token found for market '${order.marketId}'.`);
    }

    const { client, module } = await this.getTradingClient();

    const tickSize = await client.getTickSize(tokenId);
    const negRisk = await client.getNegRisk(tokenId);

    const response = await client.createAndPostOrder(
      {
        tokenID: tokenId,
        price: order.price,
        side: order.side === 'buy' ? module.Side.BUY : module.Side.SELL,
        size: order.size,
      },
      {
        tickSize,
        negRisk,
      },
      module.OrderType.GTC,
    );

    const status = this.normalizeOrderStatus(String(response.status ?? 'open'));
    const success = response.success !== false;

    const placedOrder: OpenOrder = {
      id: String(response.orderID ?? order.clientOrderId ?? `local-${Date.now()}`),
      marketId: market.market.id,
      side: order.side,
      price: order.price,
      size: order.size,
      status: success ? status : 'rejected',
      createdAt: new Date().toISOString(),
    };

    if (!success) {
      this.logger.warn('live order rejected by venue', {
        marketId: order.marketId,
        outcome: order.outcome,
        side: order.side,
        price: order.price,
        size: order.size,
        errorMsg: response.errorMsg,
      });
    } else {
      this.logger.info('live order submitted', {
        marketId: order.marketId,
        outcome: order.outcome,
        side: order.side,
        price: order.price,
        size: order.size,
        orderId: placedOrder.id,
        status: placedOrder.status,
      });
    }

    return placedOrder;
  }

  async cancelOrder(orderId: string): Promise<void> {
    this.requireTradingCredentials();

    const { client } = await this.getTradingClient();
    await client.cancelOrder({ orderID: orderId });

    this.logger.info('live order cancellation requested', { orderId });
  }

  async getOpenOrders(): Promise<OpenOrder[]> {
    this.requireTradingCredentials();

    const { client } = await this.getTradingClient();
    const payload = await client.getOpenOrders(undefined, true);

    const rows = this.unwrapArrayPayload(payload)
      .map((row) => this.toCoreOpenOrder(row as ClobOpenOrderLike))
      .filter((row): row is OpenOrder => row !== null);

    return rows;
  }

  async getPositions(): Promise<Position[]> {
    this.requireTradingCredentials();

    const { client } = await this.getTradingClient();
    const payload = await client.getTrades(
      {
        maker_address: this.config.proxyAddress,
      },
      true,
    );

    const rows = this.unwrapArrayPayload(payload) as ClobTradeLike[];
    const accumulators = new Map<string, PositionAccumulator>();

    for (const trade of rows) {
      const marketId = String(trade.market ?? trade.asset_id ?? '');
      const side = String(trade.side ?? '').toUpperCase();
      const outcome = String(trade.outcome ?? '').toLowerCase();
      const size = Number(trade.size);
      const price = Number(trade.price);

      if (!marketId || !Number.isFinite(size) || size <= 0 || !Number.isFinite(price)) {
        continue;
      }

      const isYesOutcome = outcome === 'yes' || outcome === 'up';
      const isNoOutcome = outcome === 'no' || outcome === 'down';

      if (!isYesOutcome && !isNoOutcome) {
        continue;
      }

      const direction = side === 'SELL' ? -1 : 1;
      const signedSize = direction * size;

      const accumulator = accumulators.get(marketId) ?? {
        marketId,
        yesSize: 0,
        noSize: 0,
        yesNotionalAbs: 0,
        yesQtyAbs: 0,
        noNotionalAbs: 0,
        noQtyAbs: 0,
      };

      if (isYesOutcome) {
        accumulator.yesSize += signedSize;
        accumulator.yesQtyAbs += size;
        accumulator.yesNotionalAbs += Math.abs(size * price);
      } else {
        accumulator.noSize += signedSize;
        accumulator.noQtyAbs += size;
        accumulator.noNotionalAbs += Math.abs(size * price);
      }

      accumulators.set(marketId, accumulator);
    }

    return Array.from(accumulators.values())
      .map((entry) => {
        const yesAvg = entry.yesQtyAbs > 0 ? entry.yesNotionalAbs / entry.yesQtyAbs : 0;
        const noAvg = entry.noQtyAbs > 0 ? entry.noNotionalAbs / entry.noQtyAbs : 0;

        const avgEntryPrice =
          entry.yesQtyAbs + entry.noQtyAbs > 0
            ? (entry.yesNotionalAbs + entry.noNotionalAbs) / (entry.yesQtyAbs + entry.noQtyAbs)
            : 0;

        return {
          marketId: entry.marketId,
          yesSize: entry.yesSize,
          noSize: entry.noSize,
          avgEntryPrice: Number.isFinite(avgEntryPrice) ? avgEntryPrice : Math.max(yesAvg, noAvg),
          unrealizedPnl: 0,
        } as Position;
      })
      .filter((position) => Math.abs(position.yesSize) > 0 || Math.abs(position.noSize) > 0);
  }

  private requireTradingCredentials(): void {
    if (!this.config.privateKey || !this.config.proxyAddress) {
      throw new Error('Live trading credentials are missing. Set POLYMARKET_PRIVATE_KEY and POLYMARKET_PROXY_ADDRESS.');
    }
  }

  private resolveApiCreds(): ApiKeyCreds | undefined {
    if (!this.config.apiKey || !this.config.apiSecret || !this.config.apiPassphrase) {
      return undefined;
    }

    return {
      key: this.config.apiKey,
      secret: this.config.apiSecret,
      passphrase: this.config.apiPassphrase,
    };
  }

  private async loadTradingModules(): Promise<{
    clobModule: ClobRuntimeModule;
    walletModule: {
      Wallet: new (privateKey: string) => unknown;
    };
  }> {
    const [clobLoaded, walletLoaded] = await Promise.all([
      importDynamic('@polymarket/clob-client'),
      importDynamic('@ethersproject/wallet'),
    ]);

    return {
      clobModule: clobLoaded as ClobRuntimeModule,
      walletModule: walletLoaded as { Wallet: new (privateKey: string) => unknown },
    };
  }

  private async getTradingClient(): Promise<InitializedTradingClient> {
    if (this.tradingClientPromise) {
      return this.tradingClientPromise;
    }

    this.tradingClientPromise = this.initializeTradingClient();

    try {
      return await this.tradingClientPromise;
    } catch (error) {
      this.tradingClientPromise = undefined;
      throw error;
    }
  }

  private async initializeTradingClient(): Promise<InitializedTradingClient> {
    this.requireTradingCredentials();

    const { clobModule, walletModule } = await this.loadTradingModules();
    const signer = new walletModule.Wallet(this.config.privateKey as string);
    const signatureType = this.config.signatureType ?? (this.config.proxyAddress ? 1 : 0);

    const warmupClient = new clobModule.ClobClient(
      this.config.apiUrl,
      this.config.chainId,
      signer,
      undefined,
      signatureType,
      this.config.proxyAddress,
      undefined,
      undefined,
      undefined,
      undefined,
      true,
      undefined,
      true,
    );

    const creds = this.resolveApiCreds() ?? (await warmupClient.createOrDeriveApiKey());

    const client = new clobModule.ClobClient(
      this.config.apiUrl,
      this.config.chainId,
      signer,
      creds,
      signatureType,
      this.config.proxyAddress,
      undefined,
      undefined,
      undefined,
      undefined,
      true,
      undefined,
      true,
    );

    this.logger.info('live trading client initialized', {
      chainId: this.config.chainId,
      signatureType,
      usingProvidedApiCreds: Boolean(this.resolveApiCreds()),
    });

    return {
      client,
      module: clobModule,
    };
  }

  private normalizeOrderStatus(raw: string): OpenOrder['status'] {
    const normalized = raw.toLowerCase();

    if (normalized.includes('cancel')) {
      return 'cancelled';
    }

    if (normalized.includes('fill') || normalized.includes('match')) {
      return 'filled';
    }

    if (normalized.includes('reject') || normalized.includes('error') || normalized.includes('fail')) {
      return 'rejected';
    }

    return 'open';
  }

  private toCoreOpenOrder(row: ClobOpenOrderLike): OpenOrder | null {
    const id = String(row.id ?? '').trim();
    if (!id) {
      return null;
    }

    const originalSize = Number(row.original_size ?? row.size ?? 0);
    const matchedSize = Number(row.size_matched ?? 0);

    const size = Number.isFinite(originalSize)
      ? Math.max(originalSize - (Number.isFinite(matchedSize) ? matchedSize : 0), 0)
      : 0;

    const sideRaw = String(row.side ?? '').toUpperCase();
    const side: 'buy' | 'sell' = sideRaw === 'SELL' ? 'sell' : 'buy';

    const createdRaw = row.created_at;
    const createdMs = Number(createdRaw);
    const createdAt = Number.isFinite(createdMs)
      ? new Date(createdMs > 1_000_000_000_000 ? createdMs : createdMs * 1_000).toISOString()
      : new Date().toISOString();

    return {
      id,
      marketId: String(row.market ?? row.asset_id ?? 'unknown'),
      side,
      price: Number(row.price ?? 0),
      size,
      status: this.normalizeOrderStatus(String(row.status ?? 'open')),
      createdAt,
    };
  }

  private unwrapArrayPayload(payload: unknown): unknown[] {
    if (Array.isArray(payload)) {
      return payload;
    }

    if (!payload || typeof payload !== 'object') {
      return [];
    }

    const candidate = payload as Record<string, unknown>;

    if (Array.isArray(candidate.data)) {
      return candidate.data;
    }

    if (Array.isArray(candidate.orders)) {
      return candidate.orders;
    }

    if (Array.isArray(candidate.trades)) {
      return candidate.trades;
    }

    return [];
  }

  private cacheMarket(entry: ResolvedMarket): void {
    this.marketCache.set(entry.market.id, entry);
    this.marketCache.set(entry.market.slug, entry);
    if (entry.market.yesToken) {
      this.marketCache.set(entry.market.yesToken, entry);
    }
    if (entry.market.noToken) {
      this.marketCache.set(entry.market.noToken, entry);
    }
  }

  private async subscribeMarketChannel(
    marketId: string,
    onEvent: (event: Record<string, unknown>) => void,
  ): Promise<() => void> {
    const market = await this.resolveMarket(marketId);

    if (!market.market.yesToken) {
      throw new Error(`No YES token found for market '${marketId}'.`);
    }

    const streamUrl = marketStreamUrl(this.config.wsUrl);
    const state: SubscriptionState = {
      stopped: false,
      reconnectAttempts: 0,
    };

    const connect = (): void => {
      if (state.stopped) {
        return;
      }

      const ws = new WebSocket(streamUrl);
      state.ws = ws;

      ws.on('open', () => {
        state.reconnectAttempts = 0;
        const subscribePayload = {
          type: 'market',
          assets_ids: [market.market.yesToken],
        };
        ws.send(JSON.stringify(subscribePayload));
        this.logger.info('subscribed to market stream', {
          marketId,
          assetId: market.market.yesToken,
          streamUrl,
        });
      });

      ws.on('message', (data: RawData) => {
        const payloads = parseWsPayload(data);
        for (const payload of payloads) {
          if (!payload || typeof payload !== 'object') {
            continue;
          }

          onEvent(payload as Record<string, unknown>);
        }
      });

      ws.on('error', (error: Error) => {
        this.logger.error('market stream websocket error', {
          marketId,
          error: String(error),
        });
      });

      ws.on('close', () => {
        if (state.stopped) {
          return;
        }

        state.reconnectAttempts += 1;
        const backoffMs = Math.min(1_000 * 2 ** state.reconnectAttempts, MAX_RECONNECT_DELAY_MS);
        this.logger.warn('market stream disconnected; scheduling reconnect', {
          marketId,
          reconnectAttempts: state.reconnectAttempts,
          backoffMs,
        });

        state.reconnectTimer = setTimeout(connect, backoffMs);
      });
    };

    connect();

    return async () => {
      state.stopped = true;
      if (state.reconnectTimer) {
        clearTimeout(state.reconnectTimer);
      }

      if (state.ws && state.ws.readyState === WebSocket.OPEN) {
        state.ws.close();
      }

      this.logger.info('market stream unsubscribed', { marketId });
    };
  }

  private async resolveMarket(marketId: string): Promise<ResolvedMarket> {
    const cached = this.marketCache.get(marketId);
    if (cached) {
      return cached;
    }

    const queries = [
      encodeQuery({ condition_ids: marketId, limit: 1 }),
      encodeQuery({ id: marketId, limit: 1 }),
      encodeQuery({ slug: marketId, limit: 1 }),
      encodeQuery({ search: marketId, limit: 25 }),
    ];

    for (const query of queries) {
      const url = `${this.gammaApiUrl}/markets${query}`;
      const response = await fetch(url);
      if (!response.ok) {
        continue;
      }

      const payload = (await response.json()) as unknown;
      if (!Array.isArray(payload)) {
        continue;
      }

      const resolved = payload
        .map((entry) => toResolvedMarket(entry as GammaMarketRaw))
        .filter((entry): entry is ResolvedMarket => entry !== null);

      for (const market of resolved) {
        this.cacheMarket(market);
      }

      const exact =
        resolved.find((entry) => entry.market.id === marketId || entry.market.slug === marketId) ??
        resolved[0];

      if (exact) {
        return exact;
      }
    }

    throw new Error(`Unable to resolve market '${marketId}' from Gamma API.`);
  }

  private async fetchMarketsPage(offset: number, limit: number, search?: string): Promise<GammaMarketRaw[]> {
    const query = encodeQuery({
      limit,
      offset,
      closed: false,
      active: true,
      archived: false,
      search,
    });

    const url = `${this.gammaApiUrl}/markets${query}`;
    const response = await fetch(url);

    if (!response.ok) {
      throw new Error(`Failed to fetch markets from Gamma API (${response.status}).`);
    }

    const payload = (await response.json()) as unknown;
    if (!Array.isArray(payload)) {
      throw new Error('Unexpected Gamma API markets response shape.');
    }

    return payload as GammaMarketRaw[];
  }
}

export const __internal = {
  parseArrayField,
  parseOutcomeTokenMap,
  toOrderbookLevels,
  toResolvedMarket,
  marketStreamUrl,
  normalizeEventTimestamp,
};





