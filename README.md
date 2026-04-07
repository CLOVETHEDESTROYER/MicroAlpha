# Microalpha MVP

Microalpha is a production-minded MVP framework for trading BTC 5-minute Up/Down prediction markets on Polymarket.

Current status:

- Phase 0 complete: monorepo/tooling/docker/python scaffolding
- Phase 1 complete: Polymarket adapter (market discovery + WS subscriptions) and trader CLI
- Phase 2 complete: market-data ingestion + Redis stream pipeline + Postgres storage writer
- Phase 3 complete: feature engine (1s feature vectors to Redis + optional Postgres batch persistence)
- Phase 4 complete: reproducible Python training + backtesting pipeline and model artifact export
- Phase 5 complete: signal engine + paper trading broker with edge-based policy and rolling PnL
- Phase 6 complete: risk engine hard rails and kill-switch controls
- Phase 7 complete: live execution broker behind explicit safety flags
- Phase 8 complete: observability endpoints with live/paper status from Redis

## Workspace Layout

```text
microalpha/
  apps/
    trader-ts/
    api-ts/
  packages/
    core/
    polymarket-adapter/
    feature-lib/
  research/
    backtester/
    training/
    artifacts/
    notebooks/
  infra/
    docker/
    migrations/
```

## Prerequisites

- Node.js 20+
- npm 10+ (or pnpm 9+)
- Python 3.11+ (for `research/*` scripts)
- Docker + Docker Compose

## Setup

```bash
cd microalpha
npm install
cp .env.example .env
```

If you prefer pnpm, workspace config is ready via `pnpm-workspace.yaml`.

## Environment Variables

All runtime variables are declared in `.env.example`.

