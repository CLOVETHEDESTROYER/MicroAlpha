BEGIN;

CREATE TABLE IF NOT EXISTS markets (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL,
  expiry_ts TIMESTAMPTZ NOT NULL,
  yes_token TEXT,
  no_token TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS orderbook_top (
  timestamp TIMESTAMPTZ NOT NULL,
  market_id TEXT NOT NULL,
  best_bid DOUBLE PRECISION NOT NULL,
  best_ask DOUBLE PRECISION NOT NULL,
  bid_size DOUBLE PRECISION NOT NULL,
  ask_size DOUBLE PRECISION NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_orderbook_top_market_ts
  ON orderbook_top (market_id, timestamp DESC);

CREATE TABLE IF NOT EXISTS trades (
  timestamp TIMESTAMPTZ NOT NULL,
  market_id TEXT NOT NULL,
  price DOUBLE PRECISION NOT NULL,
  size DOUBLE PRECISION NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('buy', 'sell'))
);

CREATE INDEX IF NOT EXISTS idx_trades_market_ts
  ON trades (market_id, timestamp DESC);

CREATE TABLE IF NOT EXISTS bot_events (
  timestamp TIMESTAMPTZ NOT NULL,
  level TEXT NOT NULL,
  service TEXT NOT NULL,
  message TEXT NOT NULL,
  meta_json JSONB NOT NULL DEFAULT '{}'::JSONB
);

CREATE INDEX IF NOT EXISTS idx_bot_events_ts
  ON bot_events (timestamp DESC);

COMMIT;
