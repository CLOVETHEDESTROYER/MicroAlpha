import path from 'node:path';

import { createLogger, type Position, type VenueAdapter } from '@microalpha/core';
import { createClient } from 'redis';

import { ExecutionBroker } from '../broker/executionBroker';
import type { TraderRuntimeConfig } from '../config';
import { RiskEngine } from '../risk/riskEngine';
import { loadModelArtifact } from '../signal/artifactLoader';
import { evaluateSignal } from '../signal/signalEngine';
import { createEventStreamPublisher } from './eventStreamPublisher';
import type { BotEvent } from './eventTypes';
import { parseFeatureSnapshot } from './featureSnapshot';

const logger = createLogger('live-trader');

type RedisClient = ReturnType<typeof createClient>;

const buildBotEvent = (
  level: BotEvent['level'],
  message: string,
  metaJson: Record<string, unknown>,
): BotEvent => ({
  timestamp: new Date().toISOString(),
  level,
  service: 'live-trader',
  message,
  metaJson,
});

const sleep = async (milliseconds: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });

const envPositiveNumber = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }

  return parsed;
};

const proposedNotionalForSignal = (signalAction: 'buy_yes' | 'buy_no', yesMid: number, tradeSize: number): number => {
  if (signalAction === 'buy_yes') {
    return tradeSize * yesMid;
  }

  return tradeSize * (1 - yesMid);
};

const positionExposure = (position: Position, yesMid: number): number =>
  Math.abs(position.yesSize * yesMid) + Math.abs(position.noSize * (1 - yesMid));

const computeMarketExposure = (positions: Position[], marketId: string, yesMid: number): number =>
  positions
    .filter((position) => position.marketId === marketId)
    .reduce((acc, position) => acc + positionExposure(position, yesMid), 0);

const computeTotalExposure = (positions: Position[], yesMids: Map<string, number>): number =>
  positions.reduce((acc, position) => {
    const yesMid = yesMids.get(position.marketId);
    if (yesMid === undefined) {
      return acc;
    }

    return acc + positionExposure(position, yesMid);
  }, 0);

const estimateEquity = (
  initialCapital: number,
  positions: Position[],
  yesMids: Map<string, number>,
): number => {
  const unrealizedPnl = positions.reduce((acc, position) => {
    const yesMid = yesMids.get(position.marketId);
    if (yesMid === undefined) {
      return acc;
    }

    const yesPnl = position.yesSize * (yesMid - position.avgEntryPrice);
    const noMid = 1 - yesMid;
    const avgNoPrice = 1 - position.avgEntryPrice;
    const noPnl = position.noSize * (noMid - avgNoPrice);

    return acc + yesPnl + noPnl;
  }, 0);

  return initialCapital + unrealizedPnl;
};

const createRedis = async (config: TraderRuntimeConfig): Promise<RedisClient> => {
  const redis = createClient({
    url: config.redisUrl,
    socket: {
      reconnectStrategy: (retries) => Math.min(retries * 250, 5_000),
    },
  });

  redis.on('error', (error: Error) => {
    logger.error('live-trader redis error', { error: error.message });
  });

  redis.on('reconnecting', () => {
    logger.warn('live-trader redis reconnecting');
  });

  await redis.connect();
  logger.info('live-trader redis connected');

  return redis;
};

