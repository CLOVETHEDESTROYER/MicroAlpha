from __future__ import annotations

import argparse
import json
import os
import re
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path

import numpy as np
import pandas as pd
import psycopg

from research.common.dataset import FEATURE_COLUMNS, TARGET_COLUMN, validate_dataset

SLUG_EXPIRY_REGEX = re.compile(r"-(\d{10})$")


@dataclass(frozen=True)
class BuildStats:
    cycles_total: int
    cycles_with_expiry: int
    cycles_with_orderbook: int
    rows_written: int
    dropped_no_expiry: int
    dropped_no_orderbook: int
    output_path: str


def _resolve_postgres_url(explicit: str | None) -> str:
    if explicit:
        return explicit

    if os.getenv("POSTGRES_URL"):
        return os.environ["POSTGRES_URL"]

    host = os.getenv("POSTGRES_HOST", "localhost")
    port = os.getenv("POSTGRES_PORT", "5432")
    database = os.getenv("POSTGRES_DB", "microalpha")
    user = os.getenv("POSTGRES_USER", "microalpha")
    password = os.getenv("POSTGRES_PASSWORD", "microalpha")

    return f"postgresql://{user}:{password}@{host}:{port}/{database}"


def _parse_expiry_from_slug(slug: str) -> pd.Timestamp | None:
    match = SLUG_EXPIRY_REGEX.search(slug)
    if not match:
        return None

    epoch_seconds = int(match.group(1))
    return pd.to_datetime(epoch_seconds, unit="s", utc=True)


def _load_cycle_outcomes(
    connection: psycopg.Connection,
    *,
    lookback_hours: int,
    traded_only: bool,
) -> pd.DataFrame:
    filters = [
        "be.service = 'paper-trader'",
        "be.message = 'paper-market-cycle-resolved'",
        "be.meta_json ? 'marketId'",
        "lower(be.meta_json->>'outcome') in ('yes', 'no')",
    ]
    params: list[object] = []

    if traded_only:
        filters.append("(be.meta_json->>'traded')::boolean = true")

    if lookback_hours > 0:
        filters.append("be.timestamp >= now() - (%s * interval '1 hour')")
        params.append(lookback_hours)

    where_sql = " AND ".join(filters)
    query = f"""
        SELECT DISTINCT ON (be.meta_json->>'marketId')
            be.meta_json->>'marketId' AS market_id,
            COALESCE(be.meta_json->>'slug', '') AS slug,
            lower(be.meta_json->>'outcome') AS outcome,
            COALESCE((be.meta_json->>'traded')::boolean, false) AS traded,
            be.timestamp AS resolved_ts,
            m.expiry_ts AS market_expiry_ts
        FROM bot_events be
        LEFT JOIN markets m ON m.id = be.meta_json->>'marketId'
        WHERE {where_sql}
        ORDER BY (be.meta_json->>'marketId'), be.timestamp DESC
    """

    with connection.cursor() as cursor:
        cursor.execute(query, params)
        rows = cursor.fetchall()
        columns = [descriptor.name for descriptor in cursor.description]

    frame = pd.DataFrame(rows, columns=columns)
    if frame.empty:
        return frame

    frame["resolved_ts"] = pd.to_datetime(frame["resolved_ts"], utc=True, errors="coerce")
    frame["market_expiry_ts"] = pd.to_datetime(frame["market_expiry_ts"], utc=True, errors="coerce")

    expiry_from_slug = frame["slug"].apply(_parse_expiry_from_slug)
    frame["expiry_ts"] = frame["market_expiry_ts"].combine_first(expiry_from_slug)

    return frame


