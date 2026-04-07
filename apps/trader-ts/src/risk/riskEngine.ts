export type KillSwitchReason =
  | 'daily_loss_limit'
  | 'ws_disconnects'
  | 'order_rejects'
  | 'latency_spikes';

export type TradeBlockReason =
  | 'kill_switch'
  | 'max_daily_loss_pct'
  | 'max_position_pct_per_market'
  | 'max_total_exposure_pct';

export interface RiskEngineConfig {
  maxDailyLossPct: number;
  maxPositionPctPerMarket: number;
  maxTotalExposurePct: number;
  killSwitchWindowSeconds: number;
  killSwitchWsDisconnectThreshold: number;
  killSwitchOrderRejectThreshold: number;
  killSwitchLatencySpikeThreshold: number;
  killSwitchCooldownSeconds: number;
}

export interface RiskTradeInput {
  marketId: string;
  timestampMs: number;
  equity: number;
  marketExposure: number;
  totalExposure: number;
  proposedNotional: number;
}

export interface RiskTradeDecision {
  allowed: boolean;
  reason?: TradeBlockReason;
}

export interface RiskSnapshot {
  killSwitchActive: boolean;
  killSwitchReason?: KillSwitchReason;
  killSwitchActivatedAt: string | null;
  killSwitchCooldownRemainingSeconds: number;
  dailyLossPct: number;
  dayStartEquity: number;
  wsDisconnectCount: number;
  orderRejectCount: number;
  latencySpikeCount: number;
}

const clamp = (value: number, low: number, high: number): number =>
  Math.min(high, Math.max(low, value));

export class RiskEngine {
  private readonly wsDisconnectEvents: number[] = [];
  private readonly orderRejectEvents: number[] = [];
  private readonly latencySpikeEvents: number[] = [];

  private killSwitchActive = false;
  private killSwitchReason: KillSwitchReason | undefined;
  private killSwitchActivatedAtMs: number | null = null;
  private anchorDayUtc: string;
  private dayStartEquity: number;
  private dailyLossPct = 0;

  constructor(
    private readonly config: RiskEngineConfig,
    initialEquity: number,
  ) {
    this.dayStartEquity = initialEquity;
    this.anchorDayUtc = new Date().toISOString().slice(0, 10);
  }

  public recordWsDisconnect(timestampMs: number): void {
    this.wsDisconnectEvents.push(timestampMs);
    this.pruneEventWindows(timestampMs);

    if (this.wsDisconnectEvents.length >= this.config.killSwitchWsDisconnectThreshold) {
      this.activateKillSwitch('ws_disconnects', timestampMs);
    }
  }

  public recordOrderReject(timestampMs: number): void {
    this.orderRejectEvents.push(timestampMs);
    this.pruneEventWindows(timestampMs);

    if (this.orderRejectEvents.length >= this.config.killSwitchOrderRejectThreshold) {
      this.activateKillSwitch('order_rejects', timestampMs);
    }
  }

  public recordLatencySpike(timestampMs: number): void {
    this.latencySpikeEvents.push(timestampMs);
    this.pruneEventWindows(timestampMs);

    if (this.latencySpikeEvents.length >= this.config.killSwitchLatencySpikeThreshold) {
      this.activateKillSwitch('latency_spikes', timestampMs);
    }
  }

  public evaluateTrade(input: RiskTradeInput): RiskTradeDecision {
    this.rotateDailyAnchor(input.timestampMs, input.equity);
    this.pruneEventWindows(input.timestampMs);
    this.dailyLossPct = this.computeDailyLossPct(input.equity);
    this.tryAutoRecoverKillSwitch(input.timestampMs, input.equity);

    if (this.killSwitchActive) {
      return {
        allowed: false,
        reason: 'kill_switch',
      };
    }

    if (this.dailyLossPct >= this.config.maxDailyLossPct) {
      this.activateKillSwitch('daily_loss_limit', input.timestampMs);
      return {
        allowed: false,
        reason: 'max_daily_loss_pct',
      };
    }

    const perMarketLimit = this.dayStartEquity * this.config.maxPositionPctPerMarket;
    if (input.marketExposure + input.proposedNotional > perMarketLimit) {
      return {
        allowed: false,
        reason: 'max_position_pct_per_market',
      };
    }

    const totalLimit = this.dayStartEquity * this.config.maxTotalExposurePct;
    if (input.totalExposure + input.proposedNotional > totalLimit) {
      return {
        allowed: false,
        reason: 'max_total_exposure_pct',
      };
    }

    return {
      allowed: true,
    };
  }