- Runtime: `NODE_ENV`, `LOG_LEVEL`, `TZ`
- Trading safety: `TRADING_MODE`, `LIVE_TRADING`
- Polymarket endpoints/auth: `POLYMARKET_API_URL`, `POLYMARKET_WS_URL`, `POLYMARKET_GAMMA_API_URL`, `POLYMARKET_PRIVATE_KEY`, `POLYMARKET_PROXY_ADDRESS`, `POLYMARKET_CHAIN_ID`, `POLYMARKET_SIGNATURE_TYPE`, optional `POLYMARKET_API_KEY`, `POLYMARKET_API_SECRET`, `POLYMARKET_API_PASSPHRASE`
- Postgres: `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, optional `POSTGRES_URL`
- Redis: `REDIS_HOST`, `REDIS_PORT`, optional `REDIS_URL`
- Stream names: `STREAM_MARKETS`, `STREAM_ORDERBOOK_TOP`, `STREAM_TRADES`, `STREAM_BOT_EVENTS`
- Batch/read tuning: `BATCH_INTERVAL_SECONDS`, `MAX_BATCH_SIZE`, `REDIS_READ_BLOCK_MS`, `REDIS_READ_COUNT`
- Feature engine: `FEATURE_INTERVAL_SECONDS`, `FEATURE_REDIS_TTL_SECONDS`, `FEATURE_LIQ_DEPTH_TARGET`, `FEATURES_PG_ENABLED`
- Signal/model: `MODEL_ARTIFACT_PATH`, `SIGNAL_POLL_MS`, `SIGNAL_MAX_SPREAD`, `SIGNAL_FEE_RATE`, `SIGNAL_SLIPPAGE_BPS`, `SIGNAL_USE_COST_FLOOR`, `SIGNAL_COST_FLOOR_MULTIPLIER`, `SIGNAL_MIN_EXPECTED_EDGE_BUFFER`, `SIGNAL_BUY_YES_EDGE_MULTIPLIER`, `SIGNAL_BUY_NO_EDGE_MULTIPLIER`, `SIGNAL_BUY_NO_MIN_ABS_EDGE`, `SIGNAL_EXTREME_CONTRARIAN_MID_THRESHOLD`, optional `SIGNAL_MIN_EDGE`, optional `SIGNAL_MIN_LIQ_SCORE`
- Paper trading: `PAPER_TRADE_SIZE`, `PAPER_MIN_TRADE_NOTIONAL_USD`, `PAPER_TARGET_TRADE_NOTIONAL_USD`, `PAPER_DYNAMIC_NOTIONAL_ENABLED`, `PAPER_MAX_TRADE_NOTIONAL_USD`, `PAPER_CONVICTION_EDGE_LOW`, `PAPER_CONVICTION_EDGE_HIGH`, `PAPER_SHADOW_ENABLED`, `PAPER_SHADOW_NOTIONAL_USD`, `PAPER_EXPLORATION_ENABLED`, `PAPER_EXPLORATION_RATE`, `PAPER_EXPLORATION_NOTIONAL_USD`, `PAPER_EXPLORATION_MAX_EDGE_GAP`, `PAPER_EXPLORATION_REASONS`, `POLYMARKET_MIN_ORDER_NOTIONAL_USD`, `PAPER_SLIPPAGE_BPS`, `PAPER_INITIAL_CAPITAL`, `PAPER_TRADE_COOLDOWN_SECONDS`, `PAPER_METRICS_KEY`, `PAPER_METRICS_TTL_SECONDS`, `PAPER_METRICS_LOG_INTERVAL_SECONDS`, `PAPER_RESOLUTION_POLL_SECONDS`, `PAPER_RESOLUTION_GRACE_SECONDS`, `PAPER_RESOLUTION_CONFIDENCE`, `PAPER_SETTLEMENT_HISTORY_LIMIT`, `PAPER_MAX_OPEN_POSITIONS`, `PAPER_TRADE_EVERY_N_CYCLES`, `PAPER_TRADE_CYCLE_OFFSET`, `PAPER_FORCE_TRADE_ON_CADENCE`, `PAPER_ENTRY_MIN_TTE_SECONDS`, `PAPER_ENTRY_MAX_TTE_SECONDS`, `MARKET_DISCOVERY_INTERVAL_SECONDS`, optional `PAPER_MARKET_ARGS`, optional `PAPER_TRACK_MARKETS`
- Live execution: `LIVE_STALE_ORDER_TIMEOUT_SECONDS`, `LIVE_RECONCILE_INTERVAL_SECONDS`, `LIVE_METRICS_KEY`, `LIVE_METRICS_TTL_SECONDS`, `LIVE_ENTRY_MIN_TTE_SECONDS`, `LIVE_ENTRY_MAX_TTE_SECONDS`
- Risk rails and kill switch: `RISK_MAX_DAILY_LOSS_PCT`, `RISK_MAX_POSITION_PCT_PER_MARKET`, `RISK_MAX_TOTAL_EXPOSURE_PCT`, `RISK_KILL_SWITCH_WINDOW_SECONDS`, `RISK_KILL_SWITCH_COOLDOWN_SECONDS`, `RISK_KILL_SWITCH_WS_DISCONNECTS`, `RISK_KILL_SWITCH_ORDER_REJECTS`, `RISK_KILL_SWITCH_LATENCY_SPIKES`, `RISK_LATENCY_SPIKE_MS`, `RISK_WS_STALE_MS`
- Metrics API: `METRICS_PORT`, `API_STATUS_STALE_SECONDS`, `API_ENRICHMENT_CACHE_MS`
- Auto-retrain automation: `AUTO_RETRAIN_WATCH_ENABLED`, `AUTO_RETRAIN_POLL_SECONDS`, `AUTO_RETRAIN_MIN_NEW_CYCLES`, `AUTO_RETRAIN_COOLDOWN_SECONDS`, `AUTO_RETRAIN_MAX_CONSECUTIVE_FAILURES`, `AUTO_RETRAIN_RESTART_UNHEALTHY_STACK`, `AUTO_RETRAIN_STACK_HEALTH_URL`, `AUTO_RETRAIN_HEALTH_TIMEOUT_MS`, `AUTO_RETRAIN_STACK_RESTART_COOLDOWN_SECONDS`, `AUTO_RETRAIN_STALE_CYCLE_MINUTES`, `AUTO_RETRAIN_BOOTSTRAP_RETRAIN`, `AUTO_RETRAIN_RESTART_AFTER_TRAIN`, `AUTO_RETRAIN_ALLOW_SYNTHETIC_FALLBACK`, `AUTO_RETRAIN_TRADED_ONLY`, `AUTO_RETRAIN_LOOKBACK_HOURS`, `AUTO_RETRAIN_SNAPSHOT_OFFSET_SECONDS`, `AUTO_RETRAIN_LIQ_DEPTH_TARGET`, `AUTO_RETRAIN_MIN_ROWS`, `AUTO_RETRAIN_PYTHON_BIN`, `AUTO_RETRAIN_STATE_PATH`, `AUTO_RETRAIN_DATA_PATH`, `AUTO_RETRAIN_MODEL_PATH`, `AUTO_RETRAIN_WALK_FORWARD_PATH`, `AUTO_RETRAIN_BACKTEST_PATH`, `AUTO_RETRAIN_SUMMARY_PATH`, `AUTO_RETRAIN_CANDIDATE_MODEL_PATH`, `AUTO_RETRAIN_CANDIDATE_WALK_FORWARD_PATH`, `AUTO_RETRAIN_CANDIDATE_BACKTEST_PATH`, `AUTO_RETRAIN_CANDIDATE_SUMMARY_PATH`, `AUTO_RETRAIN_DECISION_PATH`, `AUTO_RETRAIN_CHAMPION_OBJECTIVE`, `AUTO_RETRAIN_CHAMPION_MIN_TRADES`, `AUTO_RETRAIN_CHAMPION_MIN_PNL_DELTA`, `AUTO_RETRAIN_CHAMPION_MIN_WIN_RATE_DELTA`, `AUTO_RETRAIN_LOG_PATH`

## Local Infrastructure

```bash
docker compose up -d postgres redis
```

## Apply DB Migrations

```bash
docker exec -i microalpha-postgres psql -U microalpha -d microalpha < infra/migrations/0001_phase2_core_tables.sql
docker exec -i microalpha-postgres psql -U microalpha -d microalpha < infra/migrations/0002_phase3_features_table.sql
```

## Quality Gates

```bash
npm run lint
npm run typecheck
npm run test
```

## Trader CLI

### Market discovery + watch

```bash
npm --workspace @microalpha/trader-ts run build
npm --workspace @microalpha/trader-ts run start -- list-markets
npm --workspace @microalpha/trader-ts run start -- list-markets --btc-5m
npm --workspace @microalpha/trader-ts run start -- watch-market --market <marketId>
```

### Data + storage + features + paper trading services

Single command (recommended):

```bash
npm run paper:stack
```

Safe restart command (checks Docker + Redis readiness first):

```bash
npm run paper:restart
```

`paper:restart` also applies safe paper defaults unless you override them:

- `PAPER_TRADE_EVERY_N_CYCLES=2`
- `PAPER_FORCE_TRADE_ON_CADENCE=false`
- `PAPER_MAX_OPEN_POSITIONS=3`
- `PAPER_ENTRY_MIN_TTE_SECONDS=45`
- `PAPER_ENTRY_MAX_TTE_SECONDS=120`
- `PAPER_DYNAMIC_NOTIONAL_ENABLED=true`
- `PAPER_MAX_TRADE_NOTIONAL_USD=20`
- `PAPER_CONVICTION_EDGE_LOW=0.05`
- `PAPER_CONVICTION_EDGE_HIGH=0.15`
- `PAPER_SHADOW_ENABLED=true`
- `PAPER_SHADOW_NOTIONAL_USD=5`
- `PAPER_EXPLORATION_ENABLED=false`
- `PAPER_EXPLORATION_RATE=0.1`
- `PAPER_EXPLORATION_NOTIONAL_USD=5`
- `PAPER_EXPLORATION_MAX_EDGE_GAP=0.01`
- `PAPER_EXPLORATION_REASONS=edge_below_threshold,edge_below_cost_floor,edge_below_side_threshold`
- `AUTO_RETRAIN_WATCH_ENABLED=true`
- `SIGNAL_MAX_SPREAD=0.06`
- `SIGNAL_FEE_RATE=0.002`
- `SIGNAL_SLIPPAGE_BPS=5`
- `SIGNAL_USE_COST_FLOOR=true`
- `SIGNAL_COST_FLOOR_MULTIPLIER=1.25`
- `SIGNAL_MIN_EXPECTED_EDGE_BUFFER=0.005`
- `SIGNAL_BUY_NO_EDGE_MULTIPLIER=1.6`
- `SIGNAL_BUY_NO_MIN_ABS_EDGE=0.1`

If `research/artifacts/walk_forward_results.json` exists, `paper:restart` auto-loads:

- `SIGNAL_MIN_EDGE` from `recommended_thresholds.min_edge`
- `SIGNAL_MIN_LIQ_SCORE` from `recommended_thresholds.min_liq_score`
- `SIGNAL_MAX_SPREAD` from `recommended_thresholds.max_spread` (unless already set)

Optional market override examples:

```bash
PAPER_MARKET_ARGS="--market <marketId-or-slug>" npm run paper:stack
PAPER_TRACK_MARKETS="https://polymarket.com/event/btc-updown-5m-1772923800" npm run paper:stack
```

Run in separate terminals:

```bash
# 1) ingest market data from Polymarket websocket -> Redis streams
npm --workspace @microalpha/trader-ts run start -- market-data --btc-5m