def _load_orderbook_window(
    connection: psycopg.Connection,
    market_ids: list[str],
    *,
    start_ts: pd.Timestamp,
    end_ts: pd.Timestamp,
) -> pd.DataFrame:
    query = """
        SELECT market_id, timestamp, best_bid, best_ask, bid_size, ask_size
        FROM orderbook_top
        WHERE market_id = ANY(%s)
          AND timestamp >= %s
          AND timestamp <= %s
        ORDER BY market_id, timestamp
    """

    with connection.cursor() as cursor:
        cursor.execute(query, [market_ids, start_ts.to_pydatetime(), end_ts.to_pydatetime()])
        rows = cursor.fetchall()
        columns = [descriptor.name for descriptor in cursor.description]

    frame = pd.DataFrame(rows, columns=columns)
    if frame.empty:
        return frame

    frame["timestamp"] = pd.to_datetime(frame["timestamp"], utc=True, errors="coerce")
    frame = frame.dropna(subset=["timestamp"]).reset_index(drop=True)
    return frame


def _compute_rv_60(mids: np.ndarray) -> float:
    if mids.size < 2:
        return 0.0

    valid = mids > 0
    mids = mids[valid]
    if mids.size < 2:
        return 0.0

    log_returns = np.diff(np.log(mids))
    return float(np.sqrt(np.sum(log_returns * log_returns)))


