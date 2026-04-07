import {
  type Market,
  type OrderbookSnapshot,
  createLogger,
  type VenueAdapter,
} from '@microalpha/core';

import { isBtcFiveMinuteMarket, isLikelyFiveMinuteMarket } from './marketFilters';

export type TraderCliCommand =
  | {
      kind: 'list-markets';
      btc5mOnly: boolean;
    }
  | {
      kind: 'watch-market';
      marketId: string;
    }
  | {
      kind: 'market-data';
      marketIds: string[];
      btc5mOnly: boolean;
    }
  | {
      kind: 'storage-writer';
    }
  | {
      kind: 'feature-engine';
    }
  | {
      kind: 'paper-trader';
    }
  | {
      kind: 'live-trader';
    }
  | {
      kind: 'signal-trader';
    };

const logger = createLogger('trader-cli');

const usage = (): string =>
  [
    'Usage:',
    '  list-markets [--btc-5m]',
    '  watch-market --market <marketId>',
    '  market-data [--market <marketId>] [--btc-5m]',
    '  storage-writer',
    '  feature-engine',
    '  paper-trader',
    '  live-trader',
    '  signal-trader',
  ].join('\n');

const hasFlag = (args: string[], flag: string): boolean => args.includes(flag);

const readOptionValue = (args: string[], option: string): string | undefined => {
  const index = args.indexOf(option);
  if (index < 0 || index + 1 >= args.length) {
    return undefined;
  }

  return args[index + 1];
};

const readOptionValues = (args: string[], option: string): string[] => {
  const values: string[] = [];

  for (let index = 0; index < args.length; index += 1) {
    if (args[index] !== option) {
      continue;
    }

    const value = args[index + 1];
    if (!value) {
      throw new Error(`Missing required value for ${option}.\n\n${usage()}`);
    }

    values.push(value);
  }

  return values;
};

export const parseCliCommand = (args: string[]): TraderCliCommand => {
  if (args.length === 0) {
    throw new Error(usage());
  }

  const [command, ...rest] = args;

  if (command === 'list-markets') {
    return {
      kind: 'list-markets',
      btc5mOnly: hasFlag(rest, '--btc-5m'),
    };
  }

  if (command === 'watch-market') {
    const marketId = readOptionValue(rest, '--market');
    if (!marketId) {
      throw new Error(`Missing required option --market.\n\n${usage()}`);
    }

    return {
      kind: 'watch-market',
      marketId,
    };
  }

  if (command === 'market-data') {
    const marketIds = readOptionValues(rest, '--market');
    const btc5mOnly = hasFlag(rest, '--btc-5m') || marketIds.length === 0;

    return {
      kind: 'market-data',
      marketIds,
      btc5mOnly,
    };
  }

  if (command === 'storage-writer') {
    return { kind: 'storage-writer' };
  }

  if (command === 'feature-engine') {
    return { kind: 'feature-engine' };
  }

  if (command === 'paper-trader') {
    return { kind: 'paper-trader' };
  }

  if (command === 'live-trader') {
    return { kind: 'live-trader' };
  }

  if (command === 'signal-trader') {
    return { kind: 'signal-trader' };
  }

  throw new Error(`Unknown command '${command}'.\n\n${usage()}`);
};

const formatMarket = (market: Market): string =>
  `${market.id} | ${market.slug} | expiry=${market.expiryTs} | yes=${market.yesToken ?? '-'} | no=${market.noToken ?? '-'}`;

const printBookTop = (snapshot: OrderbookSnapshot): void => {
  const bestBid = snapshot.bids[0];
  const bestAsk = snapshot.asks[0];

  const bestBidStr = bestBid ? `${bestBid.price.toFixed(4)} x ${bestBid.size.toFixed(2)}` : '-';
  const bestAskStr = bestAsk ? `${bestAsk.price.toFixed(4)} x ${bestAsk.size.toFixed(2)}` : '-';

  console.log(
    `${snapshot.timestamp} market=${snapshot.marketId} bid=${bestBidStr} ask=${bestAskStr} levels=${snapshot.bids.length}/${snapshot.asks.length}`,
  );
};

const dedupeMarkets = (markets: Market[]): Market[] => {
  const byId = new Map<string, Market>();
  for (const market of markets) {
    byId.set(market.id, market);
  }

  return Array.from(byId.values());
};

const discoverBtcFiveMinuteMarkets = async (adapter: VenueAdapter): Promise<Market[]> => {
  const [bitcoinCandidates, btcCandidates] = await Promise.all([
    adapter.listMarkets({ search: 'bitcoin' }),
    adapter.listMarkets({ search: 'btc' }),
  ]);

  const merged = dedupeMarkets([...bitcoinCandidates, ...btcCandidates]);
  const cadenceFiltered = merged.filter((market) => isLikelyFiveMinuteMarket(market));

  if (cadenceFiltered.length > 0) {
    return cadenceFiltered;
  }

  const allMarkets = await adapter.listMarkets();
  return allMarkets.filter((market) => isBtcFiveMinuteMarket(market));
};

const runListMarkets = async (adapter: VenueAdapter, btc5mOnly: boolean): Promise<number> => {
  const markets = btc5mOnly ? await discoverBtcFiveMinuteMarkets(adapter) : await adapter.listMarkets();

  logger.info('listed markets', {
    total: markets.length,
    printed: markets.length,
    btc5mOnly,
  });

  for (const market of markets) {
    console.log(formatMarket(market));
  }

  return 0;
};

const runWatchMarket = async (adapter: VenueAdapter, marketId: string): Promise<number> => {
  const unsubscribe = await adapter.subscribeOrderbook(marketId, (snapshot) => {
    printBookTop(snapshot);
  });

  logger.info('watching market orderbook', { marketId });

  await new Promise<void>((resolve) => {
    const stop = async (): Promise<void> => {
      await unsubscribe();
      resolve();
    };

    process.once('SIGINT', () => {
      void stop();
    });

    process.once('SIGTERM', () => {
      void stop();
    });
  });

  return 0;
};

export const runAdapterCliCommand = async (
  adapter: VenueAdapter,
  command: Extract<TraderCliCommand, { kind: 'list-markets' | 'watch-market' }>,
): Promise<number> => {
  if (command.kind === 'list-markets') {
    return runListMarkets(adapter, command.btc5mOnly);
  }

  return runWatchMarket(adapter, command.marketId);
};