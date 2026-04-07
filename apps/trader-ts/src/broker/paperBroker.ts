export interface PaperBrokerConfig {
  initialCapital: number;
  tradeSize: number;
  slippageBps: number;
  maxPositionPctPerMarket: number;
  maxTotalExposurePct: number;
}

export interface PaperPosition {
  marketId: string;
  yesQty: number;
  noQty: number;
  avgYesPrice: number;
  avgNoPrice: number;
  markYesMid: number;
}

export interface TradeRequest {
  marketId: string;
  side: 'buy_yes' | 'buy_no';
  yesMid: number;
  spread: number;
  timestamp: string;
  size?: number;
}

export interface TradeResult {
  executed: boolean;
  marketId: string;
  side: 'buy_yes' | 'buy_no';
  timestamp: string;
  size: number;
  fillPrice: number;
  notional: number;
  reason:
    | 'filled'
    | 'market_exposure_limit'
    | 'total_exposure_limit'
    | 'invalid_mid';
}

export interface SettlementResult {
  settled: boolean;
  marketId: string;
  timestamp: string;
  outcome: 'yes' | 'no';
  yesQty: number;
  noQty: number;
  pnl: number;
  reason: 'settled' | 'no_position';
}

export interface PaperBrokerMetrics {
  realizedPnl: number;
  unrealizedPnl: number;
  totalPnl: number;
  totalExposure: number;
  openPositions: number;
  tradesExecuted: number;
  equity: number;
}

const clamp = (value: number, low: number, high: number): number =>
  Math.min(high, Math.max(low, value));

const weightedAverage = (oldQty: number, oldAvg: number, addQty: number, addPrice: number): number => {
  if (addQty <= 0) {
    return oldAvg;
  }

  const totalQty = oldQty + addQty;
  if (totalQty <= 0) {
    return oldAvg;
  }

  return (oldQty * oldAvg + addQty * addPrice) / totalQty;
};

const resolveTradeSize = (fallbackSize: number, requestedSize: number | undefined): number => {
  if (typeof requestedSize !== 'number' || !Number.isFinite(requestedSize) || requestedSize <= 0) {
    return fallbackSize;
  }

  return requestedSize;
};

export class PaperBroker {
  private readonly positions = new Map<string, PaperPosition>();
  private tradesExecuted = 0;
  private realizedPnl = 0;

  constructor(private readonly config: PaperBrokerConfig) {}

  public applyMark(marketId: string, yesMid: number): void {
    const position = this.positions.get(marketId);
    if (!position) {
      return;
    }

    position.markYesMid = yesMid;
  }

  public executeTrade(request: TradeRequest): TradeResult {
    const tradeSize = resolveTradeSize(this.config.tradeSize, request.size);

    if (!Number.isFinite(request.yesMid) || request.yesMid <= 0 || request.yesMid >= 1) {
      return {
        executed: false,
        marketId: request.marketId,
        side: request.side,
        timestamp: request.timestamp,
        size: tradeSize,
        fillPrice: request.yesMid,
        notional: 0,
        reason: 'invalid_mid',
      };
    }

    const slippageMultiplier = 1 + this.config.slippageBps / 10_000;
    const halfSpread = request.spread / 2;

    const fillPrice =
      request.side === 'buy_yes'
        ? clamp((request.yesMid + halfSpread) * slippageMultiplier, 0, 1)
        : clamp((1 - request.yesMid + halfSpread) * slippageMultiplier, 0, 1);

    const notional = tradeSize * fillPrice;

    if (!this.hasMarketCapacity(request.marketId, request.yesMid, notional)) {
      return {
        executed: false,
        marketId: request.marketId,
        side: request.side,
        timestamp: request.timestamp,
        size: tradeSize,
        fillPrice,
        notional,
        reason: 'market_exposure_limit',
      };
    }

    if (!this.hasTotalCapacity(notional)) {
      return {
        executed: false,
        marketId: request.marketId,
        side: request.side,
        timestamp: request.timestamp,
        size: tradeSize,
        fillPrice,
        notional,
        reason: 'total_exposure_limit',
      };
    }

    const position = this.positions.get(request.marketId) ?? {
      marketId: request.marketId,
      yesQty: 0,
      noQty: 0,
      avgYesPrice: 0,
      avgNoPrice: 0,
      markYesMid: request.yesMid,
    };

    if (request.side === 'buy_yes') {
      position.avgYesPrice = weightedAverage(position.yesQty, position.avgYesPrice, tradeSize, fillPrice);
      position.yesQty += tradeSize;
    } else {
      position.avgNoPrice = weightedAverage(position.noQty, position.avgNoPrice, tradeSize, fillPrice);
      position.noQty += tradeSize;
    }

    position.markYesMid = request.yesMid;
    this.positions.set(request.marketId, position);
    this.tradesExecuted += 1;

    return {
      executed: true,
      marketId: request.marketId,
      side: request.side,
      timestamp: request.timestamp,
      size: tradeSize,
      fillPrice,
      notional,
      reason: 'filled',
    };
  }

