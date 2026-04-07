import {
  type OpenOrder,
  type PlaceOrderRequest,
  type Position,
  type VenueAdapter,
} from '@microalpha/core';

export type SignalAction = 'buy_yes' | 'buy_no';

export interface ExecutionBrokerConfig {
  tradeSize: number;
  slippageBps: number;
  staleOrderTimeoutSeconds: number;
  reconcileIntervalSeconds: number;
}

export interface ExecutionTradeInput {
  marketId: string;
  action: SignalAction;
  yesMid: number;
  spread: number;
  timestamp: string;
}

export interface ExecutionTradeResult {
  executed: boolean;
  reason: 'placed' | 'order_rejected' | 'error';
  orderId?: string;
  price?: number;
  size?: number;
  notional?: number;
  outcome?: 'yes' | 'no';
}

interface TrackedOrder {
  orderId: string;
  marketId: string;
  createdAtMs: number;
}

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

const outcomeMid = (action: SignalAction, yesMid: number): number => (action === 'buy_yes' ? yesMid : 1 - yesMid);

const outcomeForAction = (action: SignalAction): 'yes' | 'no' => (action === 'buy_yes' ? 'yes' : 'no');

export class ExecutionBroker {
  private lastReconcileMs = 0;
  private readonly trackedOpenOrders = new Map<string, TrackedOrder>();
  private lastKnownOpenOrders: OpenOrder[] = [];
  private lastKnownPositions: Position[] = [];

  constructor(
    private readonly adapter: VenueAdapter,
    private readonly config: ExecutionBrokerConfig,
  ) {}

  public async executeSignalTrade(input: ExecutionTradeInput): Promise<ExecutionTradeResult> {
    const mid = outcomeMid(input.action, input.yesMid);
    const askApprox = clamp(mid + input.spread / 2, 0.001, 0.999);
    const limitPrice = clamp(askApprox * (1 + this.config.slippageBps / 10_000), 0.001, 0.999);

    const request: PlaceOrderRequest = {
      marketId: input.marketId,
      outcome: outcomeForAction(input.action),
      side: 'buy',
      price: Number(limitPrice.toFixed(4)),
      size: this.config.tradeSize,
      clientOrderId: `live-${input.marketId}-${Date.now()}`,
    };

    try {
      const order = await this.adapter.placeOrder(request);

      if (order.status === 'rejected') {
        return {
          executed: false,
          reason: 'order_rejected',
          orderId: order.id,
          price: request.price,
          size: request.size,
          notional: request.price * request.size,
          outcome: request.outcome,
        };
      }

      if (order.status === 'open') {
        this.trackedOpenOrders.set(order.id, {
          orderId: order.id,
          marketId: order.marketId,
          createdAtMs: Date.parse(order.createdAt),
        });
      }

      return {
        executed: true,
        reason: 'placed',
        orderId: order.id,
        price: request.price,
        size: request.size,
        notional: request.price * request.size,
        outcome: request.outcome,
      };
    } catch {
      return {
        executed: false,
        reason: 'error',
        price: request.price,
        size: request.size,
        notional: request.price * request.size,
        outcome: request.outcome,
      };
    }
  }

  public async cancelStaleOrders(nowMs: number): Promise<number> {
    const staleMs = this.config.staleOrderTimeoutSeconds * 1_000;
    let cancelled = 0;

    for (const tracked of this.trackedOpenOrders.values()) {
      const ageMs = nowMs - tracked.createdAtMs;
      if (ageMs < staleMs) {
        continue;
      }

      await this.adapter.cancelOrder(tracked.orderId);
      this.trackedOpenOrders.delete(tracked.orderId);
      cancelled += 1;
    }

    return cancelled;
  }

  public async reconcile(nowMs: number): Promise<void> {
    const reconcileMs = this.config.reconcileIntervalSeconds * 1_000;
    if (nowMs - this.lastReconcileMs < reconcileMs) {
      return;
    }

    this.lastReconcileMs = nowMs;

    const [openOrders, positions] = await Promise.all([
      this.adapter.getOpenOrders(),
      this.adapter.getPositions(),
    ]);

    this.lastKnownOpenOrders = openOrders;
    this.lastKnownPositions = positions;

    this.trackedOpenOrders.clear();
    for (const order of openOrders) {
      if (order.status !== 'open') {
        continue;
      }

      this.trackedOpenOrders.set(order.id, {
        orderId: order.id,
        marketId: order.marketId,
        createdAtMs: Date.parse(order.createdAt),
      });
    }
  }

  public getOpenOrders(): OpenOrder[] {
    return this.lastKnownOpenOrders;
  }

  public getPositions(): Position[] {
    return this.lastKnownPositions;
  }
}
