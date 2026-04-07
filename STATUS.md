# Status

## Phase 0 - Project scaffolding

- Initialized `microalpha/` pnpm workspace scaffold with TS apps/packages.
- Added lint/typecheck/test scripts and baseline unit tests.
- Added Python research scaffold + `requirements.txt`.
- Added Docker Compose for Postgres + Redis.
- Added `.env.example` placeholders for Polymarket live credentials.

Validation:

- `npm run lint` -> PASS
- `npm run typecheck` -> PASS
- `npm run test` -> PASS

## Phase 1 - Polymarket adapter + trader CLI

- Implemented `VenueAdapter`-compatible Polymarket adapter using Gamma REST + CLOB WS patterns.
- Added market discovery with normalized market IDs/tokens and filtering support.
- Added resilient WS subscriptions (`subscribeOrderbook`, `subscribeTrades`) with reconnect backoff.
- Added trader CLI commands:
  - `list-markets [--btc-5m]`
  - `watch-market --market <marketId>`
- Added adapter parsing unit tests and CLI parsing/filter tests.

Validation:

- `npm run lint` -> PASS
- `npm run typecheck` -> PASS
- `npm run test` -> PASS

## Phase 2 - Data ingestion + storage

- Added `market-data` service:
  - subscribes to orderbook/trades
  - maintains in-memory top-of-book state
  - publishes events to Redis streams
- Added `storage-writer` service:
  - consumes Redis streams
  - batches inserts into Postgres on interval/size thresholds
- Added migration `0001_phase2_core_tables.sql` with:
  - `markets`
  - `orderbook_top`
  - `trades`
  - `bot_events`
- Added runtime config loader and SQL batching utility.
- Added tests for CLI parsing, runtime config, and SQL batch plan generation.

Validation:

- `npm run lint` -> PASS
- `npm run typecheck` -> PASS
- `npm run test` -> PASS

## Phase 3 - Feature engine

- Added `feature-engine` service that consumes market/orderbook/trade streams.
- Computes and updates per-market feature vectors each second:
  - `yes_mid`
  - `yes_spread`
  - `imbalance_top5`
  - `momentum_30s`
  - `rv_60s`
  - `time_to_expiry`
  - `liq_score`
- Publishes features to Redis key `features:{marketId}` with TTL.
- Added optional batched Postgres persistence to `features` table behind `FEATURES_PG_ENABLED`.
- Added migration `0002_phase3_features_table.sql`.
- Added unit tests for feature calculations.

Validation:

- `npm run lint` -> PASS
- `npm run typecheck` -> PASS
- `npm run test` -> PASS

## Phase 4 - Python backtester + baseline model artifact

- Replaced training scaffold with baseline logistic regression training pipeline.
- Added deterministic dataset loader with synthetic fallback in `research/common/dataset.py`.
- Training now exports artifact fields required by TS bot:
  - `model_type`, `features`, `coef`, `intercept`, `thresholds`, `version`
- Replaced backtester scaffold with a trade simulator using:
  - artifact probabilities (`p_up`)
  - edge vs market implied (`p_up - yes_mid`)
  - fee/spread/slippage assumptions
  - taker fill approximation (ask for long, bid for short)
- Backtester now reports trade counts, win rate, pnl, notional, and skip reasons.

Validation:

- `npm run lint` -> PASS
- `npm run typecheck` -> PASS
- `npm run test` -> PASS
- `python -m ...` scripts -> NOT RUN (Python executable unavailable in this environment)

## Phase 5 - Signal engine + paper trading

- Added `ArtifactLoader` to load and validate model artifact JSON.
- Added `SignalEngine` to compute `p_up` and `edge = p_up - yes_mid`.
- Added `PaperBroker` for simulated fills, exposure limits, positions, and rolling PnL.
- Added `paper-trader` service and CLI command.
- Trading policy enforces:
  - `abs(edge) > min_edge`
  - `liq_score >= min_liq_score`
  - `yes_spread <= SIGNAL_MAX_SPREAD`
