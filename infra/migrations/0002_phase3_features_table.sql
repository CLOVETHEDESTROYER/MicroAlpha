BEGIN;

CREATE TABLE IF NOT EXISTS features (
  timestamp TIMESTAMPTZ NOT NULL,
  market_id TEXT NOT NULL,
  features_json JSONB NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_features_market_ts
  ON features (market_id, timestamp DESC);

COMMIT;