# optional explicit markets
npm --workspace @microalpha/trader-ts run start -- market-data --market <marketId-or-slug>

# 2) consume Redis streams -> batch writes to Postgres every N seconds
npm --workspace @microalpha/trader-ts run start -- storage-writer

# 3) compute feature vectors every second -> Redis keys features:{marketId}
npm --workspace @microalpha/trader-ts run start -- feature-engine

# 4) run paper trading using model artifact + features
npm --workspace @microalpha/trader-ts run start -- paper-trader

# 5) metrics/dashboard API
npm --workspace @microalpha/api-ts run start

# 6) auto-select trader based on TRADING_MODE
npm --workspace @microalpha/trader-ts run start -- signal-trader

# 7) force live-trader command (requires TRADING_MODE=live and LIVE_TRADING=true)
npm --workspace @microalpha/trader-ts run start -- live-trader
```

## Data Flow

- `market-data` subscribes to orderbook/trade updates and publishes to Redis streams:
  - `stream:markets`
  - `stream:orderbook_top`
  - `stream:trades`
  - `stream:bot_events`
- `storage-writer` reads these streams and batch inserts to Postgres:
  - `markets`
  - `orderbook_top`
  - `trades`
  - `bot_events`
- `feature-engine` reads market/orderbook/trade streams and computes per-market vectors each second:
  - `yes_mid`
  - `yes_spread`
  - `imbalance_top5` (best-bid/ask approximation)
  - `momentum_30s`
  - `rv_60s`
  - `time_to_expiry`
  - `liq_score`
- `paper-trader` loads `research/artifacts/model.json`, computes `p_up` and `edge = p_up - yes_mid`, applies policy thresholds, executes simulated fills, and publishes trade decisions to `stream:bot_events`.
- `live-trader` reuses the same signal/risk policy but routes execution through the venue adapter with taker-style limit prices, stale-order cancelation, and periodic order/position reconciliation.
- `api-ts` reads rolling Redis metrics keys and serves `/health`, `/status`, and `/metrics` JSON for dashboards/probes.

Outputs:

- Redis key `features:{marketId}` (JSON, TTL)
- Optional Postgres table `features` when `FEATURES_PG_ENABLED=true`
- Redis key `paper:metrics` (rolling paper PnL, exposure, and risk state)
- Redis key `live:metrics` (rolling live PnL/health snapshot)
- Trade decision logs in Postgres `bot_events` via `storage-writer`

Hot path design: no per-tick Postgres writes; DB writes are buffered and flushed in batches.

## Paper Trading Policy

Paper trader executes only when all conditions pass:

- `abs(edge) > min_edge` (artifact or env override)
- `liq_score >= min_liq_score` (artifact or env override)
- `yes_spread <= SIGNAL_MAX_SPREAD`
- `abs(edge)` exceeds strict expected-cost floor when `SIGNAL_USE_COST_FLOOR=true` (`(spread/2 + fee + slippage) * SIGNAL_COST_FLOOR_MULTIPLIER + SIGNAL_MIN_EXPECTED_EDGE_BUFFER`)
- side-specific edge floor is applied (`SIGNAL_BUY_YES_EDGE_MULTIPLIER`, `SIGNAL_BUY_NO_EDGE_MULTIPLIER`) plus hard `buy_no` clamp (`SIGNAL_BUY_NO_MIN_ABS_EDGE`)
- extreme contrarian trades are blocked near market boundaries via `SIGNAL_EXTREME_CONTRARIAN_MID_THRESHOLD`
- `time_to_expiry` is within entry window (`PAPER_ENTRY_MIN_TTE_SECONDS`..`PAPER_ENTRY_MAX_TTE_SECONDS`)

Position sizing:

- fixed `PAPER_TRADE_SIZE` fallback
- conviction-based notional scaling when `PAPER_DYNAMIC_NOTIONAL_ENABLED=true`:
  - low confidence near `PAPER_MIN_TRADE_NOTIONAL_USD`
  - high confidence up to `PAPER_MAX_TRADE_NOTIONAL_USD`
  - confidence is derived from `abs(edge)` between `PAPER_CONVICTION_EDGE_LOW` and `PAPER_CONVICTION_EDGE_HIGH`
  - full max size is reached once conviction score hits `75%`
- cooldown between trades per market: `PAPER_TRADE_COOLDOWN_SECONDS`
- cap concurrent open positions: `PAPER_MAX_OPEN_POSITIONS` (default `1`)
- optional cycle cadence gate: `PAPER_TRADE_EVERY_N_CYCLES` + `PAPER_TRADE_CYCLE_OFFSET`
- optional sample-collection mode: `PAPER_FORCE_TRADE_ON_CADENCE=true` (forces model side only when hold reason is `edge_below_threshold`)
- shadow diagnostics: `PAPER_SHADOW_ENABLED=true` logs model-vs-outcome cycle scoring even when no trade is placed
- optional exploration sampler (for additional labels): set `PAPER_EXPLORATION_ENABLED=true` with bounded rate/notional and near-threshold hold reasons (`PAPER_EXPLORATION_*`)

## Safety

Hard rails in Phase 6:

- max daily loss: `RISK_MAX_DAILY_LOSS_PCT` (default `0.02`)
- max position exposure per market: `RISK_MAX_POSITION_PCT_PER_MARKET` (default `0.02`)
- max total exposure: `RISK_MAX_TOTAL_EXPOSURE_PCT` (default `0.1`)

Kill-switch triggers in rolling window (`RISK_KILL_SWITCH_WINDOW_SECONDS`):

- repeated websocket-disconnect-like stalls in feature ingress
- repeated order rejects
- repeated latency spikes

Once kill-switch is active, trading decisions are blocked (`reason=kill_switch`) and risk state is emitted in metrics payloads and `bot_events`.
For non-daily kill-switch reasons, paper mode supports timed auto-recovery after `RISK_KILL_SWITCH_COOLDOWN_SECONDS` once counters fall back below thresholds.

Live-mode rails:

- runtime refuses live start unless both `TRADING_MODE=live` and `LIVE_TRADING=true`
- live orders are canceled when stale (`LIVE_STALE_ORDER_TIMEOUT_SECONDS`)
- open orders + positions are reconciled every `LIVE_RECONCILE_INTERVAL_SECONDS`

## Metrics API

Run API service:

```bash
npm --workspace @microalpha/api-ts run build
npm --workspace @microalpha/api-ts run start
```

Endpoints:

- `/`: dashboard UI
- `/dashboard`: alias of `/`
- `/health`: returns service + Redis/metrics freshness health (`200` when healthy, `503` when degraded)
- `/status`: normalized JSON status (`pnl`, `open_positions`, `open_orders`, `markets_tracked`, `markets_observed`, `trades_executed`, `settled_markets`, `win_rate`, `cycle_resolved`, `cycle_yes_count`, `cycle_no_count`, `trade_min_notional_usd`, `trade_target_notional_usd`, `trade_max_notional_usd`, `conviction_sizing_enabled`, `conviction_edge_low`, `conviction_edge_high`, exploration/shadow stats, `btc_tracker`, `btc_live_price`, `pnl_windows`, `ws_status`, `last_tick_ts`, `error_counts`, `kill_switch_active`, `kill_switch_reason`, `kill_switch_cooldown_remaining_seconds`, `recent_settlements`, `recent_cycles`, `recent_shadow_cycles`, `pattern_stats`)
- `/metrics`: alias of `/status` for simple scraping
- `/cycles?limit=200`: recent settled cycle history from Postgres (`paper-market-cycle-resolved`)
- `/backtest`: serves JSON from `BACKTEST_RESULTS_PATH` (default `research/artifacts/backtest_results.json`)

## Research Pipeline (Phase 4)

### Install Python deps

```bash
pip install -r research/requirements.txt
```

### Build real training dataset from Postgres (recommended)

```bash
python -m research.training.build_dataset \
  --out research/artifacts/training_data_live.csv \
  --lookback-hours 168 \
  --snapshot-offset-seconds 60