- Added fixed sizing + max exposure controls.
- Publishes trade decision logs to `stream:bot_events` (persisted by `storage-writer` into Postgres `bot_events`).
- Publishes rolling paper metrics to Redis key `paper:metrics`.

Validation:

- `npm run lint` -> PASS
- `npm run typecheck` -> PASS
- `npm run test` -> PASS

## Phase 6 - Risk engine hard rails

- Added `RiskEngine` with hard rails:

## Operational Improvements - Auto-Retrain Watcher

- `paper:restart` now starts the auto-retrain watcher in the background by default.
- Restarts explicitly stop stale watcher processes before relaunching the stack.
- `/status` now exposes auto-retrain watcher state:
  - enabled/running
  - poll interval
  - min cycles trigger
  - last retrain timestamp
  - last promoted model version
  - last watcher outcome/error
  - cycles accumulated toward next retrain

Validation:

- `npm run lint` -> PASS
- `npm run typecheck` -> PASS
- `npm run test` -> PASS
  - `max_daily_loss_pct` (default 2%)
  - `max_position_pct_per_market` (default 2%)
  - `max_total_exposure_pct` (default 10%)
- Integrated risk checks into `paper-trader` pre-trade flow.
- Added kill-switch activation on repeated:
  - websocket disconnect-like stalls
  - order rejects
  - latency spikes
- Added risk state to rolling metrics payload and bot event logs.
- Extended runtime config + `.env.example` with risk thresholds and kill-switch settings.
- Added risk engine unit tests.

Validation:

- `npm run lint` -> PASS
- `npm run typecheck` -> PASS
- `npm run test` -> PASS


## Phase 7 - Live execution behind safety flag

- Added live execution path with `ExecutionBroker`:
  - taker-style limit order placement via venue adapter
  - stale order cancellation
  - periodic reconciliation of open orders and positions
- Added `live-trader` service and `signal-trader` mode-aware command.
- Enforced explicit live safety gate:
  - `TRADING_MODE=live` requires `LIVE_TRADING=true` or startup aborts.
- Extended Polymarket adapter live methods (`placeOrder`, `cancelOrder`, `getOpenOrders`, `getPositions`) using official CLOB client integration with lazy credential initialization.
- Extended runtime config and `.env.example` with live execution tuning and optional Polymarket API credentials.
- Added unit tests for live mode gate, CLI commands, and execution broker behavior.

Validation:

- `npm run lint` -> PASS
- `npm run typecheck` -> PASS
- `npm run test` -> PASS




## Phase 8 - Observability endpoints

- Upgraded `api-ts` metrics service to read paper/live metrics from Redis.
- Added normalized JSON status endpoints:
  - `/status`
  - `/metrics` (alias)
- Added health endpoint behavior with degraded status when Redis/metrics are stale.
- Added Redis-backed metrics provider with stale-data detection and mode selection (`paper` vs `live`).
- Added API unit tests for healthy/degraded health and status/metrics responses.
- Extended `.env.example` and README docs for API observability vars and usage.

Validation:

- `npm run lint` -> PASS
- `npm run typecheck` -> PASS
- `npm run test` -> PASS


## Post-Phase Fix - Storage Writer batch resilience

- Fixed repeated Postgres upsert conflict in `storage-writer` by deduplicating market rows per batch (`id` key) before `INSERT ... ON CONFLICT`.
- Added timestamp parsing guardrails so malformed historical rows are dropped with warnings instead of poisoning retries.
- Added regression unit tests for both:
  - market-row deduplication behavior
  - timestamp parser invalid-input handling

Validation:

- `npm run lint` -> PASS
- `npm run typecheck` -> PASS
- `npm run test` -> PASS
- Integration smoke -> PASS:
  - no repeated `ON CONFLICT ... affect row a second time` errors
  - no repeated `invalid input syntax for type timestamp with time zone` errors
  - invalid historical rows are dropped and logged as warnings


## Post-Phase Fix - Local dashboard and success-rate visualization

