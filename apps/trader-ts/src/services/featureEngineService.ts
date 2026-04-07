import { createLogger } from '@microalpha/core';
import { Pool } from 'pg';
import { createClient } from 'redis';

import type { TraderRuntimeConfig } from '../config';
import { computeFeatureVector, pruneMidHistory, type MidpointSample } from '../features/compute';
import { buildInsertPlan } from '../storage/sql';
import type { MarketEvent, OrderbookTopEvent, StreamEnvelope } from './eventTypes';

const logger = createLogger('feature-engine');

type RedisClient = ReturnType<typeof createClient>;

interface FeatureState {
  expiryTs?: string;
  latestOrderbook?: OrderbookTopEvent;
  midHistory: MidpointSample[];
}

interface StreamCursor {
  [stream: string]: string;
}

interface RedisStreamRecord {
  name: string;
  messages: Array<{
    id: string;
    message: Record<string, string>;
  }>;
}

interface FeatureRow {
  timestamp: Date;
  marketId: string;
  featuresJson: string;
}

const parseEnvelope = <TPayload>(raw: string): StreamEnvelope<TPayload> | null => {
  try {
    const parsed = JSON.parse(raw) as StreamEnvelope<TPayload>;
    if (!parsed || typeof parsed !== 'object' || !('payload' in parsed)) {
      return null;
    }

    return parsed;
  } catch {
    return null;
  }
};

const createRedis = async (config: TraderRuntimeConfig): Promise<RedisClient> => {
  const redis = createClient({
    url: config.redisUrl,
    socket: {
      reconnectStrategy: (retries) => Math.min(retries * 250, 5_000),
    },
  });

  redis.on('error', (error: Error) => {
    logger.error('feature-engine redis error', { error: error.message });
  });

  redis.on('reconnecting', () => {
    logger.warn('feature-engine redis reconnecting');
  });

  await redis.connect();
  logger.info('feature-engine redis connected');

  return redis;
};

const upsertFeatureStateFromMarket = (
  stateByMarket: Map<string, FeatureState>,
  market: MarketEvent,
): void => {
  const existing = stateByMarket.get(market.id);

  stateByMarket.set(market.id, {
    expiryTs: market.expiryTs,
    latestOrderbook: existing?.latestOrderbook,
    midHistory: existing?.midHistory ?? [],
  });
};

const upsertFeatureStateFromOrderbook = (
  stateByMarket: Map<string, FeatureState>,
  orderbook: OrderbookTopEvent,
): void => {
  const nowMs = new Date(orderbook.timestamp).getTime();
  const mid = (orderbook.bestBid + orderbook.bestAsk) / 2;

  const existing =
    stateByMarket.get(orderbook.marketId) ?? {
      midHistory: [],
    };

  const nextHistory = pruneMidHistory(
    [...existing.midHistory, { timestampMs: nowMs, mid }],
    nowMs,
  );

  stateByMarket.set(orderbook.marketId, {
    expiryTs: existing.expiryTs,
    latestOrderbook: orderbook,
    midHistory: nextHistory,
  });
};

const flushFeatureRows = async (pool: Pool, rows: FeatureRow[]): Promise<void> => {
  if (rows.length === 0) {
    return;
  }

  const client = await pool.connect();

  try {
    const plan = buildInsertPlan(rows, [
      (row) => row.timestamp,
      (row) => row.marketId,
      (row) => row.featuresJson,
    ]);

    await client.query(
      `
        INSERT INTO features (timestamp, market_id, features_json)
        VALUES ${plan.placeholders}
      `,
      plan.values,
    );

    logger.info('flushed feature rows to postgres', { count: rows.length });
  } finally {
    client.release();
  }
};

