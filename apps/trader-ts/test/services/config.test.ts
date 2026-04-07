import { describe, expect, it } from 'vitest';

import { loadRuntimeConfig } from '../../src/config';

describe('loadRuntimeConfig', () => {
  it('builds defaults from host/port vars', () => {
    const config = loadRuntimeConfig({
      POSTGRES_HOST: 'localhost',
      POSTGRES_PORT: '5432',
      POSTGRES_DB: 'microalpha',
      POSTGRES_USER: 'microalpha',
      POSTGRES_PASSWORD: 'microalpha',
      REDIS_HOST: 'localhost',
      REDIS_PORT: '6379',
    });

    expect(config.tradingMode).toBe('paper');
    expect(config.liveTradingEnabled).toBe(false);
    expect(config.liveStaleOrderTimeoutSeconds).toBe(20);
    expect(config.liveReconcileIntervalSeconds).toBe(15);
    expect(config.liveMetricsKey).toBe('live:metrics');
    expect(config.liveMetricsTtlSeconds).toBe(120);
    expect(config.redisUrl).toBe('redis://localhost:6379');
    expect(config.postgresConnectionString).toBe(
      'postgresql://microalpha:microalpha@localhost:5432/microalpha',
    );
    expect(config.featureIntervalSeconds).toBe(1);
    expect(config.featuresPgEnabled).toBe(false);
    expect(config.modelArtifactPath.toLowerCase()).toContain('research');
    expect(config.modelArtifactPath.toLowerCase()).toContain('model.json');
    expect(config.signalPollMs).toBe(1000);
    expect(config.signalMaxSpread).toBe(0.06);
    expect(config.signalFeeRate).toBe(0.002);
    expect(config.signalSlippageBps).toBe(5);
    expect(config.signalUseCostFloor).toBe(true);
    expect(config.signalCostFloorMultiplier).toBe(1.25);
    expect(config.signalMinExpectedEdgeBuffer).toBe(0.005);
    expect(config.signalBuyYesEdgeMultiplier).toBe(1);
    expect(config.signalBuyNoEdgeMultiplier).toBe(1.35);
    expect(config.signalBuyNoMinAbsEdge).toBe(0.1);
    expect(config.signalExtremeContrarianMidThreshold).toBe(0.2);
    expect(config.paperTradeSize).toBe(10);
    expect(config.paperMinTradeNotionalUsd).toBe(5);
    expect(config.paperTargetTradeNotionalUsd).toBe(5);
    expect(config.polymarketMinOrderNotionalUsd).toBe(1);
    expect(config.marketDiscoveryIntervalSeconds).toBe(30);
    expect(config.paperInitialCapital).toBe(10_000);
    expect(config.riskMaxDailyLossPct).toBe(0.02);
    expect(config.riskMaxPositionPctPerMarket).toBe(0.02);
    expect(config.riskMaxTotalExposurePct).toBe(0.1);
    expect(config.riskKillSwitchWindowSeconds).toBe(300);
    expect(config.riskKillSwitchCooldownSeconds).toBe(900);
  });

  it('uses explicit URLs and signal/paper/risk settings when provided', () => {
    const config = loadRuntimeConfig({
      TRADING_MODE: 'live',
      LIVE_TRADING: 'true',
      REDIS_URL: 'redis://cache:6379',
      POSTGRES_URL: 'postgresql://dbuser:dbpass@db:5432/app',
      MODEL_ARTIFACT_PATH: 'research/artifacts/model.custom.json',
      BATCH_INTERVAL_SECONDS: '10',
      MAX_BATCH_SIZE: '5000',
      FEATURE_INTERVAL_SECONDS: '2',
      FEATURE_REDIS_TTL_SECONDS: '30',
      FEATURE_LIQ_DEPTH_TARGET: '1000',
      FEATURES_PG_ENABLED: 'true',
      SIGNAL_POLL_MS: '2000',
      SIGNAL_MAX_SPREAD: '0.04',
      SIGNAL_MIN_EDGE: '0.03',
      SIGNAL_MIN_LIQ_SCORE: '0.8',
      SIGNAL_FEE_RATE: '0.003',
      SIGNAL_SLIPPAGE_BPS: '9',
      SIGNAL_USE_COST_FLOOR: 'false',
      SIGNAL_COST_FLOOR_MULTIPLIER: '1.5',
      SIGNAL_MIN_EXPECTED_EDGE_BUFFER: '0.01',
      SIGNAL_BUY_YES_EDGE_MULTIPLIER: '1.1',
      SIGNAL_BUY_NO_EDGE_MULTIPLIER: '1.6',
      SIGNAL_BUY_NO_MIN_ABS_EDGE: '0.12',
      SIGNAL_EXTREME_CONTRARIAN_MID_THRESHOLD: '0.18',
      PAPER_TRADE_SIZE: '12',
      PAPER_MIN_TRADE_NOTIONAL_USD: '6',
      PAPER_TARGET_TRADE_NOTIONAL_USD: '8',
      POLYMARKET_MIN_ORDER_NOTIONAL_USD: '2',
      PAPER_SLIPPAGE_BPS: '8',
      PAPER_INITIAL_CAPITAL: '15000',
      PAPER_TRADE_COOLDOWN_SECONDS: '20',
      PAPER_METRICS_KEY: 'paper:test',
      PAPER_METRICS_TTL_SECONDS: '90',
      PAPER_METRICS_LOG_INTERVAL_SECONDS: '5',
      MARKET_DISCOVERY_INTERVAL_SECONDS: '12',
      LIVE_STALE_ORDER_TIMEOUT_SECONDS: '45',
      LIVE_RECONCILE_INTERVAL_SECONDS: '7',
      LIVE_METRICS_KEY: 'live:test',
      LIVE_METRICS_TTL_SECONDS: '300',
      RISK_MAX_DAILY_LOSS_PCT: '0.01',
      RISK_MAX_POSITION_PCT_PER_MARKET: '0.03',
      RISK_MAX_TOTAL_EXPOSURE_PCT: '0.15',
      RISK_KILL_SWITCH_WINDOW_SECONDS: '120',
      RISK_KILL_SWITCH_COOLDOWN_SECONDS: '240',
      RISK_KILL_SWITCH_WS_DISCONNECTS: '3',
      RISK_KILL_SWITCH_ORDER_REJECTS: '4',
      RISK_KILL_SWITCH_LATENCY_SPIKES: '5',
      RISK_LATENCY_SPIKE_MS: '4000',
      RISK_WS_STALE_MS: '11000',
    });

    expect(config.tradingMode).toBe('live');
    expect(config.liveTradingEnabled).toBe(true);
    expect(config.liveStaleOrderTimeoutSeconds).toBe(45);
    expect(config.liveReconcileIntervalSeconds).toBe(7);
    expect(config.liveMetricsKey).toBe('live:test');
    expect(config.liveMetricsTtlSeconds).toBe(300);
    expect(config.redisUrl).toBe('redis://cache:6379');
    expect(config.postgresConnectionString).toBe('postgresql://dbuser:dbpass@db:5432/app');
    expect(config.modelArtifactPath).toBe('research/artifacts/model.custom.json');
    expect(config.batchIntervalSeconds).toBe(10);
    expect(config.maxBatchSize).toBe(5000);
    expect(config.featureIntervalSeconds).toBe(2);
    expect(config.featureRedisTtlSeconds).toBe(30);
    expect(config.featureLiqDepthTarget).toBe(1000);
    expect(config.featuresPgEnabled).toBe(true);
    expect(config.signalPollMs).toBe(2000);
    expect(config.signalMaxSpread).toBe(0.04);
    expect(config.signalMinEdgeOverride).toBe(0.03);
    expect(config.signalMinLiqScoreOverride).toBe(0.8);
    expect(config.signalFeeRate).toBe(0.003);
    expect(config.signalSlippageBps).toBe(9);
    expect(config.signalUseCostFloor).toBe(false);
    expect(config.signalCostFloorMultiplier).toBe(1.5);
    expect(config.signalMinExpectedEdgeBuffer).toBe(0.01);
    expect(config.signalBuyYesEdgeMultiplier).toBe(1.1);
    expect(config.signalBuyNoEdgeMultiplier).toBe(1.6);
    expect(config.signalBuyNoMinAbsEdge).toBe(0.12);
    expect(config.signalExtremeContrarianMidThreshold).toBe(0.18);
    expect(config.paperTradeSize).toBe(12);
    expect(config.paperMinTradeNotionalUsd).toBe(6);
    expect(config.paperTargetTradeNotionalUsd).toBe(8);
    expect(config.polymarketMinOrderNotionalUsd).toBe(2);
    expect(config.paperSlippageBps).toBe(8);
    expect(config.paperInitialCapital).toBe(15000);
    expect(config.paperTradeCooldownSeconds).toBe(20);
    expect(config.paperMetricsKey).toBe('paper:test');
    expect(config.paperMetricsTtlSeconds).toBe(90);
    expect(config.paperMetricsLogIntervalSeconds).toBe(5);
    expect(config.marketDiscoveryIntervalSeconds).toBe(12);
    expect(config.riskMaxDailyLossPct).toBe(0.01);
    expect(config.riskMaxPositionPctPerMarket).toBe(0.03);
    expect(config.riskMaxTotalExposurePct).toBe(0.15);
    expect(config.riskKillSwitchWindowSeconds).toBe(120);
    expect(config.riskKillSwitchCooldownSeconds).toBe(240);
    expect(config.riskKillSwitchWsDisconnectThreshold).toBe(3);
    expect(config.riskKillSwitchOrderRejectThreshold).toBe(4);
    expect(config.riskKillSwitchLatencySpikeThreshold).toBe(5);
    expect(config.riskLatencySpikeMs).toBe(4000);
    expect(config.riskWsStaleMs).toBe(11000);
  });
});