  public getSnapshot(nowMs: number, equity: number): RiskSnapshot {
    this.rotateDailyAnchor(nowMs, equity);
    this.pruneEventWindows(nowMs);

    this.dailyLossPct = this.computeDailyLossPct(equity);
    this.tryAutoRecoverKillSwitch(nowMs, equity);

    const cooldownMs = this.config.killSwitchCooldownSeconds * 1_000;
    const elapsedMs =
      this.killSwitchActivatedAtMs === null ? cooldownMs : Math.max(0, nowMs - this.killSwitchActivatedAtMs);
    const remainingSeconds = this.killSwitchActive
      ? Math.max(0, Math.ceil((cooldownMs - elapsedMs) / 1_000))
      : 0;

    return {
      killSwitchActive: this.killSwitchActive,
      killSwitchReason: this.killSwitchReason,
      killSwitchActivatedAt:
        this.killSwitchActivatedAtMs === null ? null : new Date(this.killSwitchActivatedAtMs).toISOString(),
      killSwitchCooldownRemainingSeconds: remainingSeconds,
      dailyLossPct: this.dailyLossPct,
      dayStartEquity: this.dayStartEquity,
      wsDisconnectCount: this.wsDisconnectEvents.length,
      orderRejectCount: this.orderRejectEvents.length,
      latencySpikeCount: this.latencySpikeEvents.length,
    };
  }

  private activateKillSwitch(reason: KillSwitchReason, timestampMs: number): void {
    if (this.killSwitchActive) {
      return;
    }

    this.killSwitchActive = true;
    this.killSwitchReason = reason;
    this.killSwitchActivatedAtMs = timestampMs;
  }

  private deactivateKillSwitch(): void {
    this.killSwitchActive = false;
    this.killSwitchReason = undefined;
    this.killSwitchActivatedAtMs = null;
  }

  private tryAutoRecoverKillSwitch(nowMs: number, equity: number): void {
    if (!this.killSwitchActive) {
      return;
    }

    if (this.killSwitchReason === 'daily_loss_limit') {
      return;
    }

    const cooldownMs = this.config.killSwitchCooldownSeconds * 1_000;
    if (cooldownMs <= 0 || this.killSwitchActivatedAtMs === null) {
      return;
    }

    const elapsedMs = nowMs - this.killSwitchActivatedAtMs;
    if (elapsedMs < cooldownMs) {
      return;
    }

    const stillUnhealthy =
      this.wsDisconnectEvents.length >= this.config.killSwitchWsDisconnectThreshold
      || this.orderRejectEvents.length >= this.config.killSwitchOrderRejectThreshold
      || this.latencySpikeEvents.length >= this.config.killSwitchLatencySpikeThreshold
      || this.computeDailyLossPct(equity) >= this.config.maxDailyLossPct;

    if (stillUnhealthy) {
      return;
    }

    this.deactivateKillSwitch();
  }

  private computeDailyLossPct(equity: number): number {
    if (this.dayStartEquity <= 0) {
      return 0;
    }

    return clamp((this.dayStartEquity - equity) / this.dayStartEquity, 0, 1);
  }

  private pruneEventWindows(nowMs: number): void {
    const lowerBound = nowMs - this.config.killSwitchWindowSeconds * 1_000;

    const keepRecent = (value: number): boolean => value >= lowerBound;

    this.pruneArray(this.wsDisconnectEvents, keepRecent);
    this.pruneArray(this.orderRejectEvents, keepRecent);
    this.pruneArray(this.latencySpikeEvents, keepRecent);
  }

  private rotateDailyAnchor(nowMs: number, equity: number): void {
    const day = new Date(nowMs).toISOString().slice(0, 10);
    if (day === this.anchorDayUtc) {
      return;
    }

    this.anchorDayUtc = day;
    this.dayStartEquity = equity;
    this.dailyLossPct = 0;
    this.wsDisconnectEvents.length = 0;
    this.orderRejectEvents.length = 0;
    this.latencySpikeEvents.length = 0;
    this.deactivateKillSwitch();
  }

  private pruneArray(array: number[], predicate: (value: number) => boolean): void {
    let writeIndex = 0;

    for (let readIndex = 0; readIndex < array.length; readIndex += 1) {
      const value = array[readIndex];
      if (!predicate(value)) {
        continue;
      }

      array[writeIndex] = value;
      writeIndex += 1;
    }

    array.length = writeIndex;
  }
}