```

Notes:

- Uses resolved `paper-market-cycle-resolved` outcomes from `bot_events`.
- Reconstructs features from `orderbook_top` snapshots near `expiry - snapshot_offset_seconds`.
- Fails if not enough rows (`--min-rows`, default `100`).
- Use `--traded-only` if you only want markets where the paper bot actually traded.

### Train baseline logistic model artifact

```bash
python -m research.training.train \
  --data research/artifacts/training_data_live.csv \
  --out research/artifacts/model.json
```

Synthetic fallback is now opt-in only:

```bash
python -m research.training.train --out research/artifacts/model.json --allow-synthetic-fallback
```

### Run backtest with artifact probabilities vs market implied probability

```bash
python -m research.backtester.run \
  --artifact research/artifacts/model.json \
  --data research/artifacts/training_data_live.csv
```

### Walk-forward tuning + retrain (recommended)

```bash
npm run research:tune
```

Artifacts written:

- `research/artifacts/walk_forward_results.json`
- `research/artifacts/model.json`
- `research/artifacts/backtest_results.json`
- `research/artifacts/tuning_summary.json`

### Auto-retrain on new settled cycles

Run one check (retrain only if enough new cycle outcomes are available):

```bash
npm run research:auto-retrain
```

Run watcher mode (continuous polling + retrain + automatic `paper:restart` on success):

```bash
npm run research:auto-retrain:watch
```

`paper:restart` now launches the watcher in the background by default when `AUTO_RETRAIN_WATCH_ENABLED=true`. Watcher output goes to `run-logs/auto-retrain-watch-latest.log`, and `/status` includes watcher heartbeat plus the last retrain outcome/model.

Default trigger behavior:

- Wait until at least `AUTO_RETRAIN_MIN_NEW_CYCLES` new `paper-market-cycle-resolved` rows exist since last retrain (default `50`)
- Rebuild live dataset (`research.training.build_dataset`)
- Retune/retrain (`research.training.tune_model`)
- Run champion/challenger decision gate and only promote candidate when objective improves
- Persist runner state to `AUTO_RETRAIN_STATE_PATH`
- Persist decision payload to `AUTO_RETRAIN_DECISION_PATH`
- Append logs to `AUTO_RETRAIN_LOG_PATH`
- Restart paper stack when `AUTO_RETRAIN_RESTART_AFTER_TRAIN=true`
- Health recovery guard:
  - checks `AUTO_RETRAIN_STACK_HEALTH_URL` each poll
  - triggers `paper:restart` if health is unreachable/degraded or cycle feed is stale for `AUTO_RETRAIN_STALE_CYCLE_MINUTES`
  - rate-limits restart attempts with `AUTO_RETRAIN_STACK_RESTART_COOLDOWN_SECONDS`

Useful options:

- `--bootstrap-retrain` forces immediate retrain by resetting the baseline cycle count for that run
- Set `AUTO_RETRAIN_TRADED_ONLY=true` to train only on cycles where your policy entered a trade
- Set `AUTO_RETRAIN_LOOKBACK_HOURS` to limit training history (0 = full history)
- Set `AUTO_RETRAIN_CHAMPION_OBJECTIVE=pnl|win_rate` to choose promotion metric
- Set `AUTO_RETRAIN_CHAMPION_MIN_TRADES` to avoid promoting tiny-sample challengers
- Set `AUTO_RETRAIN_CHAMPION_MIN_PNL_DELTA` / `AUTO_RETRAIN_CHAMPION_MIN_WIN_RATE_DELTA` as promotion margins

Backtester policy:

- computes `p_up` from artifact logistic coefficients
- computes `edge = p_up - yes_mid` (market implied probability)
- trades only when:
  - `abs(edge) > min_edge`
  - `liq_score >= min_liq_score`
  - `yes_spread <= max_spread`
- simulates taker fills:
  - long at ask (`mid + spread/2 + slippage`)
  - short at bid (`mid - spread/2 - slippage`)

## Model Artifact Schema

`research/artifacts/model.json`:

```json
{
  "model_type": "logreg",
  "features": ["yes_mid", "yes_spread", "imbalance_top5", "momentum_30s", "rv_60s", "time_to_expiry", "liq_score"],
  "coef": [0.0],
  "intercept": 0.0,
  "thresholds": {"min_edge": 0.05, "min_liq_score": 0.7},
  "version": "YYYY-MM-DD_HHMM"
}
```

## Paper/Live Mode Safety

Live execution is available behind explicit guards:

- `TRADING_MODE=live`
- `LIVE_TRADING=true`

If `TRADING_MODE=live` is set without `LIVE_TRADING=true`, trader startup fails by design.

Core live credentials in `.env.example`:

- `POLYMARKET_PRIVATE_KEY`
- `POLYMARKET_PROXY_ADDRESS`
- optional `POLYMARKET_API_KEY`, `POLYMARKET_API_SECRET`, `POLYMARKET_API_PASSPHRASE`

## Artifact Location

- Model artifact JSON: `research/artifacts/model.json`
- Recommended real training dataset: `research/artifacts/training_data_live.csv`
- Optional synthetic fallback dataset: `research/artifacts/training_data.csv`

## Safety Notes

- Logger redacts metadata keys matching `secret`, `password`, `token`, `private`, `key`.
- Do not commit real API keys/private keys.
- Runtime defaults to `TRADING_MODE=paper`.














#   M i c r o A l p h a  
 