- Added a lightweight local dashboard served by `api-ts` at `/` (alias `/dashboard`).
- Dashboard now visualizes live status + PnL trend from `/status` and backtest success metrics from `/backtest`.
- Added `/backtest` endpoint in `api-ts` to serve `BACKTEST_RESULTS_PATH` JSON (default `research/artifacts/backtest_results.json`).
- Updated backtester to write JSON results via `--out` for frontend consumption.
- Added API unit tests for dashboard/backtest endpoints.

Validation:

- `npm run lint` -> PASS
- `npm run typecheck` -> PASS
- `npm run test` -> PASS
- API smoke -> PASS:
  - `/` returned `200`
  - `/status` returned `200`
  - `/backtest` returned `404` when results file absent (expected)


## Post-Phase Fix - Paper stack orchestration + BTC 5m discovery hardening

- Added `npm run paper:stack` orchestrator (`scripts/run-paper-stack.cjs`) to run local MVP services in one terminal:
  - `market-data --btc-5m`
  - `storage-writer`
  - `feature-engine`
  - `paper-trader`
  - `api-ts`
- Added `PAPER_MARKET_ARGS` env override for explicit market selection from the one-command launcher.
- Hardened BTC 5m market filtering to catch Polymarket directional intraday slug variants (including ET timestamp patterns like `...-10-30am-et`).
- Improved adapter market discovery paging (`MAX_MARKET_PAGES` with `MARKET_PAGE_SIZE`) so `list-markets --btc-5m` and `market-data --btc-5m` are less likely to miss markets due to first-page truncation.
- Updated README with single-command run path and dashboard metric expectations.

Validation:

- `npm run lint` -> PASS
- `npm run typecheck` -> PASS
- `npm run test` -> PASS

## Post-Phase Fix - 5m cycle visibility + BTC tracker + $5 paper sizing

- Added rolling market discovery in `market-data` so new BTC 5m contracts are auto-subscribed while the service is running.
- Extended paper trader resolution logic to record every observed cycle resolution (not only traded markets).

## Post-Phase Fix - Overnight stall hardening (kill-switch + visibility)

- Reduced false-positive risk-event accumulation by counting websocket-stale and latency-stale episodes once per stale period (instead of repeatedly every interval while stale persists).
- Added kill-switch cooldown auto-recovery for non-daily reasons via `RISK_KILL_SWITCH_COOLDOWN_SECONDS` (default `900s`), plus daily boundary reset of kill-switch/counters in `RiskEngine`.
- Stopped counting paper fill skips as risk order rejects to avoid artificial kill-switch trips from simulation constraints.
- Exposed kill-switch state in status/dashboard:
  - `kill_switch_active`
  - `kill_switch_reason`
  - `kill_switch_activated_at`
  - `kill_switch_cooldown_remaining_seconds`

Validation:

- `npm run lint` -> PASS
- `npm run typecheck` -> PASS
- `npm run test` -> PASS

## Post-Phase Fix - Resolved/expired market trade guard

- Added paper-trader entry guards to skip snapshots when:
  - `time_to_expiry <= 0`
  - market is already in resolved-cycle cache / known resolved outcome cache
- Added canonical-id-aware open-position checks to prevent duplicate/alias entries on the same cycle.
- Added late-settlement recovery path:
  - if a market is already marked resolved and a position still exists (id/alias mismatch timing), settle immediately using cached outcome.

Validation:

- `npm run lint` -> PASS
- `npm run typecheck` -> PASS
- `npm run test` -> PASS

## Post-Phase Fix - Cycle cadence sampling controls

- Added cadence controls to paper trader:
  - `PAPER_TRADE_EVERY_N_CYCLES` (default `1`)
  - `PAPER_TRADE_CYCLE_OFFSET` (default `0`)
  - `PAPER_FORCE_TRADE_ON_CADENCE` (default `false`)
- Cadence selection uses 5-minute expiry buckets so you can run deterministic sampling patterns (for example every other cycle with `N=2`).
- Optional force mode keeps spread/liquidity checks, but can force model-side entries when hold reason is only `edge_below_threshold`, increasing sample count for evaluation.

Validation:

- `npm run lint` -> PASS
- `npm run typecheck` -> PASS
- `npm run test` -> PASS

