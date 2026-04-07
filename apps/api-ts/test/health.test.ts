import { describe, expect, it, vi } from 'vitest';

import { createApiServer } from '../src/index';
import type { MetricsProvider } from '../src/metricsProvider';

const closeServer = async (server: ReturnType<typeof createApiServer>): Promise<void> => {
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

describe('createApiServer', () => {
  it('returns healthy response', async () => {
    const provider: MetricsProvider = {
      getHealth: vi.fn(async () => ({
        status: 'ok',
        timestamp: new Date().toISOString(),
        redis_connected: true,
        metrics_mode: 'paper',
        metrics_age_seconds: 1,
      })),
      getStatus: vi.fn(async () => ({
        mode: 'paper',
        timestamp: new Date().toISOString(),
        pnl: 12,
        open_positions: 1,
        open_orders: 0,
        markets_tracked: 1,
        markets_observed: 1,
        trades_executed: 2,
        settled_markets: 1,
        win_rate: 1,
        wins: 1,
        losses: 0,
        cycle_resolved: 2,
        cycle_yes_count: 1,
        cycle_no_count: 1,
        ws_status: 'connected',
        last_tick_ts: new Date().toISOString(),
        error_counts: {},
        metrics_age_seconds: 1,
        recent_settlements: [],
        recent_cycles: [],
        btc_tracker: null,
        trade_min_notional_usd: 5,
        trade_target_notional_usd: 5,
        model_version: 'test',
      })),
      close: vi.fn(async () => {}),
    };

    const server = createApiServer(provider, {
      pnlWindowsFetcher: async () => [],
      btcLivePriceFetcher: async () => null,
      currentDecisionFetcher: async () => ({
        timestamp: new Date().toISOString(),
        market_id: '0xmarket',
        slug: 'btc-updown-5m-test',
        action: 'buy_yes',
        signal_reason: 'edge_positive',
        execution_reason: 'filled',
        executed: true,
        edge: 0.08,
        p_up: 0.61,
        yes_mid: 0.53,
        yes_spread: 0.01,
        liq_score: 0.88,
        time_to_expiry_seconds: 95,
        fill_price: 0.54,
        notional: 5,
        conviction_score: 0.24,
        exploration_trade: false,
        forced_cadence_trade: false,
      }),
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));

    const address = server.address();
    if (address == null || typeof address === 'string') {
      await closeServer(server);
      throw new Error('expected TCP address');
    }

    const healthResponse = await fetch(`http://127.0.0.1:${address.port}/health`);
    const healthBody = (await healthResponse.json()) as { status: string };

    expect(healthResponse.status).toBe(200);
    expect(healthBody.status).toBe('ok');

    const statusResponse = await fetch(`http://127.0.0.1:${address.port}/status`);
    const statusBody = (await statusResponse.json()) as {
      mode: string;
      pnl: number;
      current_decision: { action: string; market_id: string } | null;
    };

    expect(statusResponse.status).toBe(200);
    expect(statusBody.mode).toBe('paper');
    expect(statusBody.pnl).toBe(12);
    expect(statusBody.current_decision?.action).toBe('buy_yes');
    expect(statusBody.current_decision?.market_id).toBe('0xmarket');

    const metricsResponse = await fetch(`http://127.0.0.1:${address.port}/metrics`);
    const metricsBody = (await metricsResponse.json()) as { mode: string };

    expect(metricsResponse.status).toBe(200);
    expect(metricsBody.mode).toBe('paper');

    await closeServer(server);
  });

  it('returns degraded health with 503', async () => {
    const provider: MetricsProvider = {
      getHealth: vi.fn(async () => ({
        status: 'degraded',
        timestamp: new Date().toISOString(),
        redis_connected: false,
        metrics_mode: 'none',
        metrics_age_seconds: null,
      })),
      getStatus: vi.fn(async () => ({
        mode: 'none',
        timestamp: new Date().toISOString(),
        pnl: 0,
        open_positions: 0,
        open_orders: 0,
        markets_tracked: 0,
        markets_observed: 0,
        trades_executed: 0,
        settled_markets: 0,
        win_rate: 0,
        wins: 0,
        losses: 0,
        cycle_resolved: 0,
        cycle_yes_count: 0,
        cycle_no_count: 0,
        ws_status: 'disconnected',
        last_tick_ts: null,
        error_counts: {},
        metrics_age_seconds: null,
        recent_settlements: [],
        recent_cycles: [],
        btc_tracker: null,
        trade_min_notional_usd: 0,
        trade_target_notional_usd: 0,
        model_version: null,
      })),
      close: vi.fn(async () => {}),
    };

    const server = createApiServer(provider);
    await new Promise<void>((resolve) => server.listen(0, resolve));

    const address = server.address();
    if (address == null || typeof address === 'string') {
      await closeServer(server);
      throw new Error('expected TCP address');
    }

    const response = await fetch(`http://127.0.0.1:${address.port}/health`);
    const body = (await response.json()) as { status: string };

    expect(response.status).toBe(503);
    expect(body.status).toBe('degraded');

    await closeServer(server);
  });
});
