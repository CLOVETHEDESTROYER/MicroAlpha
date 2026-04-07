from __future__ import annotations

import argparse
import json
from pathlib import Path

from research.backtester.run import run_backtest
from research.backtester.walk_forward import run_walk_forward
from research.training.train import train_artifact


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


def _results_snapshot(backtest: dict) -> dict:
    results = backtest.get("results", {})
    return {
        "trades": int(results.get("trades", 0)),
        "win_rate": float(results.get("win_rate", 0.0)),
        "total_pnl": float(results.get("total_pnl", 0.0)),
        "avg_pnl_per_trade": float(results.get("avg_pnl_per_trade", 0.0)),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Run walk-forward threshold tuning + train + backtest pipeline.")
    parser.add_argument(
        "--data",
        default="research/artifacts/training_data_live.csv",
        help="Input dataset with features + outcome_up",
    )
    parser.add_argument(
        "--artifact-out",
        default="research/artifacts/model.json",
        help="Output model artifact path",
    )
    parser.add_argument(
        "--walk-forward-out",
        default="research/artifacts/walk_forward_results.json",
        help="Output walk-forward JSON path",
    )
    parser.add_argument(
        "--backtest-out",
        default="research/artifacts/backtest_results.json",
        help="Output tuned backtest JSON path",
    )
    parser.add_argument(
        "--summary-out",
        default="research/artifacts/tuning_summary.json",
        help="Output summary JSON path",
    )
    parser.add_argument(
        "--baseline-artifact",
        default=None,
        help="Optional baseline artifact for side-by-side comparison",
    )
    parser.add_argument("--seed", type=int, default=42, help="Random seed")
    parser.add_argument("--synthetic-rows", type=int, default=5000, help="Rows for synthetic fallback")
    parser.add_argument(
        "--allow-synthetic-fallback",
        action="store_true",
        help="Allow synthetic generation if --data is missing",
    )
    parser.add_argument("--train-ratio", type=float, default=0.8, help="Train split ratio for final artifact")
    parser.add_argument("--train-size", type=int, default=300, help="Rows per walk-forward train window")
    parser.add_argument("--test-size", type=int, default=100, help="Rows per walk-forward test window")
    parser.add_argument("--step-size", type=int, default=50, help="Rows to advance each fold")
    parser.add_argument("--validation-ratio", type=float, default=0.2, help="Fold validation split ratio")
    parser.add_argument("--min-trades-per-fold", type=int, default=8, help="Validation trade floor per fold")
    parser.add_argument("--min-edge-grid", default="0.04,0.05,0.06,0.07", help="Comma-separated min_edge values")
    parser.add_argument("--min-liq-grid", default="0.7,0.8", help="Comma-separated min_liq_score values")
    parser.add_argument("--max-spread-grid", default="0.02,0.03,0.06", help="Comma-separated max_spread values")
    parser.add_argument(
        "--objective",
        choices=["pnl", "win_rate"],
        default="pnl",
        help="Walk-forward fold threshold selection objective",
    )
    parser.add_argument("--fee-rate", type=float, default=0.002, help="Entry fee rate")
    parser.add_argument("--slippage-bps", type=float, default=5.0, help="Entry slippage (bps)")
    parser.add_argument("--trade-size", type=float, default=10.0, help="Contracts per simulated trade")
    parser.add_argument("--default-min-edge", type=float, default=0.05, help="Fallback min_edge")
    parser.add_argument("--default-min-liq", type=float, default=0.7, help="Fallback min_liq_score")
    parser.add_argument("--default-max-spread", type=float, default=0.06, help="Fallback max_spread")
    args = parser.parse_args()

    data_path = Path(args.data)
    walk_forward_out = Path(args.walk_forward_out)
    artifact_out = Path(args.artifact_out)
    backtest_out = Path(args.backtest_out)
    summary_out = Path(args.summary_out)

    walk_forward = run_walk_forward(
        data_path=data_path,
        output_path=walk_forward_out,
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

    recommended = walk_forward.get("recommended_thresholds") or {}
    min_edge = float(recommended.get("min_edge", args.default_min_edge))
    min_liq = float(recommended.get("min_liq_score", args.default_min_liq))
    max_spread = float(recommended.get("max_spread", args.default_max_spread))

    artifact = train_artifact(
        data_path=data_path,
        output_path=artifact_out,
        seed=args.seed,
        synthetic_rows=args.synthetic_rows,
        allow_synthetic_fallback=args.allow_synthetic_fallback,
        train_ratio=args.train_ratio,
        min_edge=min_edge,
        min_liq_score=min_liq,
    )

    tuned_backtest = run_backtest(
        artifact_path=artifact_out,
        data_path=data_path,
        seed=args.seed,
        synthetic_rows=args.synthetic_rows,
        allow_synthetic_fallback=args.allow_synthetic_fallback,
        fee_rate=args.fee_rate,
        slippage_bps=args.slippage_bps,
        max_spread=max_spread,
        trade_size=args.trade_size,
        min_edge_override=min_edge,
        min_liq_override=min_liq,
    )
    backtest_out.parent.mkdir(parents=True, exist_ok=True)
    backtest_out.write_text(json.dumps(tuned_backtest, indent=2), encoding="utf-8")

    baseline_native = None
    baseline_tuned_thresholds = None
    if args.baseline_artifact:
        baseline_path = Path(args.baseline_artifact)
        if baseline_path.exists():
            baseline_native = run_backtest(
                artifact_path=baseline_path,
                data_path=data_path,
                seed=args.seed,
                synthetic_rows=args.synthetic_rows,
                allow_synthetic_fallback=args.allow_synthetic_fallback,
                fee_rate=args.fee_rate,
                slippage_bps=args.slippage_bps,
                max_spread=args.default_max_spread,
                trade_size=args.trade_size,
                min_edge_override=None,
                min_liq_override=None,
            )
            baseline_tuned_thresholds = run_backtest(
                artifact_path=baseline_path,
                data_path=data_path,
                seed=args.seed,
                synthetic_rows=args.synthetic_rows,
                allow_synthetic_fallback=args.allow_synthetic_fallback,
                fee_rate=args.fee_rate,
                slippage_bps=args.slippage_bps,
                max_spread=max_spread,
                trade_size=args.trade_size,
                min_edge_override=min_edge,
                min_liq_override=min_liq,
            )

    summary = {
        "data_path": str(data_path),
        "walk_forward_path": str(walk_forward_out),
        "artifact_path": str(artifact_out),
        "backtest_path": str(backtest_out),
        "model_version": artifact.get("version"),
        "walk_forward_recommended_thresholds": {
            "min_edge": min_edge,
            "min_liq_score": min_liq,
            "max_spread": max_spread,
        },
        "recommended_env": {
            "SIGNAL_MIN_EDGE": min_edge,
            "SIGNAL_MIN_LIQ_SCORE": min_liq,
            "SIGNAL_MAX_SPREAD": max_spread,
            "SIGNAL_FEE_RATE": args.fee_rate,
            "SIGNAL_SLIPPAGE_BPS": args.slippage_bps,
            "SIGNAL_USE_COST_FLOOR": True,
        },
        "results": {
            "tuned_model": _results_snapshot(tuned_backtest),
            "baseline_native": _results_snapshot(baseline_native) if baseline_native else None,
            "baseline_tuned_thresholds": _results_snapshot(baseline_tuned_thresholds)
            if baseline_tuned_thresholds
            else None,
        },
    }

    if baseline_native and baseline_tuned_thresholds:
        tuned = summary["results"]["tuned_model"]
        native = summary["results"]["baseline_native"]
        summary["comparison"] = {
            "tuned_vs_baseline_native": {
                "trade_delta": tuned["trades"] - native["trades"],
                "win_rate_delta": tuned["win_rate"] - native["win_rate"],
                "pnl_delta": tuned["total_pnl"] - native["total_pnl"],
            }
        }

    summary_out.parent.mkdir(parents=True, exist_ok=True)
    summary_out.write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