## Post-Phase Fix - Gamma lookup exact-match safety

- Tightened paper-trader Gamma lookup behavior to return metadata only on exact `conditionId`/`id`/`slug` matches (removed fallback to first search result).
- Prevents active markets from being incorrectly mapped to unrelated resolved markets during resolution/trade gating.

Validation:

- `npm run lint` -> PASS
- `npm run typecheck` -> PASS
- `npm run test` -> PASS

## Post-Phase Fix - Cadence parity from feature-derived expiry

- Updated cadence gating to derive expiry from feature snapshots (`timestamp + time_to_expiry`) when metadata is missing.
- Prevents false cadence skips caused by intermittent metadata lookup misses.
- Verified runtime start config includes:
  - `tradeEveryNCycles=2`
  - `tradeCycleOffset=0`
  - `forceTradeOnCadence=true`
- Verified new trade decisions after restart under cadence mode.

Validation:

- `npm run lint` -> PASS
- `npm run typecheck` -> PASS
- `npm run test` -> PASS

## Post-Phase Improvement - Real-data training pipeline

- Added `research.training.build_dataset` to build labeled datasets from real Postgres market history:
  - labels from resolved `paper-market-cycle-resolved` outcomes in `bot_events`
  - features reconstructed from `orderbook_top` near `expiry - snapshot_offset_seconds`
- Added `psycopg` dependency in `research/requirements.txt`.
- Updated train/backtest scripts so synthetic dataset generation is explicit (`--allow-synthetic-fallback`), preventing accidental model retraining on synthetic data.
- Updated README commands for:
  - build real dataset
  - train from real dataset
  - backtest from real dataset
- Added Polymarket-implied BTC tracker in metrics payload (`btcTracker`) using active market YES midpoint/spread and time-to-expiry.
- Added dashboard sections for:
  - BTC tracker
  - Recent 5m cycle resolutions (`traded=true|false`)
  - explicit trade notional sizing values
- Added notional-based paper sizing defaults:
  - minimum trade notional = `max(PAPER_MIN_TRADE_NOTIONAL_USD, POLYMARKET_MIN_ORDER_NOTIONAL_USD)`
  - target trade notional = `PAPER_TARGET_TRADE_NOTIONAL_USD`
- Updated `.env.example` and README with new vars and status fields.

Validation:

- `npm run lint` -> PASS
- `npm run typecheck` -> PASS
- `npm run test` -> PASS

## Post-Phase Fix - Explicit market slug/embed tracking

- Added `PAPER_TRACK_MARKETS` parsing in paper trader for comma-separated market refs.
- Parser accepts condition IDs, slugs, Polymarket event URLs, and embed URLs/snippets (`market=`).

## Post-Phase Fix - Rolling BTC 5m execution stability

- Switched BTC 5m fallback discovery in `market-data` to Gamma `events` + `tag_slug=up-or-down` with strict slug + expiry window filtering.
- Tightened 5m filter logic so only explicit 5-minute contracts match (prevents `15m` bleed-through).
- Normalized WS timestamps (unix seconds/millis -> UTC ISO) in adapter and storage parser.
- Sorted orderbook levels before top-of-book selection (`bids` desc, `asks` asc), eliminating artificial wide spreads from unsorted payloads.
- Added regression tests for:
  - timestamp normalization/parsing
  - strict 5m filtering behavior
- Verified local stack now produces active paper trading on BTC 5m with live tracker updates at `http://localhost:8080`.

Validation:

- `npm run lint` -> PASS
- `npm run typecheck` -> PASS
- `npm run test` -> PASS

## Post-Phase Improvement - Cycle export, /cycles API, and safe restart helper

- Added `GET /cycles?limit=...` in `api-ts` to return recent cycle resolutions from Postgres.
- Updated dashboard hint to point to the full `/cycles` history endpoint.
- Added `npm run paper:restart` (`scripts/restart-paper-stack.cjs`) that:
  - stops existing paper-stack wrapper if running
  - waits for Docker daemon readiness
  - starts Postgres + Redis
  - waits for Redis `PONG`
  - launches `npm run paper:stack`
  - applies safe default envs (can still be overridden): cadence=2, no forced cadence trades, max open positions=3, max spread=0.02
