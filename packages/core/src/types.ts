export interface Market {
  id: string;
  slug: string;
  expiryTs: string;
  yesToken?: string;
  noToken?: string;
}

export interface MarketFilter {
  search?: string;
  tags?: string[];
}

export interface OrderbookLevel {
  price: number;
  size: number;
}

export interface OrderbookSnapshot {
  marketId: string;
  timestamp: string;
  bids: OrderbookLevel[];
  asks: OrderbookLevel[];
}

export interface TradeTick {
  marketId: string;
  timestamp: string;
  price: number;
  size: number;
  side: 'buy' | 'sell';
}

export interface PlaceOrderRequest {
  marketId: string;
  outcome: 'yes' | 'no';
  side: 'buy' | 'sell';
  price: number;
  size: number;
  clientOrderId?: string;
}

export interface OpenOrder {
  id: string;
  marketId: string;
  side: 'buy' | 'sell';
  price: number;
  size: number;
  status: 'open' | 'filled' | 'cancelled' | 'rejected';
  createdAt: string;
}

export interface Position {
  marketId: string;
  yesSize: number;
  noSize: number;
  avgEntryPrice: number;
  unrealizedPnl: number;
}

export interface VenueAdapter {
  listMarkets(filter?: MarketFilter): Promise<Market[]>;
  subscribeOrderbook(marketId: string, handler: (snapshot: OrderbookSnapshot) => void): Promise<() => void>;
  subscribeTrades(marketId: string, handler: (trade: TradeTick) => void): Promise<() => void>;
  placeOrder(order: PlaceOrderRequest): Promise<OpenOrder>;
  cancelOrder(orderId: string): Promise<void>;
  getOpenOrders(): Promise<OpenOrder[]>;
  getPositions(): Promise<Position[]>;
}

