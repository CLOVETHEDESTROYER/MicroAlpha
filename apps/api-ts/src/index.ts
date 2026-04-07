import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import path from 'node:path';

import { createLogger } from '@microalpha/core';
import { Client } from 'pg';

import { renderDashboardHtml } from './dashboard';
import {
  type BtcLivePriceSummary,
  type CurrentDecisionSummary,
  type HealthPayload,
  type MetricsProvider,
  type PnlWindowSummary,
  type StatusPayload,
  createRedisMetricsProviderFromEnv,
} from './metricsProvider';

const logger = createLogger('api-ts');

interface ApiServerConfig {
  backtestResultsPath: string;
  postgresConnectionString: string;
  cyclesDefaultLimit: number;
  cyclesMaxLimit: number;
  cyclesFetcher: CyclesFetcher;
  blotterDefaultLimit: number;
  blotterMaxLimit: number;
  blotterFetcher: BlotterFetcher;
  currentDecisionFetcher: CurrentDecisionFetcher;
  pnlWindowsFetcher: PnlWindowsFetcher;
  btcLivePriceFetcher: BtcLivePriceFetcher;
  enrichmentCacheMs: number;
}

interface AutoRetrainStatusSummary {
  auto_retrain_watch_enabled: boolean;
  auto_retrain_watch_running: boolean;
  auto_retrain_poll_seconds: number;
  auto_retrain_min_new_cycles: number;
  auto_retrain_last_retrain_at: string | null;
  auto_retrain_last_model_version: string | null;
  auto_retrain_last_run_outcome: string | null;
  auto_retrain_last_error: string | null;
  auto_retrain_last_cycle_ts: string | null;
  auto_retrain_cycles_since_retrain: number | null;
}

const defaultBacktestResultsPath = (): string =>
  path.resolve(__dirname, '../../../research/artifacts/backtest_results.json');

const defaultAutoRetrainStatePath = (): string =>
  path.resolve(__dirname, '../../../research/artifacts/runtime-backups/auto_retrain_state.json');

const defaultPostgresConnectionString = (env: NodeJS.ProcessEnv): string => {
  if (env.POSTGRES_URL) {
    return env.POSTGRES_URL;
  }

  const host = env.POSTGRES_HOST ?? 'localhost';
  const port = env.POSTGRES_PORT ?? '5432';
  const database = env.POSTGRES_DB ?? 'microalpha';
  const user = env.POSTGRES_USER ?? 'microalpha';
  const password = env.POSTGRES_PASSWORD ?? 'microalpha';

  return `postgresql://${user}:${password}@${host}:${port}/${database}`;
};

const writeJson = (res: ServerResponse, statusCode: number, body: unknown): void => {
  res.statusCode = statusCode;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(body));
};

const writeHtml = (res: ServerResponse, statusCode: number, body: string): void => {
  res.statusCode = statusCode;
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.end(body);
};

const readBacktestResults = async (backtestResultsPath: string): Promise<unknown | null> => {
  try {
    const contents = await readFile(backtestResultsPath, 'utf-8');
    return JSON.parse(contents) as unknown;
  } catch (error) {
    if (
      error
      && typeof error === 'object'
      && 'code' in error
      && (error as NodeJS.ErrnoException).code === 'ENOENT'
    ) {
      return null;
    }

    throw error;
  }
};

const envFlag = (value: string | undefined, fallback: boolean): boolean => {
  if (!value) {
    return fallback;
  }

  const normalized = value.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) {
    return true;
  }

  if (['0', 'false', 'no', 'off'].includes(normalized)) {
    return false;
  }

  return fallback;
};

const envPositiveInt = (value: string | undefined, fallback: number): number => {
  const parsed = Number.parseInt(value ?? '', 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }

  return parsed;
};