- Exported last 200 settled cycles for analysis/training workflows to:
  - `research/artifacts/settled_cycles_last200.csv`
  - `research/artifacts/training_data_live_last200.csv`

## Post-Phase Evaluation - Trained model + live win-rate monitoring

- Installed research dependencies and trained a non-placeholder logistic artifact:
  - `python -m research.training.train --out research/artifacts/model.json`
  - artifact version: `2026-03-08_0408`
- Ran backtest and refreshed dashboard data:
  - `python -m research.backtester.run --artifact research/artifacts/model.json --min-edge 0.02 --out research/artifacts/backtest_results.json`
- Adjusted paper-trader execution behavior for cleaner cycle-level evaluation:
  - focuses entries on nearest-expiry BTC 5m market when no explicit allowlist
  - prevents repeated entries on a market while an open position already exists
- Relaunched stack with `SIGNAL_MIN_EDGE=0.02` for practical live signal frequency.

Validation:

- `npm run lint` -> PASS
- `npm run typecheck` -> PASS
- `npm run test` -> PASS

## Post-Phase Fix - Anti-stall trade pacing

- Added nearest-expiry-only trade focus (when no explicit market allowlist) so paper entries target the active BTC 5m cycle.
- Added `PAPER_MAX_OPEN_POSITIONS` (default `1`) to prevent unresolved position buildup across many future cycles.
- Updated docs/env:
  - `.env.example` with `PAPER_MAX_OPEN_POSITIONS`
  - README paper-trading section with concurrent position cap behavior

Validation:

- `npm run lint` -> PASS
- `npm run typecheck` -> PASS
- `npm run test` -> PASS
- Paper trader now pre-registers tracked refs at startup, resolves metadata through Gamma, and includes tracked markets in cycle-resolution polling.
- Resolution polling now canonicalizes market identity via condition id to avoid duplicate cycle accounting between slug/id aliases.
- Updated `.env.example` and `README.md` with `PAPER_TRACK_MARKETS` usage examples.

Validation:

- `npm run lint` -> PASS
- `npm run typecheck` -> PASS
- `npm run test` -> PASS

## Post-Phase Fix - Explicit slug resolver in market-data + single-market feature filter

- Added Gamma fallback resolver in `market-data` for explicit `--market` refs so slugs/URLs map to condition IDs even when adapter active-market search misses.
- Tightened explicit market resolution to require exact id/slug match (avoids accidental fallback to unrelated markets).
- Added paper-trader startup cleanup for stale `features:*` keys to avoid cross-run contamination.
- Added single-market guard: when `PAPER_TRACK_MARKETS` is set, paper-trader ignores feature snapshots for non-target markets.

Validation:

- `npm run lint` -> PASS
- `npm run typecheck` -> PASS
- `npm run test` -> PASS

## Post-Phase Improvement - Walk-forward tuning + runtime signal quality gates

- Added walk-forward enhancements in `research.backtester.walk_forward`:
  - selectable fold objective (`pnl` or `win_rate`)
  - correct aggregate `avg_abs_edge` tracking
  - persisted threshold recommendation for runtime use
- Added one-command tuning pipeline `research.training.tune_model` and root scripts:
  - `npm run research:walk-forward`
  - `npm run research:tune`
- Added runtime signal quality guards:
  - cost-aware edge floor (`spread/2 + fee + slippage`) in signal engine
  - configurable via `SIGNAL_FEE_RATE`, `SIGNAL_SLIPPAGE_BPS`, `SIGNAL_USE_COST_FLOOR`
- Added training-aligned entry window gating:
  - paper: `PAPER_ENTRY_MIN_TTE_SECONDS`, `PAPER_ENTRY_MAX_TTE_SECONDS`
  - live: `LIVE_ENTRY_MIN_TTE_SECONDS`, `LIVE_ENTRY_MAX_TTE_SECONDS`
