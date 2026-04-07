from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np

from research.common.dataset import FEATURE_COLUMNS, TARGET_COLUMN, load_or_create_dataset


def _sigmoid(values: np.ndarray) -> np.ndarray:
    return 1.0 / (1.0 + np.exp(-values))


def _clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def _load_artifact(path: Path) -> dict:
    with path.open("r", encoding="utf-8") as handle:
        artifact = json.load(handle)

    missing_keys = [key for key in ["features", "coef", "intercept", "thresholds"] if key not in artifact]
    if missing_keys:
        raise ValueError(f"Artifact is missing required keys: {missing_keys}")

    return artifact


def _predict_probabilities(features: np.ndarray, coefficients: np.ndarray, intercept: float) -> np.ndarray:
    logits = features @ coefficients + intercept
    return _sigmoid(logits)


def run_backtest(
    *,
    artifact_path: Path,
    data_path: Path,
    seed: int,
    synthetic_rows: int,
    allow_synthetic_fallback: bool,
    fee_rate: float,
    slippage_bps: float,
    max_spread: float,
    trade_size: float,
    min_edge_override: float | None,
    min_liq_override: float | None,
) -> dict:
    artifact = _load_artifact(artifact_path)
    frame, info = load_or_create_dataset(
        data_path,
        seed=seed,
        synthetic_rows=synthetic_rows,
        allow_synthetic_fallback=allow_synthetic_fallback,
    )

    model_features = artifact["features"]
    if model_features != FEATURE_COLUMNS:
        raise ValueError(
            "Artifact feature order does not match expected baseline features. "
            f"artifact={model_features} expected={FEATURE_COLUMNS}"
        )

    x = frame[FEATURE_COLUMNS].to_numpy(dtype=float)
    y = frame[TARGET_COLUMN].to_numpy(dtype=int)

    coefficients = np.asarray(artifact["coef"], dtype=float)
    intercept = float(artifact["intercept"])

    probabilities = _predict_probabilities(x, coefficients, intercept)

    thresholds = artifact.get("thresholds", {})
    min_edge = float(thresholds.get("min_edge", 0.05) if min_edge_override is None else min_edge_override)
    min_liq_score = float(
        thresholds.get("min_liq_score", 0.7) if min_liq_override is None else min_liq_override
    )

    trades = 0
    long_trades = 0
    short_trades = 0
    wins = 0
    total_pnl = 0.0
    total_notional = 0.0
    edge_sum = 0.0

    skip_low_edge = 0
    skip_low_liq = 0
    skip_wide_spread = 0

    for idx, row in frame.iterrows():
        market_yes_mid = float(row["yes_mid"])
        spread = float(row["yes_spread"])
        liq_score = float(row["liq_score"])
        outcome_up = int(y[idx])
        p_up = float(probabilities[idx])
        edge = p_up - market_yes_mid

        if abs(edge) <= min_edge:
            skip_low_edge += 1
            continue

        if liq_score < min_liq_score:
            skip_low_liq += 1
            continue

        if spread > max_spread:
            skip_wide_spread += 1
            continue

        half_spread = spread / 2.0

        if edge > 0:
            long_trades += 1
            slippage = market_yes_mid * slippage_bps / 10_000.0
            entry = _clamp(market_yes_mid + half_spread + slippage, 0.0, 1.0)
            pnl_per_contract = float(outcome_up) - entry - (entry * fee_rate)
        else:
            short_trades += 1
            no_mid = 1.0 - market_yes_mid
            slippage = no_mid * slippage_bps / 10_000.0
            entry = _clamp(no_mid + half_spread + slippage, 0.0, 1.0)
            payout = 1.0 - float(outcome_up)
            pnl_per_contract = payout - entry - (entry * fee_rate)

        pnl = trade_size * pnl_per_contract
        if pnl > 0:
            wins += 1

        trades += 1
        total_pnl += pnl
        total_notional += trade_size * entry
        edge_sum += abs(edge)

    win_rate = (wins / trades) if trades > 0 else 0.0
    avg_pnl = (total_pnl / trades) if trades > 0 else 0.0
    avg_edge = (edge_sum / trades) if trades > 0 else 0.0

    return {
        "artifact_version": artifact.get("version", "unknown"),
        "dataset": {
            "source": info.source,
            "path": info.path,
            "rows": info.row_count,
        },
        "assumptions": {
            "fee_rate": fee_rate,
            "slippage_bps": slippage_bps,
            "max_spread": max_spread,
            "trade_size": trade_size,
            "min_edge": min_edge,
            "min_liq_score": min_liq_score,
        },
        "results": {
            "trades": trades,
            "long_trades": long_trades,
            "short_trades": short_trades,
            "win_rate": win_rate,
            "total_pnl": total_pnl,
            "avg_pnl_per_trade": avg_pnl,
            "avg_abs_edge": avg_edge,
            "notional_traded": total_notional,
            "skipped": {
                "low_edge": skip_low_edge,
                "low_liquidity": skip_low_liq,
                "wide_spread": skip_wide_spread,
            },
        },
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Run baseline backtest against feature/outcome dataset.")
    parser.add_argument("--artifact", required=True, help="Path to model artifact JSON")
    parser.add_argument(
        "--data",
        default="research/artifacts/training_data.csv",
        help="Input CSV with features + outcome_up",
    )
    parser.add_argument("--seed", type=int, default=42, help="Random seed for synthetic fallback")
    parser.add_argument("--synthetic-rows", type=int, default=5000, help="Rows for synthetic fallback")
    parser.add_argument(
        "--allow-synthetic-fallback",
        action="store_true",
        help="Allow synthetic dataset generation when --data is missing",
    )
    parser.add_argument("--fee-rate", type=float, default=0.002, help="Fee rate applied on entry notional")
    parser.add_argument("--slippage-bps", type=float, default=5.0, help="Taker slippage in basis points")
    parser.add_argument("--max-spread", type=float, default=0.06, help="Maximum spread to allow trading")
    parser.add_argument("--trade-size", type=float, default=10.0, help="Contracts per simulated trade")
    parser.add_argument("--min-edge", type=float, default=None, help="Override artifact min edge")
    parser.add_argument("--min-liq-score", type=float, default=None, help="Override artifact min liq score")
    parser.add_argument(
        "--out",
        default="research/artifacts/backtest_results.json",
        help="Path to write JSON backtest results for dashboards",
    )
    args = parser.parse_args()

    results = run_backtest(
        artifact_path=Path(args.artifact),
        data_path=Path(args.data),
        seed=args.seed,
        synthetic_rows=args.synthetic_rows,
        allow_synthetic_fallback=args.allow_synthetic_fallback,
        fee_rate=args.fee_rate,
        slippage_bps=args.slippage_bps,
        max_spread=args.max_spread,
        trade_size=args.trade_size,
        min_edge_override=args.min_edge,
        min_liq_override=args.min_liq_score,
    )

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(results, indent=2), encoding="utf-8")

    print(json.dumps(results, indent=2))


if __name__ == "__main__":
    main()

