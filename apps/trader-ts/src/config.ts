import path from 'node:path';

export interface TraderRuntimeConfig {
  tradingMode: 'paper' | 'live';
  liveTradingEnabled: boolean;
  redisUrl: string;
  postgresConnectionString: string;
  modelArtifactPath: string;
  batchIntervalSeconds: number;
  redisReadBlockMs: number;
  redisReadCount: number;
  maxBatchSize: number;
  featureIntervalSeconds: number;
  featureRedisTtlSeconds: number;
  featureLiqDepthTarget: number;
  featuresPgEnabled: boolean;
  signalPollMs: number;
  signalMaxSpread: number;
  signalMinEdgeOverride?: number;
  signalMinLiqScoreOverride?: number;
  signalFeeRate: number;
  signalSlippageBps: number;
  signalUseCostFloor: boolean;
  signalCostFloorMultiplier: number;
  signalMinExpectedEdgeBuffer: number;
  signalBuyYesEdgeMultiplier: number;
  signalBuyNoEdgeMultiplier: number;
  signalBuyNoMinAbsEdge: number;
  signalExtremeContrarianMidThreshold: number;
  paperTradeSize: number;
  paperMinTradeNotionalUsd: number;
  paperTargetTradeNotionalUsd: number;
  polymarketMinOrderNotionalUsd: number;
  paperSlippageBps: number;
  paperInitialCapital: number;
  paperTradeCooldownSeconds: number;
  paperMetricsKey: string;
  paperMetricsTtlSeconds: number;
  paperMetricsLogIntervalSeconds: number;
  marketDiscoveryIntervalSeconds: number;
  liveStaleOrderTimeoutSeconds: number;
  liveReconcileIntervalSeconds: number;
  liveMetricsKey: string;
  liveMetricsTtlSeconds: number;
  riskMaxDailyLossPct: number;
  riskMaxPositionPctPerMarket: number;
  riskMaxTotalExposurePct: number;
  riskKillSwitchWindowSeconds: number;
  riskKillSwitchWsDisconnectThreshold: number;
  riskKillSwitchOrderRejectThreshold: number;
  riskKillSwitchLatencySpikeThreshold: number;
  riskKillSwitchCooldownSeconds: number;
  riskLatencySpikeMs: number;
  riskWsStaleMs: number;
  streamMarkets: string;
  streamOrderbookTop: string;
  streamTrades: string;
  streamBotEvents: string;
}

const envNumber = (value: string | undefined, fallback: number): number => {
  if (!value) {
    return fallback;
  }

  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }

  return parsed;
};

const envOptionalNumber = (value: string | undefined): number | undefined => {
  if (!value) {
    return undefined;
  }

  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return undefined;
  }

  return parsed;
};

const envNonNegativeNumber = (value: string | undefined, fallback: number): number => {
  if (!value) {
    return fallback;
  }

  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return fallback;
  }

  return parsed;
};

const envBoolean = (value: string | undefined, fallback: boolean): boolean => {
  if (!value) {
    return fallback;
  }

  const normalized = value.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1' || normalized === 'yes') {
    return true;
  }

  if (normalized === 'false' || normalized === '0' || normalized === 'no') {
    return false;
  }

  return fallback;
};

const resolveTradingMode = (value: string | undefined): 'paper' | 'live' => {
  if (!value) {
    return 'paper';
  }

  return value.trim().toLowerCase() === 'live' ? 'live' : 'paper';
};

const buildRedisUrl = (env: NodeJS.ProcessEnv): string => {
  if (env.REDIS_URL) {
    return env.REDIS_URL;
  }

  const host = env.REDIS_HOST ?? 'localhost';
  const port = env.REDIS_PORT ?? '6379';
  return `redis://${host}:${port}`;
};