- Updated `paper:restart` helper:
  - auto-loads `recommended_thresholds` from `research/artifacts/walk_forward_results.json` when present
  - applies updated safe defaults for entry window and signal cost model

Validation:

- `npm run lint` -> PASS
- `npm run typecheck` -> PASS
- `npm run test` -> PASS

## Post-Phase Improvement - Pattern-aware signal controls + diagnostics

- Reviewed live status and recent trade outcomes; identified recurrent loss regimes:
  - `buy_yes` when market YES mid is very low (strong contrarian)
  - `buy_no` when market YES mid is very high (strong contrarian)
- Added side-aware signal controls:
  - `SIGNAL_BUY_YES_EDGE_MULTIPLIER`
  - `SIGNAL_BUY_NO_EDGE_MULTIPLIER`
  - `SIGNAL_EXTREME_CONTRARIAN_MID_THRESHOLD`
- Added signal engine guards/reasons:
  - `edge_below_side_threshold`
  - `extreme_contrarian`
- Extended paper/live trader policy wiring to apply the new controls.
- Added pattern diagnostics in paper metrics payload and API/dashboard:
  - grouped by action
  - grouped by yes-mid bucket
  - grouped by edge bucket
  - exposed in `/status` as `pattern_stats`

Validation:

- `npm run lint` -> PASS
- `npm run typecheck` -> PASS
- `npm run test` -> PASS

## Post-Phase Improvement - Conviction-based paper trade sizing

- Added conviction-based notional sizing for paper mode:
  - low-confidence trades remain near minimum notional
  - high-confidence trades scale up to max notional
- New controls:
  - `PAPER_DYNAMIC_NOTIONAL_ENABLED`
  - `PAPER_MAX_TRADE_NOTIONAL_USD`
  - `PAPER_CONVICTION_EDGE_LOW`
  - `PAPER_CONVICTION_EDGE_HIGH`
- Added sizing utility + unit tests:
  - `apps/trader-ts/src/services/convictionSizing.ts`
  - `apps/trader-ts/test/services/convictionSizing.test.ts`
- Exposed sizing telemetry in status payload/dashboard:
  - `trade_max_notional_usd`
  - `conviction_sizing_enabled`
  - `conviction_edge_low`
  - `conviction_edge_high`

Validation:

- `npm run lint` -> PASS
- `npm run typecheck` -> PASS
- `npm run test` -> PASS

## Post-Phase Improvement - Shadow cycle scoring + bounded exploration

- Added deterministic shadow scoring in paper trader:
  - stores per-cycle model/policy decision context
  - resolves every cycle with `paper-shadow-cycle-resolved` bot events
  - computes hypothetical PnL and win rates for model direction and policy decision
- Added bounded exploration mode in paper trader:
  - explores only near-threshold hold reasons
  - deterministic sampling by market/timestamp hash
  - fixed small exploration notional with strict risk checks still enforced
- Extended metrics/status payload and dashboard:
  - exploration controls and outcomes (eligible/selected/trades/win-rate/PnL)
  - shadow outcomes (settled cycles/model win-rate/policy win-rate/recent shadow cycles)
- Added exploration policy helper + unit tests:
  - `apps/trader-ts/src/services/explorationPolicy.ts`
  - `apps/trader-ts/test/services/explorationPolicy.test.ts`
- Updated `.env.example`, `README.md`, and `paper:restart` defaults with new shadow/exploration variables.

Validation:

- `npm run lint` -> PASS
- `npm run typecheck` -> PASS
- `npm run test` -> PASS

## Post-Phase Improvement - PnL timeframes + live BTC reference in dashboard

- Added API-enriched PnL windows in `/status`:
  - `pnl_windows` with `1h`, `5h`, `24h`, and `all` aggregates
  - computed from settled trade outcomes (`paper-pattern-outcome`) in Postgres
- Added `btc_live_price` block in `/status`:
  - includes current BTC/USD spot, timestamp, and linked Polymarket market metadata
  - includes `polymarket_resolution_source` from active BTC up/down market metadata
- Added dashboard UI sections:
  - `PnL By Timeframe`
  - live BTC reference price fields alongside existing Polymarket implied tracker