export const runFeatureEngineService = async (config: TraderRuntimeConfig): Promise<void> => {
  const redis = await createRedis(config);
  const stateByMarket = new Map<string, FeatureState>();

  const streams = [config.streamMarkets, config.streamOrderbookTop, config.streamTrades];
  const cursors: StreamCursor = {};

  for (const stream of streams) {
    cursors[stream] = '$';
  }

  const pool = config.featuresPgEnabled
    ? new Pool({
        connectionString: config.postgresConnectionString,
        max: 4,
      })
    : null;

  let stopped = false;
  let nextFeatureTickMs = Date.now();
  let lastFlushMs = Date.now();
  const pendingRows: FeatureRow[] = [];

  const flushPendingRows = async (force: boolean): Promise<void> => {
    if (!pool || pendingRows.length === 0) {
      return;
    }

    const elapsedMs = Date.now() - lastFlushMs;
    const shouldFlushByTime = elapsedMs >= config.batchIntervalSeconds * 1_000;
    const shouldFlushBySize = pendingRows.length >= config.maxBatchSize;

    if (!force && !shouldFlushByTime && !shouldFlushBySize) {
      return;
    }

    const rowsToFlush = pendingRows.splice(0, pendingRows.length);

    try {
      await flushFeatureRows(pool, rowsToFlush);
      lastFlushMs = Date.now();
    } catch (error) {
      pendingRows.unshift(...rowsToFlush);
      logger.error('failed to flush feature rows; will retry', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const stop = async (): Promise<void> => {
    if (stopped) {
      return;
    }

    stopped = true;
    await flushPendingRows(true);

    await redis.quit();
    if (pool) {
      await pool.end();
    }

    logger.info('feature-engine stopped cleanly');
  };

  process.once('SIGINT', () => {
    void stop();
  });

  process.once('SIGTERM', () => {
    void stop();
  });

  logger.info('feature-engine started', {
    streams,
    intervalSeconds: config.featureIntervalSeconds,
    featuresPgEnabled: config.featuresPgEnabled,
  });

  while (!stopped) {
    try {
      const records = await redis.xRead(
        streams.map((stream) => ({
          key: stream,
          id: cursors[stream],
        })),
        {
          BLOCK: config.redisReadBlockMs,
          COUNT: config.redisReadCount,
        },
      );

      if (Array.isArray(records)) {
        const streamRecords = records as RedisStreamRecord[];

        for (const streamRecord of streamRecords) {
          for (const message of streamRecord.messages) {
            cursors[streamRecord.name] = message.id;

            const payloadRaw = message.message.payload;
            if (typeof payloadRaw !== 'string') {
              continue;
            }

            if (streamRecord.name === config.streamMarkets) {
              const envelope = parseEnvelope<MarketEvent>(payloadRaw);
              if (envelope) {
                upsertFeatureStateFromMarket(stateByMarket, envelope.payload);
              }
            }

            if (streamRecord.name === config.streamOrderbookTop) {
              const envelope = parseEnvelope<OrderbookTopEvent>(payloadRaw);
              if (envelope) {
                upsertFeatureStateFromOrderbook(stateByMarket, envelope.payload);
              }
            }
          }
        }
      }

      const nowMs = Date.now();
      if (nowMs >= nextFeatureTickMs) {
        const now = new Date(nowMs);

        for (const [marketId, state] of stateByMarket.entries()) {
          if (!state.expiryTs || !state.latestOrderbook) {
            continue;
          }

          const expiryTsMs = Date.parse(state.expiryTs);
          if (Number.isFinite(expiryTsMs) && nowMs >= expiryTsMs) {
            stateByMarket.delete(marketId);
            await redis.del(`features:${marketId}`);
            continue;
          }

          const vector = computeFeatureVector({
            marketId,
            now,
            expiryTs: state.expiryTs,
            orderbook: state.latestOrderbook,
            midHistory: state.midHistory,
            liqDepthTarget: config.featureLiqDepthTarget,
          });

          await redis.set(`features:${marketId}`, JSON.stringify(vector), {
            expiration: {
              type: 'EX',
              value: config.featureRedisTtlSeconds,
            },
          });

          if (pool) {
            pendingRows.push({
              timestamp: new Date(vector.timestamp),
              marketId,
              featuresJson: JSON.stringify(vector),
            });
          }
        }

        nextFeatureTickMs = nowMs + config.featureIntervalSeconds * 1_000;
      }

      await flushPendingRows(false);
    } catch (error) {
      logger.error('feature-engine loop error', {
        error: error instanceof Error ? error.message : String(error),
      });

      await new Promise<void>((resolve) => {
        setTimeout(resolve, 1_000);
      });
    }
  }
};
