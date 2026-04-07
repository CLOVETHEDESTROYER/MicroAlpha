import { createLogger } from '@microalpha/core';
import { PolymarketAdapter, type PolymarketAdapterConfig } from '@microalpha/polymarket-adapter';

import { parseCliCommand, runAdapterCliCommand } from './cli';
import { loadRuntimeConfig } from './config';
import { createEventStreamPublisher } from './services/eventStreamPublisher';
import { runFeatureEngineService } from './services/featureEngineService';
import { runLiveTradingService } from './services/liveTradingService';
import { runMarketDataService } from './services/marketDataService';
import { runPaperTradingService } from './services/paperTradingService';
import { runStorageWriterService } from './services/storageWriterService';

export const resolveTradingMode = (mode: string | undefined): 'paper' | 'live' => {
  if (mode?.trim().toLowerCase() === 'live') {
    return 'live';
  }

  return 'paper';
};

export const assertLiveTradingAllowed = (
  tradingMode: 'paper' | 'live',
  liveTradingEnabled: boolean,
): void => {
  if (tradingMode === 'live' && !liveTradingEnabled) {
    throw new Error('TRADING_MODE=live requires LIVE_TRADING=true. Refusing to start live execution.');
  }
};

const logger = createLogger('trader-ts');

export const buildPolymarketConfigFromEnv = (
  env: NodeJS.ProcessEnv,
): PolymarketAdapterConfig => ({
  apiUrl: env.POLYMARKET_API_URL ?? 'https://clob.polymarket.com',
  wsUrl: env.POLYMARKET_WS_URL ?? 'wss://ws-subscriptions-clob.polymarket.com/ws',
  gammaApiUrl: env.POLYMARKET_GAMMA_API_URL ?? 'https://gamma-api.polymarket.com',
  privateKey: env.POLYMARKET_PRIVATE_KEY,
  proxyAddress: env.POLYMARKET_PROXY_ADDRESS,
  chainId: Number(env.POLYMARKET_CHAIN_ID ?? 137),
  signatureType: Number(env.POLYMARKET_SIGNATURE_TYPE ?? (env.POLYMARKET_PROXY_ADDRESS ? 1 : 0)),
  apiKey: env.POLYMARKET_API_KEY,
  apiSecret: env.POLYMARKET_API_SECRET,
  apiPassphrase: env.POLYMARKET_API_PASSPHRASE,
});

const bootstrap = (): void => {
  const mode = resolveTradingMode(process.env.TRADING_MODE);
  logger.info('trader service booted', {
    mode,
    liveTradingFlag: process.env.LIVE_TRADING === 'true',
    nowUtc: new Date().toISOString(),
  });
};

const main = async (): Promise<void> => {
  const args = process.argv.slice(2);

  if (args.length === 0) {
    bootstrap();
    return;
  }

  const command = parseCliCommand(args);
  const runtimeConfig = loadRuntimeConfig(process.env);

  if (command.kind === 'storage-writer') {
    await runStorageWriterService(runtimeConfig);
    return;
  }

  if (command.kind === 'feature-engine') {
    await runFeatureEngineService(runtimeConfig);
    return;
  }

  if (command.kind === 'paper-trader') {
    await runPaperTradingService(runtimeConfig);
    return;
  }

  if (command.kind === 'live-trader') {
    assertLiveTradingAllowed(runtimeConfig.tradingMode, runtimeConfig.liveTradingEnabled);

    const adapter = new PolymarketAdapter(buildPolymarketConfigFromEnv(process.env));
    await runLiveTradingService(runtimeConfig, adapter);
    return;
  }

  if (command.kind === 'signal-trader') {
    if (runtimeConfig.tradingMode === 'live') {
      assertLiveTradingAllowed(runtimeConfig.tradingMode, runtimeConfig.liveTradingEnabled);

      const adapter = new PolymarketAdapter(buildPolymarketConfigFromEnv(process.env));
      await runLiveTradingService(runtimeConfig, adapter);
      return;
    }

    await runPaperTradingService(runtimeConfig);
    return;
  }

  const adapter = new PolymarketAdapter(buildPolymarketConfigFromEnv(process.env));

  if (command.kind === 'market-data') {
    const publisher = await createEventStreamPublisher(runtimeConfig);

    try {
      await runMarketDataService(adapter, publisher, command, runtimeConfig);
    } finally {
      await publisher.close();
    }

    return;
  }

  const exitCode = await runAdapterCliCommand(adapter, command);

  if (exitCode !== 0) {
    process.exitCode = exitCode;
  }
};

if (require.main === module) {
  main().catch((error: unknown) => {
    logger.error('trader command failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    process.exitCode = 1;
  });
}
