from __future__ import annotations

import argparse
import json
import math
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.linear_model import LogisticRegression

from research.common.dataset import FEATURE_COLUMNS, TARGET_COLUMN, validate_dataset


def _safe_logit(probability: float) -> float:
    bounded = min(max(probability, 1e-6), 1 - 1e-6)
    return math.log(bounded / (1.0 - bounded))


def _train_logistic_regression(
    x_train: np.ndarray,
    y_train: np.ndarray,
    seed: int,
) -> tuple[np.ndarray, float]:
    classes = np.unique(y_train)
    if len(classes) < 2:
        base_rate = float(np.mean(y_train))
        return np.zeros(x_train.shape[1], dtype=float), _safe_logit(base_rate)

    model = LogisticRegression(
        max_iter=2000,
        random_state=seed,
        solver="lbfgs",
    )
    model.fit(x_train, y_train)

    return model.coef_[0].astype(float), float(model.intercept_[0])


def _predict_probabilities(features: np.ndarray, coefficients: np.ndarray, intercept: float) -> np.ndarray:
    logits = features @ coefficients + intercept
    return 1.0 / (1.0 + np.exp(-logits))


def _clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


@dataclass
class EvalMetrics:
    trades: int = 0
    long_trades: int = 0
    short_trades: int = 0
    wins: int = 0
    total_pnl: float = 0.0
    avg_pnl_per_trade: float = 0.0
    win_rate: float = 0.0
    avg_abs_edge: float = 0.0
    abs_edge_sum: float = 0.0
    notional_traded: float = 0.0
    skip_low_edge: int = 0
    skip_low_liq: int = 0
    skip_wide_spread: int = 0

    def to_dict(self) -> dict[str, float | int]:
        return {
            "trades": self.trades,
            "long_trades": self.long_trades,
            "short_trades": self.short_trades,
            "wins": self.wins,
            "win_rate": self.win_rate,
            "total_pnl": self.total_pnl,
            "avg_pnl_per_trade": self.avg_pnl_per_trade,
            "avg_abs_edge": self.avg_abs_edge,
            "notional_traded": self.notional_traded,
            "skipped": {
                "low_edge": self.skip_low_edge,
                "low_liquidity": self.skip_low_liq,
                "wide_spread": self.skip_wide_spread,
            },
        }


def _evaluate_thresholds(
    frame: pd.DataFrame,
    probabilities: np.ndarray,
    *,
    min_edge: float,
    min_liq_score: float,
    max_spread: float,
    fee_rate: float,
    slippage_bps: float,
    trade_size: float,
) -> EvalMetrics:
    metrics = EvalMetrics()
    edge_sum = 0.0

    for idx, row in frame.iterrows():
        yes_mid = float(row["yes_mid"])
        spread = float(row["yes_spread"])
        liq_score = float(row["liq_score"])
        outcome_up = int(row[TARGET_COLUMN])
        p_up = float(probabilities[idx])
        edge = p_up - yes_mid

        if abs(edge) <= min_edge:
            metrics.skip_low_edge += 1
            continue

        if liq_score < min_liq_score:
            metrics.skip_low_liq += 1
            continue

        if spread > max_spread:
            metrics.skip_wide_spread += 1
            continue

        slippage = yes_mid * slippage_bps / 10_000.0
        half_spread = spread / 2.0

        if edge > 0:
            metrics.long_trades += 1
            entry = _clamp(yes_mid + half_spread + slippage, 0.0, 1.0)
            pnl_per_contract = float(outcome_up) - entry - (entry * fee_rate)
        else:
            metrics.short_trades += 1
            entry = _clamp(yes_mid - half_spread - slippage, 0.0, 1.0)
            pnl_per_contract = entry - float(outcome_up) - (entry * fee_rate)

        pnl = trade_size * pnl_per_contract
        if pnl > 0:
            metrics.wins += 1

        metrics.trades += 1
        metrics.total_pnl += pnl
        metrics.notional_traded += trade_size * entry
        edge_sum += abs(edge)

    if metrics.trades > 0:
        metrics.win_rate = metrics.wins / metrics.trades
        metrics.avg_pnl_per_trade = metrics.total_pnl / metrics.trades
        metrics.abs_edge_sum = edge_sum
        metrics.avg_abs_edge = edge_sum / metrics.trades

    return metrics