  public settleMarket(marketId: string, outcome: 'yes' | 'no', timestamp: string): SettlementResult {
    const position = this.positions.get(marketId);

    if (!position) {
      return {
        settled: false,
        marketId,
        timestamp,
        outcome,
        yesQty: 0,
        noQty: 0,
        pnl: 0,
        reason: 'no_position',
      };
    }

    const yesPayout = outcome === 'yes' ? 1 : 0;
    const noPayout = outcome === 'no' ? 1 : 0;

    const yesPnl = position.yesQty * (yesPayout - position.avgYesPrice);
    const noPnl = position.noQty * (noPayout - position.avgNoPrice);
    const pnl = yesPnl + noPnl;

    this.realizedPnl += pnl;
    this.positions.delete(marketId);

    return {
      settled: true,
      marketId,
      timestamp,
      outcome,
      yesQty: position.yesQty,
      noQty: position.noQty,
      pnl,
      reason: 'settled',
    };
  }

  public getPositions(): PaperPosition[] {
    return Array.from(this.positions.values()).filter(
      (position) => position.yesQty > 0 || position.noQty > 0,
    );
  }

  public getMarketExposure(marketId: string, yesMid: number): number {
    return this.marketExposure(marketId, yesMid);
  }

  public getTotalExposure(): number {
    return this.totalExposure();
  }

  public getMetrics(): PaperBrokerMetrics {
    const unrealizedPnl = this.getPositions().reduce((acc, position) => {
      const yesPnl = position.yesQty * (position.markYesMid - position.avgYesPrice);
      const noMid = 1 - position.markYesMid;
      const noPnl = position.noQty * (noMid - position.avgNoPrice);
      return acc + yesPnl + noPnl;
    }, 0);

    const totalExposure = this.totalExposure();
    const totalPnl = this.realizedPnl + unrealizedPnl;

    return {
      realizedPnl: this.realizedPnl,
      unrealizedPnl,
      totalPnl,
      totalExposure,
      openPositions: this.getPositions().length,
      tradesExecuted: this.tradesExecuted,
      equity: this.config.initialCapital + totalPnl,
    };
  }

  private marketExposure(marketId: string, yesMid: number): number {
    const position = this.positions.get(marketId);
    if (!position) {
      return 0;
    }

    const noMid = 1 - yesMid;
    return Math.abs(position.yesQty * yesMid) + Math.abs(position.noQty * noMid);
  }

  private totalExposure(): number {
    return this.getPositions().reduce((acc, position) => {
      const yesNotional = Math.abs(position.yesQty * position.markYesMid);
      const noNotional = Math.abs(position.noQty * (1 - position.markYesMid));
      return acc + yesNotional + noNotional;
    }, 0);
  }

  private hasMarketCapacity(marketId: string, yesMid: number, additionalNotional: number): boolean {
    const limit = this.config.initialCapital * this.config.maxPositionPctPerMarket;
    return this.marketExposure(marketId, yesMid) + additionalNotional <= limit;
  }

  private hasTotalCapacity(additionalNotional: number): boolean {
    const limit = this.config.initialCapital * this.config.maxTotalExposurePct;
    return this.totalExposure() + additionalNotional <= limit;
  }
}