const readAutoRetrainStatus = async (): Promise<AutoRetrainStatusSummary> => {
  const watchEnabled = envFlag(process.env.AUTO_RETRAIN_WATCH_ENABLED, true);
  const pollSeconds = envPositiveInt(process.env.AUTO_RETRAIN_POLL_SECONDS, 120);
  const minNewCycles = envPositiveInt(process.env.AUTO_RETRAIN_MIN_NEW_CYCLES, 50);

  const fallback: AutoRetrainStatusSummary = {
    auto_retrain_watch_enabled: watchEnabled,
    auto_retrain_watch_running: false,
    auto_retrain_poll_seconds: pollSeconds,
    auto_retrain_min_new_cycles: minNewCycles,
    auto_retrain_last_retrain_at: null,
    auto_retrain_last_model_version: null,
    auto_retrain_last_run_outcome: null,
    auto_retrain_last_error: null,
    auto_retrain_last_cycle_ts: null,
    auto_retrain_cycles_since_retrain: null,
  };

  try {
    const raw = await readFile(defaultAutoRetrainStatePath(), 'utf-8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const updatedAt = typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null;
    const updatedAtMs = updatedAt ? Date.parse(updatedAt) : Number.NaN;
    const heartbeatTtlMs = Math.max((pollSeconds * 2 * 1000) + 15_000, 60_000);
    const running = watchEnabled && Number.isFinite(updatedAtMs) && ((Date.now() - updatedAtMs) <= heartbeatTtlMs);

    const lastSeenCycleCount = Number(parsed.lastSeenCycleCount);
    const lastRetrainCycleCount = Number(parsed.lastRetrainCycleCount);
    const cyclesSinceRetrain =
      Number.isFinite(lastSeenCycleCount) && Number.isFinite(lastRetrainCycleCount)
        ? Math.max(0, lastSeenCycleCount - lastRetrainCycleCount)
        : null;

    return {
      auto_retrain_watch_enabled: watchEnabled,
      auto_retrain_watch_running: running,
      auto_retrain_poll_seconds: pollSeconds,
      auto_retrain_min_new_cycles: minNewCycles,
      auto_retrain_last_retrain_at: typeof parsed.lastRetrainAt === 'string' ? parsed.lastRetrainAt : null,
      auto_retrain_last_model_version: typeof parsed.lastModelVersion === 'string' ? parsed.lastModelVersion : null,
      auto_retrain_last_run_outcome: typeof parsed.lastRunOutcome === 'string' ? parsed.lastRunOutcome : null,
      auto_retrain_last_error: typeof parsed.lastError === 'string' ? parsed.lastError : null,
      auto_retrain_last_cycle_ts: typeof parsed.lastCycleTs === 'string' ? parsed.lastCycleTs : null,
      auto_retrain_cycles_since_retrain: cyclesSinceRetrain,
    };
  } catch (error) {
    if (
      error
      && typeof error === 'object'
      && 'code' in error
      && (error as NodeJS.ErrnoException).code === 'ENOENT'
    ) {
      return fallback;
    }

    logger.warn('failed to read auto-retrain state', {
      error: error instanceof Error ? error.message : String(error),
    });
    return fallback;
  }
};

interface SettledCycleRecord {
  timestamp: string;
  market_id: string;
  slug: string;
  outcome: 'yes' | 'no';
  traded: boolean;
  pnl: number;
  won: boolean;
}

interface TradeBlotterRecord {
  timestamp: string;
  market_id: string;
  slug: string;
  action: string;
  signal_reason: string;
  execution_reason: string;
  executed: boolean;
  edge: number;
  p_up: number;
  yes_mid: number;
  yes_spread: number;
  liq_score: number;
  time_to_expiry_seconds: number;
  fill_price: number | null;
  notional: number | null;
  size: number | null;
  conviction_score: number | null;
  exploration_trade: boolean;
  forced_cadence_trade: boolean;
}

type CyclesFetcher = (limit: number) => Promise<SettledCycleRecord[]>;
type BlotterFetcher = (limit: number) => Promise<TradeBlotterRecord[]>;
type CurrentDecisionFetcher = (marketId: string | null) => Promise<CurrentDecisionSummary | null>;
type PnlWindowsFetcher = () => Promise<PnlWindowSummary[]>;
type BtcLivePriceFetcher = (status: StatusPayload) => Promise<BtcLivePriceSummary | null>;

interface PnlWindowsAggregateRow {
  pnl_1h: string;
  trades_1h: number;
  wins_1h: number;
  pnl_5h: string;
  trades_5h: number;
  wins_5h: number;
  pnl_24h: string;
  trades_24h: number;
  wins_24h: number;
  pnl_all: string;
  trades_all: number;
  wins_all: number;
}

interface PolymarketMarketSummary {
  conditionId?: string;
  condition_id?: string;
  slug?: string;
  resolutionSource?: string;
}

const normalizeLimit = (url: URL, defaultLimit: number, maxLimit: number): number => {
  const raw = Number(url.searchParams.get('limit'));
  if (!Number.isFinite(raw) || raw <= 0) {
    return defaultLimit;
  }

  return Math.min(Math.floor(raw), maxLimit);
};

const fetchCyclesFromPostgres = async (
  postgresConnectionString: string,
  limit: number,
): Promise<SettledCycleRecord[]> => {
  const client = new Client({
    connectionString: postgresConnectionString,
  });

  await client.connect();

  try {
    const result = await client.query<{
      timestamp: Date;
      market_id: string;
      slug: string;
      outcome: string;
      traded: boolean;
      pnl: string;
      won: boolean;
    }>(
      `
        SELECT
          timestamp,
          meta_json->>'marketId' AS market_id,
          COALESCE(meta_json->>'slug', '') AS slug,
          lower(meta_json->>'outcome') AS outcome,
          COALESCE((meta_json->>'traded')::boolean, false) AS traded,
          COALESCE((meta_json->>'pnl')::numeric, 0)::text AS pnl,
          COALESCE((meta_json->>'won')::boolean, false) AS won
        FROM bot_events
        WHERE service = 'paper-trader'
          AND message = 'paper-market-cycle-resolved'
        ORDER BY timestamp DESC
        LIMIT $1
      `,
      [limit],
    );

    return result.rows.map((row) => ({
      timestamp: row.timestamp.toISOString(),
      market_id: row.market_id,
      slug: row.slug,
      outcome: row.outcome === 'yes' ? 'yes' : 'no',
      traded: row.traded,
      pnl: Number(row.pnl),
      won: row.won,
    }));
  } finally {
    await client.end();
  }
};

const fetchBlotterFromPostgres = async (
  postgresConnectionString: string,
  limit: number,
): Promise<TradeBlotterRecord[]> => {
  const client = new Client({
    connectionString: postgresConnectionString,
  });

  await client.connect();

  try {
    const result = await client.query<{
      timestamp: Date;
      market_id: string;
      slug: string | null;
      action: string | null;
      signal_reason: string | null;
      execution_reason: string | null;
      executed: boolean;
      edge: string | null;
      p_up: string | null;
      yes_mid: string | null;
      yes_spread: string | null;
      liq_score: string | null;
      time_to_expiry_seconds: string | null;
      fill_price: string | null;
      notional: string | null;
      size: string | null;
      conviction_score: string | null;
      exploration_trade: boolean;
      forced_cadence_trade: boolean;
    }>(
      `
        SELECT
          be.timestamp,
          be.meta_json->>'marketId' AS market_id,
          COALESCE(m.slug, '') AS slug,
          be.meta_json->>'action' AS action,
          be.meta_json->>'signalReason' AS signal_reason,
          be.meta_json->>'reason' AS execution_reason,
          COALESCE((be.meta_json->>'executed')::boolean, false) AS executed,
          (be.meta_json->>'edge')::numeric::text AS edge,
          (be.meta_json->>'pUp')::numeric::text AS p_up,
          (be.meta_json->>'yesMid')::numeric::text AS yes_mid,
          (be.meta_json->>'yesSpread')::numeric::text AS yes_spread,
          (be.meta_json->>'liqScore')::numeric::text AS liq_score,
          (be.meta_json->>'timeToExpirySeconds')::numeric::text AS time_to_expiry_seconds,
          (be.meta_json->>'fillPrice')::numeric::text AS fill_price,
          (be.meta_json->>'notional')::numeric::text AS notional,
          (be.meta_json->>'size')::numeric::text AS size,
          (be.meta_json->>'convictionScore')::numeric::text AS conviction_score,
          COALESCE((be.meta_json->>'explorationTrade')::boolean, false) AS exploration_trade,
          COALESCE((be.meta_json->>'forcedCadenceTrade')::boolean, false) AS forced_cadence_trade
        FROM bot_events be
        LEFT JOIN markets m
          ON m.id = be.meta_json->>'marketId'
        WHERE be.service = 'paper-trader'
          AND be.message = 'paper-trade decision'
          AND COALESCE((be.meta_json->>'executed')::boolean, false) = true
        ORDER BY be.timestamp DESC
        LIMIT $1
      `,
      [limit],
    );

    return result.rows.map((row) => ({
      timestamp: row.timestamp.toISOString(),
      market_id: row.market_id,
      slug: row.slug ?? '',
      action: row.action ?? '',
      signal_reason: row.signal_reason ?? '',
      execution_reason: row.execution_reason ?? '',
      executed: row.executed,
      edge: Number(row.edge ?? 0),
      p_up: Number(row.p_up ?? 0),
      yes_mid: Number(row.yes_mid ?? 0),
      yes_spread: Number(row.yes_spread ?? 0),
      liq_score: Number(row.liq_score ?? 0),
      time_to_expiry_seconds: Number(row.time_to_expiry_seconds ?? 0),
      fill_price: row.fill_price === null ? null : Number(row.fill_price),
      notional: row.notional === null ? null : Number(row.notional),
      size: row.size === null ? null : Number(row.size),
      conviction_score: row.conviction_score === null ? null : Number(row.conviction_score),
      exploration_trade: row.exploration_trade,
      forced_cadence_trade: row.forced_cadence_trade,
    }));
  } finally {
    await client.end();
  }
};

const fetchCurrentDecisionFromPostgres = async (
  postgresConnectionString: string,
  marketId: string | null,
): Promise<CurrentDecisionSummary | null> => {
  if (!marketId) {
    return null;
  }

  const client = new Client({
    connectionString: postgresConnectionString,
  });

  await client.connect();

  try {
    const result = await client.query<{
      timestamp: Date;
      market_id: string;
      slug: string | null;
      action: string | null;
      signal_reason: string | null;
      execution_reason: string | null;
      executed: boolean;
      edge: string | null;
      p_up: string | null;
      yes_mid: string | null;
      yes_spread: string | null;
      liq_score: string | null;
      time_to_expiry_seconds: string | null;
      fill_price: string | null;
      notional: string | null;
      conviction_score: string | null;
      exploration_trade: boolean;
      forced_cadence_trade: boolean;
    }>(
      `
        SELECT
          be.timestamp,
          be.meta_json->>'marketId' AS market_id,
          COALESCE(m.slug, '') AS slug,
          be.meta_json->>'action' AS action,
          be.meta_json->>'signalReason' AS signal_reason,
          be.meta_json->>'reason' AS execution_reason,
          COALESCE((be.meta_json->>'executed')::boolean, false) AS executed,
          (be.meta_json->>'edge')::numeric::text AS edge,
          (be.meta_json->>'pUp')::numeric::text AS p_up,
          (be.meta_json->>'yesMid')::numeric::text AS yes_mid,
          (be.meta_json->>'yesSpread')::numeric::text AS yes_spread,
          (be.meta_json->>'liqScore')::numeric::text AS liq_score,
          (be.meta_json->>'timeToExpirySeconds')::numeric::text AS time_to_expiry_seconds,
          (be.meta_json->>'fillPrice')::numeric::text AS fill_price,
          (be.meta_json->>'notional')::numeric::text AS notional,
          (be.meta_json->>'convictionScore')::numeric::text AS conviction_score,
          COALESCE((be.meta_json->>'explorationTrade')::boolean, false) AS exploration_trade,
          COALESCE((be.meta_json->>'forcedCadenceTrade')::boolean, false) AS forced_cadence_trade
        FROM bot_events be
        LEFT JOIN markets m
          ON m.id = be.meta_json->>'marketId'
        WHERE be.service = 'paper-trader'
          AND be.message = 'paper-trade decision'
          AND be.meta_json->>'marketId' = $1
        ORDER BY be.timestamp DESC
        LIMIT 1
      `,
      [marketId],
    );

    const row = result.rows[0];
    if (!row) {
      return null;
    }

    return {
      timestamp: row.timestamp.toISOString(),
      market_id: row.market_id,
      slug: row.slug ?? '',
      action: row.action ?? '',
      signal_reason: row.signal_reason ?? '',
      execution_reason: row.execution_reason ?? '',
      executed: row.executed,
      edge: Number(row.edge ?? 0),
      p_up: Number(row.p_up ?? 0),
      yes_mid: Number(row.yes_mid ?? 0),
      yes_spread: Number(row.yes_spread ?? 0),
      liq_score: Number(row.liq_score ?? 0),
      time_to_expiry_seconds: Number(row.time_to_expiry_seconds ?? 0),
      fill_price: row.fill_price === null ? null : Number(row.fill_price),
      notional: row.notional === null ? null : Number(row.notional),
      conviction_score: row.conviction_score === null ? null : Number(row.conviction_score),
      exploration_trade: row.exploration_trade,
      forced_cadence_trade: row.forced_cadence_trade,
    };
  } finally {
    await client.end();
  }
};

const buildWindowSummary = (key: string, hours: number | null, pnl: number, trades: number, wins: number): PnlWindowSummary => {
  const losses = Math.max(0, trades - wins);
  const winRate = trades > 0 ? wins / trades : 0;
  return {
    key,
    hours,
    pnl,
    trades,
    wins,
    losses,
    win_rate: winRate,
  };
};

const fetchPnlWindowsFromPostgres = async (postgresConnectionString: string): Promise<PnlWindowSummary[]> => {
  const client = new Client({
    connectionString: postgresConnectionString,
  });

  await client.connect();

  try {
    const result = await client.query<PnlWindowsAggregateRow>(
      `
        SELECT
          COALESCE(SUM((meta_json->>'pnl')::numeric) FILTER (WHERE timestamp >= NOW() - INTERVAL '1 hour'), 0)::text AS pnl_1h,
          COALESCE(COUNT(*) FILTER (WHERE timestamp >= NOW() - INTERVAL '1 hour'), 0)::int AS trades_1h,
          COALESCE(COUNT(*) FILTER (
            WHERE timestamp >= NOW() - INTERVAL '1 hour'
              AND COALESCE((meta_json->>'won')::boolean, false)
          ), 0)::int AS wins_1h,
          COALESCE(SUM((meta_json->>'pnl')::numeric) FILTER (WHERE timestamp >= NOW() - INTERVAL '5 hours'), 0)::text AS pnl_5h,
          COALESCE(COUNT(*) FILTER (WHERE timestamp >= NOW() - INTERVAL '5 hours'), 0)::int AS trades_5h,
          COALESCE(COUNT(*) FILTER (
            WHERE timestamp >= NOW() - INTERVAL '5 hours'
              AND COALESCE((meta_json->>'won')::boolean, false)
          ), 0)::int AS wins_5h,
          COALESCE(SUM((meta_json->>'pnl')::numeric) FILTER (WHERE timestamp >= NOW() - INTERVAL '24 hours'), 0)::text AS pnl_24h,
          COALESCE(COUNT(*) FILTER (WHERE timestamp >= NOW() - INTERVAL '24 hours'), 0)::int AS trades_24h,
          COALESCE(COUNT(*) FILTER (
            WHERE timestamp >= NOW() - INTERVAL '24 hours'
              AND COALESCE((meta_json->>'won')::boolean, false)
          ), 0)::int AS wins_24h,
          COALESCE(SUM((meta_json->>'pnl')::numeric), 0)::text AS pnl_all,
          COALESCE(COUNT(*), 0)::int AS trades_all,
          COALESCE(COUNT(*) FILTER (WHERE COALESCE((meta_json->>'won')::boolean, false)), 0)::int AS wins_all
        FROM bot_events
        WHERE service = 'paper-trader'
          AND message = 'paper-pattern-outcome'
      `,
    );

    const row = result.rows[0];
    if (!row) {
      return [
        buildWindowSummary('1h', 1, 0, 0, 0),
        buildWindowSummary('5h', 5, 0, 0, 0),
        buildWindowSummary('24h', 24, 0, 0, 0),
        buildWindowSummary('all', null, 0, 0, 0),
      ];
    }

    return [
      buildWindowSummary('1h', 1, Number(row.pnl_1h), row.trades_1h, row.wins_1h),
      buildWindowSummary('5h', 5, Number(row.pnl_5h), row.trades_5h, row.wins_5h),
      buildWindowSummary('24h', 24, Number(row.pnl_24h), row.trades_24h, row.wins_24h),
      buildWindowSummary('all', null, Number(row.pnl_all), row.trades_all, row.wins_all),
    ];
  } finally {
    await client.end();
  }
};

const fetchPolymarketMarketSummary = async (conditionId: string): Promise<PolymarketMarketSummary | null> => {
  const gammaApiUrl = process.env.POLYMARKET_GAMMA_API_URL ?? 'https://gamma-api.polymarket.com';
  const url = `${gammaApiUrl}/markets?condition_ids=${encodeURIComponent(conditionId)}&limit=1`;
  const response = await fetch(url);
  if (!response.ok) {
    return null;
  }

  const payload = await response.json() as unknown;
  if (!Array.isArray(payload) || payload.length === 0 || typeof payload[0] !== 'object' || payload[0] === null) {
    return null;
  }

  return payload[0] as PolymarketMarketSummary;
};

const fetchCoinbaseBtcSpotUsd = async (): Promise<number | null> => {
  try {
    const response = await fetch('https://api.coinbase.com/v2/prices/BTC-USD/spot');
    if (!response.ok) {
      return null;
    }

    const payload = await response.json() as { data?: { amount?: string } };
    const amount = Number(payload.data?.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      return null;
    }

    return amount;
  } catch {
    return null;
  }
};

const fetchBtcLivePriceFromPolymarketContext = async (status: StatusPayload): Promise<BtcLivePriceSummary | null> => {
  const marketId = status.btc_tracker?.market_id ?? null;
  const marketSlug = status.btc_tracker?.slug ?? null;
  if (!marketId) {
    return null;
  }

  let resolutionSource: string | null = null;

  const market = await fetchPolymarketMarketSummary(marketId);
  resolutionSource = typeof market?.resolutionSource === 'string' ? market.resolutionSource : null;

  const priceUsd = await fetchCoinbaseBtcSpotUsd();
  if (!priceUsd) {
    return null;
  }

  return {
    price_usd: priceUsd,
    source: 'coinbase_spot',
    timestamp: new Date().toISOString(),
    polymarket_market_id: marketId,
    polymarket_slug: marketSlug,
    polymarket_resolution_source: resolutionSource,
  };
};

const routeRequest = async (
  req: IncomingMessage,
  res: ServerResponse,
  provider: MetricsProvider,
  config: ApiServerConfig,
): Promise<void> => {
  if (!req.url) {
    writeJson(res, 400, { error: 'missing path' });
    return;
  }

  const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
  const url = new URL(req.url, 'http://127.0.0.1');

  if (pathname === '/' || pathname === '/dashboard') {
    writeHtml(
      res,
      200,
      renderDashboardHtml({
        statusEndpoint: '/status',
        backtestEndpoint: '/backtest',
        cyclesEndpoint: '/cycles?limit=200',
        blotterEndpoint: '/blotter?limit=100',
      }),
    );
    return;
  }

  if (pathname === '/health') {
    const health = await provider.getHealth();
    writeJson(res, health.status === 'ok' ? 200 : 503, health);
    return;
  }

  if (pathname === '/status' || pathname === '/metrics') {
    const status = await provider.getStatus();
    const [pnlWindows, btcLivePrice, currentDecision, autoRetrainStatus] = await Promise.all([
      config.pnlWindowsFetcher().catch((error: unknown) => {
        logger.warn('failed to load pnl windows', {
          error: error instanceof Error ? error.message : String(error),
        });
        return [] as PnlWindowSummary[];
      }),
      config.btcLivePriceFetcher(status).catch((error: unknown) => {
        logger.warn('failed to load btc live price', {
          error: error instanceof Error ? error.message : String(error),
        });
        return null as BtcLivePriceSummary | null;
      }),
      config.currentDecisionFetcher(status.btc_tracker?.market_id ?? null).catch((error: unknown) => {
        logger.warn('failed to load current decision', {
          error: error instanceof Error ? error.message : String(error),
        });
        return null as CurrentDecisionSummary | null;
      }),
      readAutoRetrainStatus(),
    ]);

    writeJson(res, 200, {
      ...status,
      pnl_windows: pnlWindows,
      btc_live_price: btcLivePrice,
      current_decision: currentDecision,
      ...autoRetrainStatus,
    } as StatusPayload);
    return;
  }

  if (pathname === '/backtest') {
    const backtest = await readBacktestResults(config.backtestResultsPath);
    if (!backtest) {
      writeJson(res, 404, {
        error: 'backtest results not found',
        expected_path: config.backtestResultsPath,
      });
      return;
    }

    writeJson(res, 200, backtest);
    return;
  }

  if (pathname === '/cycles') {
    const limit = normalizeLimit(url, config.cyclesDefaultLimit, config.cyclesMaxLimit);
    const cycles = await config.cyclesFetcher(limit);
    writeJson(res, 200, {
      count: cycles.length,
      limit,
      cycles,
    });
    return;
  }

  if (pathname === '/blotter') {
    const limit = normalizeLimit(url, config.blotterDefaultLimit, config.blotterMaxLimit);
    const trades = await config.blotterFetcher(limit);
    writeJson(res, 200, {
      count: trades.length,
      limit,
      trades,
    });
    return;
  }

  writeJson(res, 404, { error: 'not found' });
};

export const createApiServer = (
  provider: MetricsProvider,
  overrides: Partial<ApiServerConfig> = {},
): Server => {
  const postgresConnectionString = overrides.postgresConnectionString ?? defaultPostgresConnectionString(process.env);
  const cyclesDefaultLimit = overrides.cyclesDefaultLimit ?? 200;
  const cyclesMaxLimit = overrides.cyclesMaxLimit ?? 500;
  const blotterDefaultLimit = overrides.blotterDefaultLimit ?? 100;
  const blotterMaxLimit = overrides.blotterMaxLimit ?? 500;
  const enrichmentCacheMs = overrides.enrichmentCacheMs ?? Number(process.env.API_ENRICHMENT_CACHE_MS ?? 5000);
  const cyclesFetcher: CyclesFetcher = overrides.cyclesFetcher
    ?? ((limit: number) => fetchCyclesFromPostgres(postgresConnectionString, limit));
  const blotterFetcher: BlotterFetcher = overrides.blotterFetcher
    ?? ((limit: number) => fetchBlotterFromPostgres(postgresConnectionString, limit));
  const currentDecisionFetcher: CurrentDecisionFetcher = overrides.currentDecisionFetcher
    ?? ((marketId: string | null) => fetchCurrentDecisionFromPostgres(postgresConnectionString, marketId));
  const basePnlWindowsFetcher: PnlWindowsFetcher = overrides.pnlWindowsFetcher
    ?? (() => fetchPnlWindowsFromPostgres(postgresConnectionString));
  const baseBtcLivePriceFetcher: BtcLivePriceFetcher = overrides.btcLivePriceFetcher
    ?? ((status: StatusPayload) => fetchBtcLivePriceFromPolymarketContext(status));

  let pnlWindowsCache: { expiresAt: number; value: PnlWindowSummary[] } = {
    expiresAt: 0,
    value: [],
  };
  let btcLivePriceCache: { expiresAt: number; marketId: string | null; value: BtcLivePriceSummary | null } = {
    expiresAt: 0,
    marketId: null,
    value: null,
  };

  const pnlWindowsFetcher: PnlWindowsFetcher = async () => {
    const now = Date.now();
    if (now < pnlWindowsCache.expiresAt) {
      return pnlWindowsCache.value;
    }

    const value = await basePnlWindowsFetcher();
    pnlWindowsCache = {
      expiresAt: now + enrichmentCacheMs,
      value,
    };
    return value;
  };

  const btcLivePriceFetcher: BtcLivePriceFetcher = async (status: StatusPayload) => {
    const marketId = status.btc_tracker?.market_id ?? null;
    const now = Date.now();
    if (now < btcLivePriceCache.expiresAt && marketId === btcLivePriceCache.marketId) {
      return btcLivePriceCache.value;
    }

    const value = await baseBtcLivePriceFetcher(status);
    btcLivePriceCache = {
      expiresAt: now + enrichmentCacheMs,
      marketId,
      value,
    };
    return value;
  };

  const config: ApiServerConfig = {
    backtestResultsPath: overrides.backtestResultsPath ?? defaultBacktestResultsPath(),
    postgresConnectionString,
    cyclesDefaultLimit,
    cyclesMaxLimit,
    cyclesFetcher,
    blotterDefaultLimit,
    blotterMaxLimit,
    blotterFetcher,
    currentDecisionFetcher,
    pnlWindowsFetcher,
    btcLivePriceFetcher,
    enrichmentCacheMs,
  };

  return createServer((req, res) => {
    void routeRequest(req, res, provider, config).catch((error: unknown) => {
      logger.error('api request failed', {
        error: error instanceof Error ? error.message : String(error),
      });

      const degraded: HealthPayload = {
        status: 'degraded',
        timestamp: new Date().toISOString(),
        redis_connected: false,
        metrics_mode: 'none',
        metrics_age_seconds: null,
      };

      writeJson(res, 500, degraded);
    });
  });
};

const start = async (): Promise<void> => {
  const port = Number(process.env.METRICS_PORT ?? 8080);
  const provider = await createRedisMetricsProviderFromEnv(process.env);
  const server = createApiServer(provider, {
    backtestResultsPath: process.env.BACKTEST_RESULTS_PATH ?? defaultBacktestResultsPath(),
  });

  const shutdown = async (): Promise<void> => {
    await provider.close();

    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }

        resolve();
      });
    });
  };

  process.once('SIGINT', () => {
    void shutdown();
  });

  process.once('SIGTERM', () => {
    void shutdown();
  });

  server.listen(port, () => {
    logger.info('metrics API listening', { port });
  });
};

if (require.main === module) {
  start().catch((error: unknown) => {
    logger.error('metrics API failed to start', {
      error: error instanceof Error ? error.message : String(error),
    });
    process.exitCode = 1;
  });
}
