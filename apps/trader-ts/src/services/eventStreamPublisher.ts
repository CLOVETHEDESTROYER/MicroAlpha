import { createLogger } from '@microalpha/core';
import { createClient } from 'redis';

import type { TraderRuntimeConfig } from '../config';
import type { BotEvent, MarketEvent, OrderbookTopEvent, StreamEnvelope, TradeEvent } from './eventTypes';

export interface EventStreamPublisher {
  publishMarket(event: MarketEvent): Promise<void>;
  publishOrderbookTop(event: OrderbookTopEvent): Promise<void>;
  publishTrade(event: TradeEvent): Promise<void>;
  publishBotEvent(event: BotEvent): Promise<void>;
  close(): Promise<void>;
}

const logger = createLogger('event-stream-publisher');

const envelope = <TPayload>(payload: TPayload): StreamEnvelope<TPayload> => ({
  emittedAt: new Date().toISOString(),
  payload,
});

const serialize = (payload: unknown): string => JSON.stringify(payload);

type RedisClient = ReturnType<typeof createClient>;

const publish = async (
  redis: RedisClient,
  stream: string,
  payload: unknown,
): Promise<void> => {
  await redis.xAdd(stream, '*', {
    payload: serialize(payload),
  });
};

export const createEventStreamPublisher = async (
  config: TraderRuntimeConfig,
): Promise<EventStreamPublisher> => {
  const redis = createClient({
    url: config.redisUrl,
    socket: {
      reconnectStrategy: (retries) => Math.min(retries * 250, 5_000),
    },
  });

  redis.on('error', (error: Error) => {
    logger.error('redis publisher connection error', { error: error.message });
  });

  redis.on('reconnecting', () => {
    logger.warn('redis publisher reconnecting');
  });

  await redis.connect();
  logger.info('redis publisher connected');

  return {
    publishMarket: async (event) => publish(redis, config.streamMarkets, envelope(event)),
    publishOrderbookTop: async (event) =>
      publish(redis, config.streamOrderbookTop, envelope(event)),
    publishTrade: async (event) => publish(redis, config.streamTrades, envelope(event)),
    publishBotEvent: async (event) => publish(redis, config.streamBotEvents, envelope(event)),
    close: async () => {
      await redis.quit();
      logger.info('redis publisher disconnected');
    },
  };
};

