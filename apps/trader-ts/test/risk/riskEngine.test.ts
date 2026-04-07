import { describe, expect, it } from 'vitest';

import { RiskEngine } from '../../src/risk/riskEngine';

const baseConfig = {
  maxDailyLossPct: 0.02,
  maxPositionPctPerMarket: 0.02,
  maxTotalExposurePct: 0.1,
  killSwitchWindowSeconds: 300,
  killSwitchWsDisconnectThreshold: 3,
  killSwitchOrderRejectThreshold: 3,
  killSwitchLatencySpikeThreshold: 3,
  killSwitchCooldownSeconds: 60,
};

describe('RiskEngine', () => {
  it('blocks when market exposure limit is exceeded', () => {
    const engine = new RiskEngine(baseConfig, 10_000);
    const decision = engine.evaluateTrade({
      marketId: 'm1',
      timestampMs: Date.now(),
      equity: 10_000,
      marketExposure: 150,
      totalExposure: 150,
      proposedNotional: 80,
    });

    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe('max_position_pct_per_market');
  });

  it('blocks when total exposure limit is exceeded', () => {
    const engine = new RiskEngine(baseConfig, 10_000);
    const decision = engine.evaluateTrade({
      marketId: 'm1',
      timestampMs: Date.now(),
      equity: 10_000,
      marketExposure: 20,
      totalExposure: 980,
      proposedNotional: 50,
    });

    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe('max_total_exposure_pct');
  });

  it('activates kill switch on daily loss breach', () => {
    const engine = new RiskEngine(baseConfig, 10_000);
    const decision = engine.evaluateTrade({
      marketId: 'm1',
      timestampMs: Date.now(),
      equity: 9_700,
      marketExposure: 0,
      totalExposure: 0,
      proposedNotional: 10,
    });

    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe('max_daily_loss_pct');

    const snapshot = engine.getSnapshot(Date.now(), 9_700);
    expect(snapshot.killSwitchActive).toBe(true);
    expect(snapshot.killSwitchReason).toBe('daily_loss_limit');
  });

  it('activates kill switch on repeated ws disconnects', () => {
    const engine = new RiskEngine(baseConfig, 10_000);
    const now = Date.now();

    engine.recordWsDisconnect(now);
    engine.recordWsDisconnect(now + 1_000);
    engine.recordWsDisconnect(now + 2_000);

    const snapshot = engine.getSnapshot(now + 2_000, 10_000);
    expect(snapshot.killSwitchActive).toBe(true);
    expect(snapshot.killSwitchReason).toBe('ws_disconnects');
  });

  it('allows trade when within all limits', () => {
    const engine = new RiskEngine(baseConfig, 10_000);
    const decision = engine.evaluateTrade({
      marketId: 'm1',
      timestampMs: Date.now(),
      equity: 10_000,
      marketExposure: 50,
      totalExposure: 100,
      proposedNotional: 20,
    });

    expect(decision.allowed).toBe(true);
  });

  it('auto clears non-daily kill switch after cooldown', () => {
    const engine = new RiskEngine(baseConfig, 10_000);
    const now = Date.now();

    engine.recordLatencySpike(now);
    engine.recordLatencySpike(now + 1_000);
    engine.recordLatencySpike(now + 2_000);

    const activeSnapshot = engine.getSnapshot(now + 2_000, 10_000);
    expect(activeSnapshot.killSwitchActive).toBe(true);

    const recoveryTs = now + 370_000;
    const decision = engine.evaluateTrade({
      marketId: 'm1',
      timestampMs: recoveryTs,
      equity: 10_000,
      marketExposure: 10,
      totalExposure: 10,
      proposedNotional: 5,
    });

    expect(decision.allowed).toBe(true);
    const recovered = engine.getSnapshot(recoveryTs, 10_000);
    expect(recovered.killSwitchActive).toBe(false);
  });
});