def build_real_dataset(
    *,
    output_path: Path,
    postgres_url: str,
    lookback_hours: int,
    snapshot_offset_seconds: int,
    liq_depth_target: float,
    traded_only: bool,
    min_rows: int,
) -> BuildStats:
    with psycopg.connect(postgres_url) as connection:
        cycles = _load_cycle_outcomes(connection, lookback_hours=lookback_hours, traded_only=traded_only)
        if cycles.empty:
            raise ValueError("No resolved cycle outcomes found in bot_events for the requested window.")

        cycles_total = len(cycles)
        cycles_with_expiry = int(cycles["expiry_ts"].notna().sum())
        cycles = cycles.dropna(subset=["expiry_ts"]).copy()
        if cycles.empty:
            raise ValueError("Resolved cycles were found, but none had an expiry timestamp.")

        offset = pd.to_timedelta(snapshot_offset_seconds, unit="s")
        cycles["target_ts"] = cycles["expiry_ts"] - offset

        start_ts = cycles["target_ts"].min() - timedelta(seconds=120)
        end_ts = cycles["target_ts"].max() + timedelta(seconds=5)
        market_ids = sorted(cycles["market_id"].dropna().unique().tolist())

        orderbook = _load_orderbook_window(connection, market_ids, start_ts=start_ts, end_ts=end_ts)
        if orderbook.empty:
            raise ValueError("No orderbook data found for resolved markets in the requested window.")

    orderbook_by_market = {
        market_id: frame.reset_index(drop=True)
        for market_id, frame in orderbook.groupby("market_id", sort=False)
    }

    rows: list[dict[str, object]] = []
    dropped_no_orderbook = 0

    for cycle in cycles.itertuples(index=False):
        market_frame = orderbook_by_market.get(cycle.market_id)
        if market_frame is None or market_frame.empty:
            dropped_no_orderbook += 1
            continue

        history = market_frame[market_frame["timestamp"] <= cycle.target_ts]
        if history.empty:
            dropped_no_orderbook += 1
            continue

        latest = history.iloc[-1]
        best_bid = float(latest["best_bid"])
        best_ask = float(latest["best_ask"])
        bid_size = float(latest["bid_size"])
        ask_size = float(latest["ask_size"])
        sample_ts = pd.Timestamp(latest["timestamp"]).tz_convert("UTC")

        yes_mid = (best_bid + best_ask) / 2.0
        yes_spread = best_ask - best_bid
        depth_total = bid_size + ask_size
        imbalance_top5 = (bid_size - ask_size) / depth_total if depth_total > 0 else 0.0

        target_30s = cycle.target_ts - timedelta(seconds=30)
        history_30s = history[history["timestamp"] <= target_30s]
        if history_30s.empty:
            momentum_30s = 0.0
        else:
            prev = history_30s.iloc[-1]
            prev_mid = (float(prev["best_bid"]) + float(prev["best_ask"])) / 2.0
            momentum_30s = yes_mid - prev_mid

        window_60s = history[history["timestamp"] >= (cycle.target_ts - timedelta(seconds=60))]
        mids_60s = ((window_60s["best_bid"].to_numpy(dtype=float) + window_60s["best_ask"].to_numpy(dtype=float)) / 2.0)
        rv_60s = _compute_rv_60(mids_60s)

        time_to_expiry = max(0.0, float((cycle.expiry_ts - sample_ts).total_seconds()))
        liq_raw = depth_total / liq_depth_target if liq_depth_target > 0 else 0.0
        liq_score = float(min(max(liq_raw, 0.0), 1.0))

        rows.append(
            {
                "timestamp": sample_ts.isoformat(),
                "market_id": cycle.market_id,
                "yes_mid": yes_mid,
                "yes_spread": yes_spread,
                "imbalance_top5": max(-1.0, min(1.0, imbalance_top5)),
                "momentum_30s": momentum_30s,
                "rv_60s": rv_60s,
                "time_to_expiry": time_to_expiry,
                "liq_score": liq_score,
                "outcome_up": 1 if cycle.outcome == "yes" else 0,
                "outcome": cycle.outcome,
                "slug": cycle.slug,
                "resolved_ts": cycle.resolved_ts.isoformat() if pd.notna(cycle.resolved_ts) else None,
                "traded": bool(cycle.traded),
            }
        )

    if not rows:
        raise ValueError("Unable to build any rows: orderbook snapshots were missing near target timestamps.")

    dataset = pd.DataFrame(rows)
    validated = validate_dataset(dataset)
    if len(validated) < min_rows:
        raise ValueError(
            f"Built dataset has {len(validated)} rows, below required minimum {min_rows}. "
            "Collect more cycles before retraining."
        )

    output_path.parent.mkdir(parents=True, exist_ok=True)
    dataset.to_csv(output_path, index=False)

    return BuildStats(
        cycles_total=cycles_total,
        cycles_with_expiry=cycles_with_expiry,
        cycles_with_orderbook=len(rows),
        rows_written=len(validated),
        dropped_no_expiry=cycles_total - cycles_with_expiry,
        dropped_no_orderbook=dropped_no_orderbook,
        output_path=str(output_path),
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Build real labeled training dataset from Postgres.")
    parser.add_argument(
        "--out",
        default="research/artifacts/training_data_live.csv",
        help="Output CSV path for training dataset",
    )
    parser.add_argument("--postgres-url", default=None, help="Postgres connection string")
    parser.add_argument(
        "--lookback-hours",
        type=int,
        default=168,
        help="Window of resolved cycles to include (0 means all history)",
    )
    parser.add_argument(
        "--snapshot-offset-seconds",
        type=int,
        default=60,
        help="Sample features this many seconds before expiry",
    )
    parser.add_argument(
        "--liq-depth-target",
        type=float,
        default=500.0,
        help="Depth target used for liq_score normalization",
    )
    parser.add_argument(
        "--traded-only",
        action="store_true",
        help="Use only resolved cycles where traded=true",
    )
    parser.add_argument(
        "--min-rows",
        type=int,
        default=100,
        help="Fail if fewer than this many valid rows are produced",
    )
    args = parser.parse_args()

    postgres_url = _resolve_postgres_url(args.postgres_url)
    stats = build_real_dataset(
        output_path=Path(args.out),
        postgres_url=postgres_url,
        lookback_hours=args.lookback_hours,
        snapshot_offset_seconds=args.snapshot_offset_seconds,
        liq_depth_target=args.liq_depth_target,
        traded_only=args.traded_only,
        min_rows=args.min_rows,
    )

    summary = {
        "output_path": stats.output_path,
        "feature_columns": FEATURE_COLUMNS,
        "target_column": TARGET_COLUMN,
        "cycles_total": stats.cycles_total,
        "cycles_with_expiry": stats.cycles_with_expiry,
        "cycles_with_orderbook": stats.cycles_with_orderbook,
        "rows_written": stats.rows_written,
        "dropped_no_expiry": stats.dropped_no_expiry,
        "dropped_no_orderbook": stats.dropped_no_orderbook,
    }
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