def _parse_grid(value: str) -> list[float]:
    parsed = []
    for token in value.split(","):
        token = token.strip()
        if not token:
            continue
        parsed.append(float(token))
    if not parsed:
        raise ValueError("Grid must contain at least one numeric value.")
    return parsed


def _time_bounds(frame: pd.DataFrame) -> tuple[str | None, str | None]:
    for candidate in ["resolved_ts", "timestamp"]:
        if candidate in frame.columns and len(frame) > 0:
            start = frame.iloc[0][candidate]
            end = frame.iloc[-1][candidate]
            start_ts = str(start) if pd.notna(start) else None
            end_ts = str(end) if pd.notna(end) else None
            return start_ts, end_ts

    return None, None


def _normalize_dataset(frame: pd.DataFrame) -> pd.DataFrame:
    normalized = validate_dataset(frame)
    if "resolved_ts" in normalized.columns:
        normalized["resolved_ts"] = pd.to_datetime(normalized["resolved_ts"], utc=True, errors="coerce")
    if "timestamp" in normalized.columns:
        normalized["timestamp"] = pd.to_datetime(normalized["timestamp"], utc=True, errors="coerce")

    if "resolved_ts" in normalized.columns and normalized["resolved_ts"].notna().any():
        normalized = normalized.sort_values("resolved_ts", kind="stable")
    elif "timestamp" in normalized.columns and normalized["timestamp"].notna().any():
        normalized = normalized.sort_values("timestamp", kind="stable")

    return normalized.reset_index(drop=True)


