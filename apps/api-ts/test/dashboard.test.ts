import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { createApiServer } from '../src/index';
import type { MetricsProvider } from '../src/metricsProvider';

const createStubProvider = (): MetricsProvider => ({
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
    pnl: 1,
    open_positions: 0,
    open_orders: 0,
    markets_tracked: 0,
    markets_observed: 1,
    trades_executed: 0,
    settled_markets: 0,
    win_rate: 0,
    wins: 0,
    losses: 0,
    cycle_resolved: 0,
    cycle_yes_count: 0,
    cycle_no_count: 0,
    ws_status: 'connected',
    last_tick_ts: new Date().toISOString(),
    error_counts: {},
    metrics_age_seconds: 1,
    recent_settlements: [],
    recent_cycles: [],
    btc_tracker: null,
    trade_min_notional_usd: 5,
    trade_target_notional_usd: 5,
    model_version: 'stub',
  })),
  close: vi.fn(async () => {}),
});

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

describe('dashboard routes', () => {
  it('serves html dashboard at root path', async () => {
    const server = createApiServer(createStubProvider());
    await new Promise<void>((resolve) => server.listen(0, resolve));

    const address = server.address();
    if (!address || typeof address === 'string') {
      await closeServer(server);
      throw new Error('expected tcp address');
    }

    const response = await fetch(`http://127.0.0.1:${address.port}/`);
    const body = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
    expect(body).toContain('Microalpha Live Dashboard');
    expect(body).toContain('Live Session');
    expect(body).toContain('Session Micro Charts');
    expect(body).toContain('Session Candle Tape');
    expect(body).toContain('Trade Decisions And Reasons');
    expect(body).toContain('Export CSV');
    expect(body).toContain('PnL Attribution');
    expect(body).toContain('Trade Outcomes');
    expect(body).toContain('15m');
    expect(body).toContain('Decision Card');

    await closeServer(server);
  });

  it('serves backtest results when file exists', async () => {
    const tempDir = await mkdtemp(path.join(tmpdir(), 'microalpha-backtest-'));
    const backtestPath = path.join(tempDir, 'backtest_results.json');

    await writeFile(
      backtestPath,
      JSON.stringify({ artifact_version: 'test', results: { win_rate: 0.6, trades: 10 } }),
      'utf-8',
    );

    const server = createApiServer(createStubProvider(), {
      backtestResultsPath: backtestPath,
    });

    await new Promise<void>((resolve) => server.listen(0, resolve));

    const address = server.address();
    if (!address || typeof address === 'string') {
      await closeServer(server);
      await rm(tempDir, { recursive: true, force: true });
      throw new Error('expected tcp address');
    }

    const response = await fetch(`http://127.0.0.1:${address.port}/backtest`);
    const body = (await response.json()) as { artifact_version: string; results: { win_rate: number } };

    expect(response.status).toBe(200);
    expect(body.artifact_version).toBe('test');
    expect(body.results.win_rate).toBe(0.6);

    await closeServer(server);
    await rm(tempDir, { recursive: true, force: true });
  });

  it('returns 404 when backtest file does not exist', async () => {
    const server = createApiServer(createStubProvider(), {
      backtestResultsPath: path.join(tmpdir(), 'does-not-exist-backtest.json'),
    });

    await new Promise<void>((resolve) => server.listen(0, resolve));

    const address = server.address();
    if (!address || typeof address === 'string') {
      await closeServer(server);
      throw new Error('expected tcp address');
    }

    const response = await fetch(`http://127.0.0.1:${address.port}/backtest`);
    const body = (await response.json()) as { error: string };

    expect(response.status).toBe(404);
    expect(body.error).toBe('backtest results not found');

    await closeServer(server);
  });

  it('serves cycles payload from cycles endpoint', async () => {
    const cyclesFetcher = vi.fn(async () => [
      {
        timestamp: new Date().toISOString(),
        market_id: '0xabc',
        slug: 'btc-updown-5m-123',
        outcome: 'yes' as const,
        traded: true,
        pnl: 5.12,
        won: true,
      },
    ]);

    const server = createApiServer(createStubProvider(), {
      cyclesFetcher,
      cyclesDefaultLimit: 200,
      cyclesMaxLimit: 500,
    });

    await new Promise<void>((resolve) => server.listen(0, resolve));

    const address = server.address();
    if (!address || typeof address === 'string') {
      await closeServer(server);
      throw new Error('expected tcp address');
    }

    const response = await fetch(`http://127.0.0.1:${address.port}/cycles?limit=50`);
    const body = (await response.json()) as {
      count: number;
      limit: number;
      cycles: Array<{ market_id: string }>;
    };

    expect(response.status).toBe(200);
    expect(body.count).toBe(1);
    expect(body.limit).toBe(50);
    expect(body.cycles[0]?.market_id).toBe('0xabc');
    expect(cyclesFetcher).toHaveBeenCalledWith(50);

    await closeServer(server);
  });

  it('serves blotter payload from blotter endpoint', async () => {
    const blotterFetcher = vi.fn(async () => [
      {
        timestamp: new Date().toISOString(),
        market_id: '0xdef',
        slug: 'btc-updown-5m-456',
        action: 'buy_yes',
        signal_reason: 'edge_positive',
        execution_reason: 'filled',
        executed: true,
        edge: 0.07,
        p_up: 0.61,
        yes_mid: 0.54,
        yes_spread: 0.01,
        liq_score: 0.9,
        time_to_expiry_seconds: 80,
        fill_price: 0.55,
        notional: 5,
        size: 9.1,
        conviction_score: 0.2,
        exploration_trade: false,
        forced_cadence_trade: false,
      },
    ]);

    const server = createApiServer(createStubProvider(), {
      blotterFetcher,
    });

    await new Promise<void>((resolve) => server.listen(0, resolve));

    const address = server.address();
    if (!address || typeof address === 'string') {
      await closeServer(server);
      throw new Error('expected tcp address');
    }

    const response = await fetch(`http://127.0.0.1:${address.port}/blotter?limit=25`);
    const body = (await response.json()) as {
      count: number;
      limit: number;
      trades: Array<{ market_id: string; action: string }>;
    };

    expect(response.status).toBe(200);
    expect(body.count).toBe(1);
    expect(body.limit).toBe(25);
    expect(body.trades[0]?.market_id).toBe('0xdef');
    expect(body.trades[0]?.action).toBe('buy_yes');
    expect(blotterFetcher).toHaveBeenCalledWith(25);

    await closeServer(server);
  });
});