const buildPostgresConnectionString = (env: NodeJS.ProcessEnv): string => {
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

export const loadRuntimeConfig = (env: NodeJS.ProcessEnv): TraderRuntimeConfig => {
  const riskMaxPositionPctPerMarket = envNumber(env.RISK_MAX_POSITION_PCT_PER_MARKET, 0.02);
  const riskMaxTotalExposurePct = envNumber(env.RISK_MAX_TOTAL_EXPOSURE_PCT, 0.1);
  const defaultArtifactPath = path.resolve(__dirname, '../../../research/artifacts/model.json');

  return {
    tradingMode: resolveTradingMode(env.TRADING_MODE),
    liveTradingEnabled: envBoolean(env.LIVE_TRADING, false),
    redisUrl: buildRedisUrl(env),
    postgresConnectionString: buildPostgresConnectionString(env),
    modelArtifactPath: env.MODEL_ARTIFACT_PATH ?? defaultArtifactPath,
    batchIntervalSeconds: envNumber(env.BATCH_INTERVAL_SECONDS, 5),
    redisReadBlockMs: envNumber(env.REDIS_READ_BLOCK_MS, 1000),
    redisReadCount: envNumber(env.REDIS_READ_COUNT, 200),
    maxBatchSize: envNumber(env.MAX_BATCH_SIZE, 2000),
    featureIntervalSeconds: envNumber(env.FEATURE_INTERVAL_SECONDS, 1),
    featureRedisTtlSeconds: envNumber(env.FEATURE_REDIS_TTL_SECONDS, 120),
    featureLiqDepthTarget: envNumber(env.FEATURE_LIQ_DEPTH_TARGET, 500),
    featuresPgEnabled: envBoolean(env.FEATURES_PG_ENABLED, false),
    signalPollMs: envNumber(env.SIGNAL_POLL_MS, 1000),
    signalMaxSpread: envNumber(env.SIGNAL_MAX_SPREAD, 0.06),
    signalMinEdgeOverride: envOptionalNumber(env.SIGNAL_MIN_EDGE),
    signalMinLiqScoreOverride: envOptionalNumber(env.SIGNAL_MIN_LIQ_SCORE),
    signalFeeRate: envNumber(env.SIGNAL_FEE_RATE, 0.002),
    signalSlippageBps: envNumber(env.SIGNAL_SLIPPAGE_BPS, envNumber(env.PAPER_SLIPPAGE_BPS, 5)),
    signalUseCostFloor: envBoolean(env.SIGNAL_USE_COST_FLOOR, true),
    signalCostFloorMultiplier: Math.max(1, envNumber(env.SIGNAL_COST_FLOOR_MULTIPLIER, 1.25)),
    signalMinExpectedEdgeBuffer: envNonNegativeNumber(env.SIGNAL_MIN_EXPECTED_EDGE_BUFFER, 0.005),
    signalBuyYesEdgeMultiplier: envNumber(env.SIGNAL_BUY_YES_EDGE_MULTIPLIER, 1),
    signalBuyNoEdgeMultiplier: envNumber(env.SIGNAL_BUY_NO_EDGE_MULTIPLIER, 1.35),
    signalBuyNoMinAbsEdge: envNonNegativeNumber(env.SIGNAL_BUY_NO_MIN_ABS_EDGE, 0.1),
    signalExtremeContrarianMidThreshold: Math.min(
      0.49,
      envNonNegativeNumber(env.SIGNAL_EXTREME_CONTRARIAN_MID_THRESHOLD, 0.2),
    ),
    paperTradeSize: envNumber(env.PAPER_TRADE_SIZE, 10),
    paperMinTradeNotionalUsd: envNumber(env.PAPER_MIN_TRADE_NOTIONAL_USD, 5),
    paperTargetTradeNotionalUsd: envNumber(env.PAPER_TARGET_TRADE_NOTIONAL_USD, 5),
    polymarketMinOrderNotionalUsd: envNumber(env.POLYMARKET_MIN_ORDER_NOTIONAL_USD, 1),
    paperSlippageBps: envNumber(env.PAPER_SLIPPAGE_BPS, 5),
    paperInitialCapital: envNumber(env.PAPER_INITIAL_CAPITAL, 10_000),
    paperTradeCooldownSeconds: envNumber(env.PAPER_TRADE_COOLDOWN_SECONDS, 30),
    paperMetricsKey: env.PAPER_METRICS_KEY ?? 'paper:metrics',
    paperMetricsTtlSeconds: envNumber(env.PAPER_METRICS_TTL_SECONDS, 120),
    paperMetricsLogIntervalSeconds: envNumber(env.PAPER_METRICS_LOG_INTERVAL_SECONDS, 10),
    marketDiscoveryIntervalSeconds: envNumber(env.MARKET_DISCOVERY_INTERVAL_SECONDS, 30),
    liveStaleOrderTimeoutSeconds: envNumber(env.LIVE_STALE_ORDER_TIMEOUT_SECONDS, 20),
    liveReconcileIntervalSeconds: envNumber(env.LIVE_RECONCILE_INTERVAL_SECONDS, 15),
    liveMetricsKey: env.LIVE_METRICS_KEY ?? 'live:metrics',
    liveMetricsTtlSeconds: envNumber(env.LIVE_METRICS_TTL_SECONDS, 120),
    riskMaxDailyLossPct: envNumber(env.RISK_MAX_DAILY_LOSS_PCT, 0.02),
    riskMaxPositionPctPerMarket,
    riskMaxTotalExposurePct,
    riskKillSwitchWindowSeconds: envNumber(env.RISK_KILL_SWITCH_WINDOW_SECONDS, 300),
    riskKillSwitchWsDisconnectThreshold: envNumber(env.RISK_KILL_SWITCH_WS_DISCONNECTS, 5),
    riskKillSwitchOrderRejectThreshold: envNumber(env.RISK_KILL_SWITCH_ORDER_REJECTS, 5),
    riskKillSwitchLatencySpikeThreshold: envNumber(env.RISK_KILL_SWITCH_LATENCY_SPIKES, 5),
    riskKillSwitchCooldownSeconds: envNumber(env.RISK_KILL_SWITCH_COOLDOWN_SECONDS, 900),
    riskLatencySpikeMs: envNumber(env.RISK_LATENCY_SPIKE_MS, 5_000),
    riskWsStaleMs: envNumber(env.RISK_WS_STALE_MS, 15_000),
    streamMarkets: env.STREAM_MARKETS ?? 'stream:markets',
    streamOrderbookTop: env.STREAM_ORDERBOOK_TOP ?? 'stream:orderbook_top',
    streamTrades: env.STREAM_TRADES ?? 'stream:trades',
    streamBotEvents: env.STREAM_BOT_EVENTS ?? 'stream:bot_events',
  };
};