def run_walk_forward(
    *,
    data_path: Path,
    output_path: Path,
    seed: int,
    train_size: int,
    test_size: int,
    step_size: int,
    validation_ratio: float,
    min_edge_grid: list[float],
    min_liq_grid: list[float],
    max_spread_grid: list[float],
    min_trades_per_fold: int,
    fee_rate: float,
    slippage_bps: float,
    trade_size: float,
    objective: str,
) -> dict:
    frame = pd.read_csv(data_path)
    dataset = _normalize_dataset(frame)
    row_count = len(dataset)

    if row_count < train_size + test_size:
        raise ValueError(
            f"Dataset has {row_count} rows, but walk-forward requires at least "
            f"{train_size + test_size} rows (train_size + test_size)."
        )

    combinations: list[tuple[float, float, float]] = []
    for min_edge in min_edge_grid:
        for min_liq in min_liq_grid:
            for max_spread in max_spread_grid:
                combinations.append((min_edge, min_liq, max_spread))

    folds: list[dict[str, object]] = []
    selected_aggregate = EvalMetrics()
    combo_aggregate: dict[str, EvalMetrics] = {}

    fold_index = 0
    max_start = row_count - train_size - test_size
    for start in range(0, max_start + 1, step_size):
        train_frame = dataset.iloc[start : start + train_size].copy().reset_index(drop=True)
        test_frame = dataset.iloc[start + train_size : start + train_size + test_size].copy().reset_index(drop=True)

        split_idx = max(1, int(len(train_frame) * (1.0 - validation_ratio)))
        split_idx = min(split_idx, len(train_frame) - 1)

        fit_frame = train_frame.iloc[:split_idx].copy().reset_index(drop=True)
        valid_frame = train_frame.iloc[split_idx:].copy().reset_index(drop=True)

        x_fit = fit_frame[FEATURE_COLUMNS].to_numpy(dtype=float)
        y_fit = fit_frame[TARGET_COLUMN].to_numpy(dtype=int)
        x_valid = valid_frame[FEATURE_COLUMNS].to_numpy(dtype=float)
        x_test = test_frame[FEATURE_COLUMNS].to_numpy(dtype=float)

        coefficients, intercept = _train_logistic_regression(x_fit, y_fit, seed + fold_index)
        valid_probs = _predict_probabilities(x_valid, coefficients, intercept)
        test_probs = _predict_probabilities(x_test, coefficients, intercept)

        best_combo: tuple[float, float, float] | None = None
        best_valid_metrics: EvalMetrics | None = None
        best_test_metrics: EvalMetrics | None = None

        for min_edge, min_liq, max_spread in combinations:
            valid_metrics = _evaluate_thresholds(
                valid_frame,
                valid_probs,
                min_edge=min_edge,
                min_liq_score=min_liq,
                max_spread=max_spread,
                fee_rate=fee_rate,
                slippage_bps=slippage_bps,
                trade_size=trade_size,
            )
            test_metrics = _evaluate_thresholds(
                test_frame,
                test_probs,
                min_edge=min_edge,
                min_liq_score=min_liq,
                max_spread=max_spread,
                fee_rate=fee_rate,
                slippage_bps=slippage_bps,
                trade_size=trade_size,
            )

            combo_key = f"min_edge={min_edge:.4f}|min_liq={min_liq:.4f}|max_spread={max_spread:.4f}"
            aggregate = combo_aggregate.get(combo_key)
            if not aggregate:
                aggregate = EvalMetrics()
                combo_aggregate[combo_key] = aggregate

            aggregate.trades += test_metrics.trades
            aggregate.long_trades += test_metrics.long_trades
            aggregate.short_trades += test_metrics.short_trades
            aggregate.wins += test_metrics.wins
            aggregate.total_pnl += test_metrics.total_pnl
            aggregate.notional_traded += test_metrics.notional_traded
            aggregate.abs_edge_sum += test_metrics.abs_edge_sum
            aggregate.skip_low_edge += test_metrics.skip_low_edge
            aggregate.skip_low_liq += test_metrics.skip_low_liq
            aggregate.skip_wide_spread += test_metrics.skip_wide_spread

            if objective == "win_rate":
                candidate_rank = (
                    valid_metrics.trades >= min_trades_per_fold,
                    valid_metrics.win_rate,
                    valid_metrics.total_pnl,
                    valid_metrics.avg_pnl_per_trade,
                    valid_metrics.trades,
                )
            else:
                candidate_rank = (
                    valid_metrics.trades >= min_trades_per_fold,
                    valid_metrics.total_pnl,
                    valid_metrics.avg_pnl_per_trade,
                    valid_metrics.win_rate,
                    valid_metrics.trades,
                )

            if best_combo is None:
                best_combo = (min_edge, min_liq, max_spread)
                best_valid_metrics = valid_metrics
                best_test_metrics = test_metrics
                best_rank = candidate_rank
                continue

            if candidate_rank > best_rank:
                best_combo = (min_edge, min_liq, max_spread)
                best_valid_metrics = valid_metrics
                best_test_metrics = test_metrics
                best_rank = candidate_rank

        if not best_combo or not best_valid_metrics or not best_test_metrics:
            continue

        selected_aggregate.trades += best_test_metrics.trades
        selected_aggregate.long_trades += best_test_metrics.long_trades
        selected_aggregate.short_trades += best_test_metrics.short_trades
        selected_aggregate.wins += best_test_metrics.wins
        selected_aggregate.total_pnl += best_test_metrics.total_pnl
        selected_aggregate.notional_traded += best_test_metrics.notional_traded
        selected_aggregate.abs_edge_sum += best_test_metrics.abs_edge_sum
        selected_aggregate.skip_low_edge += best_test_metrics.skip_low_edge
        selected_aggregate.skip_low_liq += best_test_metrics.skip_low_liq
        selected_aggregate.skip_wide_spread += best_test_metrics.skip_wide_spread

        train_start, train_end = _time_bounds(train_frame)
        test_start, test_end = _time_bounds(test_frame)

        folds.append(
            {
                "fold": fold_index,
                "start_index": start,
                "train_rows": len(train_frame),
                "test_rows": len(test_frame),
                "train_window": {
                    "start": train_start,
                    "end": train_end,
                },
                "test_window": {
                    "start": test_start,
                    "end": test_end,
                },
                "selected_thresholds": {
                    "min_edge": best_combo[0],
                    "min_liq_score": best_combo[1],
                    "max_spread": best_combo[2],
                },
                "validation_metrics": best_valid_metrics.to_dict(),
                "test_metrics": best_test_metrics.to_dict(),
            }
        )
        fold_index += 1

    for metrics in combo_aggregate.values():
        if metrics.trades > 0:
            metrics.win_rate = metrics.wins / metrics.trades
            metrics.avg_pnl_per_trade = metrics.total_pnl / metrics.trades
            metrics.avg_abs_edge = metrics.abs_edge_sum / metrics.trades

    if selected_aggregate.trades > 0:
        selected_aggregate.win_rate = selected_aggregate.wins / selected_aggregate.trades
        selected_aggregate.avg_pnl_per_trade = selected_aggregate.total_pnl / selected_aggregate.trades
        selected_aggregate.avg_abs_edge = selected_aggregate.abs_edge_sum / selected_aggregate.trades

    leaderboard = sorted(
        [
            (
                key,
                value,
            )
            for key, value in combo_aggregate.items()
        ],
        key=lambda item: (
            item[1].total_pnl,
            item[1].avg_pnl_per_trade,
            item[1].win_rate,
            item[1].trades,
        ),
        reverse=True,
    )

    combo_results = []
    for combo_key, combo_metrics in leaderboard:
        combo_parts = dict(part.split("=") for part in combo_key.split("|"))
        combo_results.append(
            {
                "thresholds": {
                    "min_edge": float(combo_parts["min_edge"]),
                    "min_liq_score": float(combo_parts["min_liq"]),
                    "max_spread": float(combo_parts["max_spread"]),
                },
                "metrics": combo_metrics.to_dict(),
            }
        )

    recommended = combo_results[0]["thresholds"] if combo_results else None

    output = {
        "dataset": {
            "path": str(data_path),
            "rows": row_count,
        },
        "config": {
            "seed": seed,
            "train_size": train_size,
            "test_size": test_size,
            "step_size": step_size,
            "validation_ratio": validation_ratio,
            "min_trades_per_fold": min_trades_per_fold,
            "fee_rate": fee_rate,
            "slippage_bps": slippage_bps,
            "trade_size": trade_size,
            "grid": {
                "min_edge": min_edge_grid,
                "min_liq_score": min_liq_grid,
                "max_spread": max_spread_grid,
            },
            "objective": objective,
        },
        "fold_count": len(folds),
        "folds": folds,
        "aggregate_selected": selected_aggregate.to_dict(),
        "combo_leaderboard": combo_results[:10],
        "recommended_thresholds": recommended,
    }

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(output, indent=2), encoding="utf-8")

    return output