- Added `API_ENRICHMENT_CACHE_MS` env knob for cached status enrichment polling.

Validation:

- `npm run lint` -> PASS
- `npm run typecheck` -> PASS
- `npm run test` -> PASS

## Post-Phase Improvement - Auto-retrain on new live cycles

- Added automation script: `scripts/auto-retrain-on-new-data.cjs`.
- Added npm commands:
  - `npm run research:auto-retrain` (single check)
  - `npm run research:auto-retrain:watch` (continuous polling)
- Runner behavior:
  - tracks settled-cycle count from Postgres `bot_events` (`paper-market-cycle-resolved`)
  - retrains only after configurable new-cycle threshold
  - rebuilds dataset + runs tuning pipeline + writes updated model artifact
  - stores durable runner state in `research/artifacts/runtime-backups/auto_retrain_state.json`
  - logs automation activity to `run-logs/auto-retrain.log`
  - triggers `paper:restart` automatically after successful retrain (configurable)
- Updated `.env.example` and `README.md` with automation variables and usage.

## Post-Phase Reliability Improvement - Overnight recovery + faster data incorporation

- Hardened `paper:restart` cleanup (`scripts/restart-paper-stack.cjs`) to:
  - terminate stale paper stack node processes
  - terminate stale API listener on port `8080`
  - reduce restart failures caused by lingering processes (`EADDRINUSE`)
- Upgraded auto-retrain watcher (`scripts/auto-retrain-on-new-data.cjs`) with liveness recovery:
  - health endpoint monitoring (`AUTO_RETRAIN_STACK_HEALTH_URL`)
  - stale-cycle detection (`AUTO_RETRAIN_STALE_CYCLE_MINUTES`)
  - automatic stack restart on unhealthy/stale state with cooldown (`AUTO_RETRAIN_STACK_RESTART_COOLDOWN_SECONDS`)
- Reduced default retrain trigger from `200` to `50` new settled cycles so fresh data is incorporated sooner.
- Updated `.env.example` and `README.md` for new recovery controls.

## Post-Phase Tuning - High-conviction size increase

- Updated conviction sizing so full notional is reached at `75%` conviction score.
- Raised effective max paper trade notional floor for high-conviction entries to `$20`.
- Updated defaults/docs:
  - `PAPER_MAX_TRADE_NOTIONAL_USD=20`
  - `paper:restart` default max notional now `20`

## Post-Phase Fix - Backtest parity + stricter EV gate + buy-no clamp

- Fixed backtest/live pricing parity for `buy_no` in `research/backtester/run.py`:
  - NO entries now use `no_mid + half_spread + slippage`
  - NO payout now uses `1 - outcome_up` consistently with paper broker settlement logic
- Added stricter expected-value gating in signal engine:
  - new env/config controls:
    - `SIGNAL_COST_FLOOR_MULTIPLIER`
    - `SIGNAL_MIN_EXPECTED_EDGE_BUFFER`
  - runtime edge threshold now requires:
    - `max(min_edge, (cost_floor * SIGNAL_COST_FLOOR_MULTIPLIER) + SIGNAL_MIN_EXPECTED_EDGE_BUFFER)`
- Added side-specific `buy_no` clamp:
  - new env/config: `SIGNAL_BUY_NO_MIN_ABS_EDGE`
  - `buy_no` requires `abs(edge)` to clear both side multiplier and hard floor
- Wired new signal controls into both paper and live traders.
- Updated `paper:restart` defaults to apply stronger conservative settings:
  - `SIGNAL_BUY_NO_EDGE_MULTIPLIER=1.6`
  - `SIGNAL_BUY_NO_MIN_ABS_EDGE=0.1`
  - `SIGNAL_COST_FLOOR_MULTIPLIER=1.25`
  - `SIGNAL_MIN_EXPECTED_EDGE_BUFFER=0.005`
- Updated docs and examples (`README.md`, `.env.example`) and added/extended unit tests.

Validation:

- `npm run lint` -> PASS
- `npm run typecheck` -> PASS
- `npm run test` -> PASS
