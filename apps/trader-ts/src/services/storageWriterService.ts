import { createLogger } from '@microalpha/core';
import { Pool, type PoolClient } from 'pg';
import { createClient } from 'redis';

import type { TraderRuntimeConfig } from '../config';
import type {
  BotEvent,
  MarketEvent,
  OrderbookTopEvent,
  StreamEnvelope,
  TradeEvent,
} from './eventTypes';
import { dedupeMarketRows } from '../storage/marketUpsert';
import { buildInsertPlan } from '../storage/sql';
import { tryParseTimestamp } from '../storage/timestamp';

const logger = createLogger('storage-writer');

interface BatchState {
  markets: MarketEvent[];
  orderbookTop: OrderbookTopEvent[];
  trades: TradeEvent[];
  botEvents: BotEvent[];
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

const emptyBatch = (): BatchState => ({
  markets: [],
  orderbookTop: [],
  trades: [],
  botEvents: [],
});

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

const logDroppedRows = (table: string, droppedCount: number): void => {
  if (droppedCount <= 0) {
    return;
  }

  logger.warn('dropping rows with invalid timestamps from batch', {
    table,
    droppedCount,
  });
};

const batchCount = (batch: BatchState): number =>
  batch.markets.length + batch.orderbookTop.length + batch.trades.length + batch.botEvents.length;

const insertMarkets = async (pg: PoolClient, rows: MarketEvent[]): Promise<void> => {
  if (rows.length === 0) {
    return;
  }

  const dedupedRows = dedupeMarketRows(rows);
  const validRows = dedupedRows.filter(
    (row) => tryParseTimestamp(row.expiryTs) !== null && tryParseTimestamp(row.createdAt) !== null,
  );

  logDroppedRows('markets', dedupedRows.length - validRows.length);

  if (validRows.length === 0) {
    return;
  }

  const plan = buildInsertPlan(validRows, [
    (row) => row.id,
    (row) => row.slug,
    (row) => tryParseTimestamp(row.expiryTs) as Date,
    (row) => row.yesToken,
    (row) => row.noToken,
    (row) => tryParseTimestamp(row.createdAt) as Date,
  ]);

  await pg.query(
    `
      INSERT INTO markets (id, slug, expiry_ts, yes_token, no_token, created_at)
      VALUES ${plan.placeholders}
      ON CONFLICT (id) DO UPDATE SET
        slug = EXCLUDED.slug,
        expiry_ts = EXCLUDED.expiry_ts,
        yes_token = EXCLUDED.yes_token,
        no_token = EXCLUDED.no_token
    `,
    plan.values,
  );
};

const insertOrderbookTop = async (pg: PoolClient, rows: OrderbookTopEvent[]): Promise<void> => {
  if (rows.length === 0) {
    return;
  }

  const validRows = rows.filter((row) => tryParseTimestamp(row.timestamp) !== null);
  logDroppedRows('orderbook_top', rows.length - validRows.length);

  if (validRows.length === 0) {
    return;
  }

  const plan = buildInsertPlan(validRows, [
    (row) => tryParseTimestamp(row.timestamp) as Date,
    (row) => row.marketId,
    (row) => row.bestBid,
    (row) => row.bestAsk,
    (row) => row.bidSize,
    (row) => row.askSize,
  ]);

  await pg.query(
    `
      INSERT INTO orderbook_top (timestamp, market_id, best_bid, best_ask, bid_size, ask_size)
      VALUES ${plan.placeholders}
    `,
    plan.values,
  );
};

const insertTrades = async (pg: PoolClient, rows: TradeEvent[]): Promise<void> => {
  if (rows.length === 0) {
    return;
  }

  const validRows = rows.filter((row) => tryParseTimestamp(row.timestamp) !== null);
  logDroppedRows('trades', rows.length - validRows.length);

  if (validRows.length === 0) {
    return;
  }

  const plan = buildInsertPlan(validRows, [
    (row) => tryParseTimestamp(row.timestamp) as Date,
    (row) => row.marketId,
    (row) => row.price,
    (row) => row.size,
    (row) => row.side,
  ]);

  await pg.query(
    `
      INSERT INTO trades (timestamp, market_id, price, size, side)
      VALUES ${plan.placeholders}
    `,
    plan.values,
  );
};

const insertBotEvents = async (pg: PoolClient, rows: BotEvent[]): Promise<void> => {
  if (rows.length === 0) {
    return;
  }

  const validRows = rows.filter((row) => tryParseTimestamp(row.timestamp) !== null);
  logDroppedRows('bot_events', rows.length - validRows.length);

  if (validRows.length === 0) {
    return;
  }

  const plan = buildInsertPlan(validRows, [
    (row) => tryParseTimestamp(row.timestamp) as Date,
    (row) => row.level,
    (row) => row.service,
    (row) => row.message,
    (row) => JSON.stringify(row.metaJson),
  ]);

  await pg.query(
    `
      INSERT INTO bot_events (timestamp, level, service, message, meta_json)
      VALUES ${plan.placeholders}
    `,
    plan.values,
  );
};

const flushBatch = async (pool: Pool, batch: BatchState): Promise<void> => {
  if (batchCount(batch) === 0) {
    return;
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    await insertMarkets(client, batch.markets);
    await insertOrderbookTop(client, batch.orderbookTop);
    await insertTrades(client, batch.trades);
    await insertBotEvents(client, batch.botEvents);
    await client.query('COMMIT');

    logger.info('flushed batched events to postgres', {
      markets: batch.markets.length,
      orderbookTop: batch.orderbookTop.length,
      trades: batch.trades.length,
      botEvents: batch.botEvents.length,
    });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

type RedisClient = ReturnType<typeof createClient>;

const createRedisReader = async (config: TraderRuntimeConfig): Promise<RedisClient> => {
  const redis = createClient({
    url: config.redisUrl,
    socket: {
      reconnectStrategy: (retries) => Math.min(retries * 250, 5_000),
    },
  });

  redis.on('error', (error: Error) => {
    logger.error('redis reader connection error', { error: error.message });
  });

  redis.on('reconnecting', () => {
    logger.warn('redis reader reconnecting');
  });

  await redis.connect();
  logger.info('redis reader connected');

  return redis;
};

const accumulateMessage = (
  stream: string,
  payloadRaw: string,
  batch: BatchState,
  config: TraderRuntimeConfig,
): void => {
  if (stream === config.streamMarkets) {
    const envelope = parseEnvelope<MarketEvent>(payloadRaw);
    if (envelope) {
      batch.markets.push(envelope.payload);
    }

    return;
  }

  if (stream === config.streamOrderbookTop) {
    const envelope = parseEnvelope<OrderbookTopEvent>(payloadRaw);
    if (envelope) {
      batch.orderbookTop.push(envelope.payload);
    }

    return;
  }

  if (stream === config.streamTrades) {
    const envelope = parseEnvelope<TradeEvent>(payloadRaw);
    if (envelope) {
      batch.trades.push(envelope.payload);
    }

    return;
  }

  if (stream === config.streamBotEvents) {
    const envelope = parseEnvelope<BotEvent>(payloadRaw);
    if (envelope) {
      batch.botEvents.push(envelope.payload);
    }
  }
};

export const runStorageWriterService = async (config: TraderRuntimeConfig): Promise<void> => {
  const streams = [
    config.streamMarkets,
    config.streamOrderbookTop,
    config.streamTrades,
    config.streamBotEvents,
  ];

  const cursors: StreamCursor = {};
  for (const stream of streams) {
    cursors[stream] = '$';
  }

  const pool = new Pool({
    connectionString: config.postgresConnectionString,
    max: 4,
  });

  const redis = await createRedisReader(config);

  let stopped = false;
  let currentBatch = emptyBatch();
  let lastFlushAt = Date.now();

  const flushIfNeeded = async (force: boolean): Promise<void> => {
    const elapsedMs = Date.now() - lastFlushAt;
    const shouldFlushByTime = elapsedMs >= config.batchIntervalSeconds * 1_000;
    const shouldFlushBySize = batchCount(currentBatch) >= config.maxBatchSize;

    if (!force && !shouldFlushByTime && !shouldFlushBySize) {
      return;
    }

    const targetBatch = currentBatch;
    currentBatch = emptyBatch();

    if (batchCount(targetBatch) === 0) {
      lastFlushAt = Date.now();
      return;
    }

    try {
      await flushBatch(pool, targetBatch);
      lastFlushAt = Date.now();
    } catch (error) {
      logger.error('failed to flush batched events; preserving buffer for retry', {
        error: error instanceof Error ? error.message : String(error),
      });

      currentBatch.markets.unshift(...targetBatch.markets);
      currentBatch.orderbookTop.unshift(...targetBatch.orderbookTop);
      currentBatch.trades.unshift(...targetBatch.trades);
      currentBatch.botEvents.unshift(...targetBatch.botEvents);

      await new Promise<void>((resolve) => {
        setTimeout(resolve, 1_000);
      });
    }
  };

  const stop = async (): Promise<void> => {
    if (stopped) {
      return;
    }

    stopped = true;
    logger.info('storage-writer shutdown requested');

    await flushIfNeeded(true);
    await redis.quit();
    await pool.end();
    logger.info('storage-writer stopped cleanly');
  };

  process.once('SIGINT', () => {
    void stop();
  });

  process.once('SIGTERM', () => {
    void stop();
  });

  logger.info('storage-writer started', {
    streams,
    batchIntervalSeconds: config.batchIntervalSeconds,
    maxBatchSize: config.maxBatchSize,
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

            accumulateMessage(streamRecord.name, payloadRaw, currentBatch, config);
          }
        }
      }

      await flushIfNeeded(false);
    } catch (error) {
      logger.error('storage-writer loop error', {
        error: error instanceof Error ? error.message : String(error),
      });

      await new Promise<void>((resolve) => {
        setTimeout(resolve, 1_000);
      });
    }
  }
};