def main() -> None:
    parser = argparse.ArgumentParser(description="Run rolling walk-forward model/threshold comparison.")
    parser.add_argument(
        "--data",
        default="research/artifacts/training_data_live.csv",
        help="Input CSV with real feature rows and outcome_up labels",
    )
    parser.add_argument(
        "--out",
        default="research/artifacts/walk_forward_results.json",
        help="Output JSON path",
    )
    parser.add_argument("--seed", type=int, default=42, help="Random seed")
    parser.add_argument("--train-size", type=int, default=300, help="Rows per training window")
    parser.add_argument("--test-size", type=int, default=100, help="Rows per test window")
    parser.add_argument("--step-size", type=int, default=50, help="Step between walk-forward folds")
    parser.add_argument(
        "--validation-ratio",
        type=float,
        default=0.2,
        help="Fraction of each training window reserved for threshold selection",
    )
    parser.add_argument(
        "--min-edge-grid",
        default="0.04,0.05,0.06,0.07",
        help="Comma-separated min_edge grid values",
    )
    parser.add_argument(
        "--min-liq-grid",
        default="0.7,0.8",
        help="Comma-separated min_liq_score grid values",
    )
    parser.add_argument(
        "--max-spread-grid",
        default="0.02,0.03,0.06",
        help="Comma-separated max_spread grid values",
    )
    parser.add_argument(
        "--min-trades-per-fold",
        type=int,
        default=8,
        help="Require at least this many validation trades when selecting fold thresholds",
    )
    parser.add_argument("--fee-rate", type=float, default=0.002, help="Entry fee rate")
    parser.add_argument("--slippage-bps", type=float, default=5.0, help="Slippage in basis points")
    parser.add_argument("--trade-size", type=float, default=10.0, help="Contracts per trade")
    parser.add_argument(
        "--objective",
        choices=["pnl", "win_rate"],
        default="pnl",
        help="Fold threshold selection objective",
    )

    args = parser.parse_args()

    results = run_walk_forward(
        data_path=Path(args.data),
        output_path=Path(args.out),
        seed=args.seed,
        train_size=args.train_size,
        test_size=args.test_size,
        step_size=args.step_size,
        validation_ratio=args.validation_ratio,
        min_edge_grid=_parse_grid(args.min_edge_grid),
        min_liq_grid=_parse_grid(args.min_liq_grid),
        max_spread_grid=_parse_grid(args.max_spread_grid),
        min_trades_per_fold=args.min_trades_per_fold,
        fee_rate=args.fee_rate,
        slippage_bps=args.slippage_bps,
        trade_size=args.trade_size,
        objective=args.objective,
    )

    print(json.dumps(results, indent=2))


if __name__ == "__main__":
    main()