export const runLiveTradingService = async (
  config: TraderRuntimeConfig,
  adapter: VenueAdapter,
): Promise<void> => {
  if (config.tradingMode !== 'live') {
    throw new Error('live-trader requires TRADING_MODE=live.');
  }

  if (!config.liveTradingEnabled) {
    throw new Error('Live trading is disabled. Set LIVE_TRADING=true to enable live mode.');
  }

  const artifactPath = path.resolve(config.modelArtifactPath);
  const artifact = await loadModelArtifact(artifactPath);
  const liveEntryMinTteSeconds = Math.floor(envPositiveNumber(process.env.LIVE_ENTRY_MIN_TTE_SECONDS, 45));
  const liveEntryMaxTteSeconds = Math.max(
    liveEntryMinTteSeconds,
    Math.floor(envPositiveNumber(process.env.LIVE_ENTRY_MAX_TTE_SECONDS, 120)),
  );

  const redis = await createRedis(config);
  const publisher = await createEventStreamPublisher(config);

  const broker = new ExecutionBroker(adapter, {
    tradeSize: config.paperTradeSize,
    slippageBps: config.paperSlippageBps,
    staleOrderTimeoutSeconds: config.liveStaleOrderTimeoutSeconds,
    reconcileIntervalSeconds: config.liveReconcileIntervalSeconds,
  });

  const riskEngine = new RiskEngine(
    {
      maxDailyLossPct: config.riskMaxDailyLossPct,
      maxPositionPctPerMarket: config.riskMaxPositionPctPerMarket,
      maxTotalExposurePct: config.riskMaxTotalExposurePct,
      killSwitchWindowSeconds: config.riskKillSwitchWindowSeconds,
      killSwitchWsDisconnectThreshold: config.riskKillSwitchWsDisconnectThreshold,
      killSwitchOrderRejectThreshold: config.riskKillSwitchOrderRejectThreshold,
      killSwitchLatencySpikeThreshold: config.riskKillSwitchLatencySpikeThreshold,
      killSwitchCooldownSeconds: config.riskKillSwitchCooldownSeconds,
    },
    config.paperInitialCapital,
  );

  const lastFeatureTimestamp = new Map<string, string>();
  const lastTradeTimestampMs = new Map<string, number>();
  const latestYesMids = new Map<string, number>();

  let stopped = false;
  let killSwitchLogged = false;
  let lastMetricsLogMs = 0;
  let lastFeatureIngressMs = Date.now();
  let lastWsDisconnectRecordedMs = 0;
  let lastLatencySpikeRecordedMs = 0;

  const stop = async (): Promise<void> => {
    if (stopped) {
      return;
    }

    stopped = true;

    await publisher.publishBotEvent(
      buildBotEvent('info', 'live-trader stopping', {
        modelVersion: artifact.version,
      }),
    );

    await redis.quit();
    await publisher.close();
    logger.info('live-trader stopped cleanly');
  };

  process.once('SIGINT', () => {
    void stop();
  });

  process.once('SIGTERM', () => {
    void stop();
  });

  await publisher.publishBotEvent(
    buildBotEvent('warn', 'live-trader started', {
      modelVersion: artifact.version,
      artifactPath,
      maxSpread: config.signalMaxSpread,
      staleOrderTimeoutSeconds: config.liveStaleOrderTimeoutSeconds,
      reconcileIntervalSeconds: config.liveReconcileIntervalSeconds,
      tradingMode: config.tradingMode,
      liveEntryMinTteSeconds,
      liveEntryMaxTteSeconds,
      signalFeeRate: config.signalFeeRate,
      signalSlippageBps: config.signalSlippageBps,
      signalUseCostFloor: config.signalUseCostFloor,
      signalCostFloorMultiplier: config.signalCostFloorMultiplier,
      signalMinExpectedEdgeBuffer: config.signalMinExpectedEdgeBuffer,
      signalBuyYesEdgeMultiplier: config.signalBuyYesEdgeMultiplier,
      signalBuyNoEdgeMultiplier: config.signalBuyNoEdgeMultiplier,
      signalBuyNoMinAbsEdge: config.signalBuyNoMinAbsEdge,
      signalExtremeContrarianMidThreshold: config.signalExtremeContrarianMidThreshold,
    }),
  );

  logger.warn('live-trader started', {
    modelVersion: artifact.version,
    artifactPath,
    tradingMode: config.tradingMode,
    liveEntryMinTteSeconds,
    liveEntryMaxTteSeconds,
    signalFeeRate: config.signalFeeRate,
    signalSlippageBps: config.signalSlippageBps,
    signalUseCostFloor: config.signalUseCostFloor,
    signalCostFloorMultiplier: config.signalCostFloorMultiplier,
    signalMinExpectedEdgeBuffer: config.signalMinExpectedEdgeBuffer,
    signalBuyYesEdgeMultiplier: config.signalBuyYesEdgeMultiplier,
    signalBuyNoEdgeMultiplier: config.signalBuyNoEdgeMultiplier,
    signalBuyNoMinAbsEdge: config.signalBuyNoMinAbsEdge,
    signalExtremeContrarianMidThreshold: config.signalExtremeContrarianMidThreshold,
  });

  while (!stopped) {
    try {
      const keys = await redis.keys('features:*');

      for (const key of keys) {
        const serialized = await redis.get(key);
        if (!serialized) {
          continue;
        }

        const snapshot = parseFeatureSnapshot(serialized);
        if (!snapshot) {
          continue;
        }

        if (lastFeatureTimestamp.get(snapshot.marketId) === snapshot.timestamp) {
          continue;
        }

        lastFeatureIngressMs = Date.now();
        lastFeatureTimestamp.set(snapshot.marketId, snapshot.timestamp);
        latestYesMids.set(snapshot.marketId, snapshot.yes_mid);

        if (
          !Number.isFinite(snapshot.time_to_expiry)
          || snapshot.time_to_expiry < liveEntryMinTteSeconds
          || snapshot.time_to_expiry > liveEntryMaxTteSeconds
        ) {
          continue;
        }

        const signal = evaluateSignal(artifact, snapshot, {
          maxSpread: config.signalMaxSpread,
          minEdgeOverride: config.signalMinEdgeOverride,
          minLiqScoreOverride: config.signalMinLiqScoreOverride,
          feeRate: config.signalFeeRate,
          slippageBps: config.signalSlippageBps,
          enforceCostFloor: config.signalUseCostFloor,
          costFloorMultiplier: config.signalCostFloorMultiplier,
          minExpectedEdgeBuffer: config.signalMinExpectedEdgeBuffer,
          buyYesEdgeMultiplier: config.signalBuyYesEdgeMultiplier,
          buyNoEdgeMultiplier: config.signalBuyNoEdgeMultiplier,
          buyNoMinAbsEdge: config.signalBuyNoMinAbsEdge,
          extremeContrarianMidThreshold: config.signalExtremeContrarianMidThreshold,
        });

        if (signal.action === 'hold') {
          continue;
        }

        const nowMs = new Date(snapshot.timestamp).getTime();
        const lastTradeMs = lastTradeTimestampMs.get(snapshot.marketId) ?? 0;
        const cooldownMs = config.paperTradeCooldownSeconds * 1_000;

        if (nowMs - lastTradeMs < cooldownMs) {
          await publisher.publishBotEvent(
            buildBotEvent('info', 'live-trade skipped', {
              marketId: snapshot.marketId,
              reason: 'cooldown',
              edge: signal.edge,
              pUp: signal.pUp,
            }),
          );
          continue;
        }

        const positions = broker.getPositions();
        const equity = estimateEquity(config.paperInitialCapital, positions, latestYesMids);

        const riskDecision = riskEngine.evaluateTrade({
          marketId: snapshot.marketId,
          timestampMs: nowMs,
          equity,
          marketExposure: computeMarketExposure(positions, snapshot.marketId, snapshot.yes_mid),
          totalExposure: computeTotalExposure(positions, latestYesMids),
          proposedNotional: proposedNotionalForSignal(signal.action, snapshot.yes_mid, config.paperTradeSize),
        });

        if (!riskDecision.allowed) {
          await publisher.publishBotEvent(
            buildBotEvent('warn', 'live-trade blocked by risk', {
              marketId: snapshot.marketId,
              reason: riskDecision.reason,
              edge: signal.edge,
              pUp: signal.pUp,
              yesMid: snapshot.yes_mid,
            }),
          );
          continue;
        }

        const execution = await broker.executeSignalTrade({
          marketId: snapshot.marketId,
          action: signal.action,
          yesMid: snapshot.yes_mid,
          spread: snapshot.yes_spread,
          timestamp: snapshot.timestamp,
        });

        if (execution.executed) {
          lastTradeTimestampMs.set(snapshot.marketId, nowMs);
        } else {
          riskEngine.recordOrderReject(nowMs);
        }

        await publisher.publishBotEvent(
          buildBotEvent(execution.executed ? 'warn' : 'error', 'live-trade decision', {
            marketId: snapshot.marketId,
            action: signal.action,
            executed: execution.executed,
            reason: execution.reason,
            edge: signal.edge,
            pUp: signal.pUp,
            yesMid: snapshot.yes_mid,
            yesSpread: snapshot.yes_spread,
            liqScore: snapshot.liq_score,
            orderId: execution.orderId,
            fillPrice: execution.price,
            notional: execution.notional,
            size: execution.size,
            outcome: execution.outcome,
          }),
        );
      }

      const nowMs = Date.now();
      const staleMs = nowMs - lastFeatureIngressMs;

      if (
        staleMs >= config.riskWsStaleMs
        && nowMs - lastWsDisconnectRecordedMs >= config.riskWsStaleMs
      ) {
        riskEngine.recordWsDisconnect(nowMs);
        lastWsDisconnectRecordedMs = nowMs;
      }

      if (
        staleMs >= config.riskLatencySpikeMs
        && nowMs - lastLatencySpikeRecordedMs >= config.riskLatencySpikeMs
      ) {
        riskEngine.recordLatencySpike(nowMs);
        lastLatencySpikeRecordedMs = nowMs;
      }

      const cancelledOrders = await broker.cancelStaleOrders(nowMs);
      if (cancelledOrders > 0) {
        await publisher.publishBotEvent(
          buildBotEvent('warn', 'stale live orders cancelled', {
            cancelledOrders,
            timeoutSeconds: config.liveStaleOrderTimeoutSeconds,
          }),
        );
      }

      await broker.reconcile(nowMs);

      const positions = broker.getPositions();
      const equity = estimateEquity(config.paperInitialCapital, positions, latestYesMids);
      const totalExposure = computeTotalExposure(positions, latestYesMids);
      const riskSnapshot = riskEngine.getSnapshot(nowMs, equity);

      if (riskSnapshot.killSwitchActive && !killSwitchLogged) {
        killSwitchLogged = true;

        await publisher.publishBotEvent(
          buildBotEvent('error', 'risk kill switch activated', {
            reason: riskSnapshot.killSwitchReason,
            dailyLossPct: riskSnapshot.dailyLossPct,
            wsDisconnectCount: riskSnapshot.wsDisconnectCount,
            orderRejectCount: riskSnapshot.orderRejectCount,
            latencySpikeCount: riskSnapshot.latencySpikeCount,
          }),
        );
      }

      const openOrders = broker.getOpenOrders();
      const metricsPayload = {
        timestamp: new Date().toISOString(),
        mode: 'live',
        modelVersion: artifact.version,
        pnl: equity - config.paperInitialCapital,
        equity,
        totalExposure,
        open_orders: openOrders.length,
        open_positions: positions.length,
        ws_status: staleMs >= config.riskWsStaleMs ? 'degraded' : 'connected',
        last_tick_ts: new Date(lastFeatureIngressMs).toISOString(),
        error_counts: {
          ws_disconnects: riskSnapshot.wsDisconnectCount,
          order_rejects: riskSnapshot.orderRejectCount,
          latency_spikes: riskSnapshot.latencySpikeCount,
        },
        risk: riskSnapshot,
      };

      await redis.set(config.liveMetricsKey, JSON.stringify(metricsPayload), {
        expiration: {
          type: 'EX',
          value: config.liveMetricsTtlSeconds,
        },
      });

      if (nowMs - lastMetricsLogMs >= config.paperMetricsLogIntervalSeconds * 1_000) {
        lastMetricsLogMs = nowMs;

        await publisher.publishBotEvent(
          buildBotEvent('info', 'live-metrics', {
            pnl: metricsPayload.pnl,
            equity: metricsPayload.equity,
            totalExposure: metricsPayload.totalExposure,
            openOrders: metricsPayload.open_orders,
            openPositions: metricsPayload.open_positions,
            wsStatus: metricsPayload.ws_status,
            risk: riskSnapshot,
          }),
        );
      }

      await sleep(config.signalPollMs);
    } catch (error) {
      logger.error('live-trader loop error', {
        error: error instanceof Error ? error.message : String(error),
      });
      await sleep(1_000);
    }
  }
};
