from __future__ import annotations

import argparse
import json
import math
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import brier_score_loss, log_loss, roc_auc_score

from research.common.dataset import FEATURE_COLUMNS, TARGET_COLUMN, load_or_create_dataset


def _safe_logit(probability: float) -> float:
    bounded = min(max(probability, 1e-6), 1 - 1e-6)
    return math.log(bounded / (1.0 - bounded))


def _split_train_validation(
    features: np.ndarray,
    targets: np.ndarray,
    ratio: float,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    split_idx = max(1, int(len(features) * ratio))
    split_idx = min(split_idx, len(features) - 1)

    return (
        features[:split_idx],
        targets[:split_idx],
        features[split_idx:],
        targets[split_idx:],
    )


def _train_logistic_regression(
    x_train: np.ndarray,
    y_train: np.ndarray,
    seed: int,
) -> tuple[np.ndarray, float, str]:
    classes = np.unique(y_train)
    if len(classes) < 2:
        base_rate = float(np.mean(y_train))
        intercept = _safe_logit(base_rate)
        coefficients = np.zeros(x_train.shape[1], dtype=float)
        return coefficients, intercept, "fallback_single_class"

    model = LogisticRegression(
        max_iter=2000,
        random_state=seed,
        solver="lbfgs",
    )
    model.fit(x_train, y_train)

    coefficients = model.coef_[0].astype(float)
    intercept = float(model.intercept_[0])
    return coefficients, intercept, "sklearn_logreg"


def _predict_probabilities(features: np.ndarray, coefficients: np.ndarray, intercept: float) -> np.ndarray:
    logits = features @ coefficients + intercept
    return 1.0 / (1.0 + np.exp(-logits))


def train_artifact(
    *,
    data_path: Path,
    output_path: Path,
    seed: int,
    synthetic_rows: int,
    allow_synthetic_fallback: bool,
    train_ratio: float,
    min_edge: float,
    min_liq_score: float,
) -> dict:
    frame, info = load_or_create_dataset(
        data_path,
        seed=seed,
        synthetic_rows=synthetic_rows,
        allow_synthetic_fallback=allow_synthetic_fallback,
    )

    matrix = frame[FEATURE_COLUMNS].to_numpy(dtype=float)
    targets = frame[TARGET_COLUMN].to_numpy(dtype=int)

    x_train, y_train, x_valid, y_valid = _split_train_validation(matrix, targets, train_ratio)

    coefficients, intercept, fit_mode = _train_logistic_regression(x_train, y_train, seed)

    train_probs = _predict_probabilities(x_train, coefficients, intercept)
    valid_probs = _predict_probabilities(x_valid, coefficients, intercept)

    metrics: dict[str, float | None] = {
        "train_logloss": float(log_loss(y_train, train_probs, labels=[0, 1])),
        "valid_logloss": float(log_loss(y_valid, valid_probs, labels=[0, 1])),
        "train_brier": float(brier_score_loss(y_train, train_probs)),
        "valid_brier": float(brier_score_loss(y_valid, valid_probs)),
    }

    if len(np.unique(y_valid)) > 1:
        metrics["valid_auc"] = float(roc_auc_score(y_valid, valid_probs))
    else:
        metrics["valid_auc"] = None

    version = datetime.now(timezone.utc).strftime("%Y-%m-%d_%H%M")
    artifact = {
        "model_type": "logreg",
        "features": FEATURE_COLUMNS,
        "coef": [float(value) for value in coefficients],
        "intercept": float(intercept),
        "thresholds": {
            "min_edge": float(min_edge),
            "min_liq_score": float(min_liq_score),
        },
        "version": version,
        "fit_mode": fit_mode,
        "training": {
            "dataset": {
                "source": info.source,
                "path": info.path,
                "rows": info.row_count,
            },
            "seed": seed,
            "train_ratio": train_ratio,
            "metrics": metrics,
        },
    }

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(artifact, indent=2), encoding="utf-8")

    return artifact


def main() -> None:
    parser = argparse.ArgumentParser(description="Train baseline logistic regression model artifact.")
    parser.add_argument("--out", required=True, help="Output artifact JSON path")
    parser.add_argument(
        "--data",
        default="research/artifacts/training_data.csv",
        help="Input CSV with features + outcome_up",
    )
    parser.add_argument("--seed", type=int, default=42, help="Random seed")
    parser.add_argument("--synthetic-rows", type=int, default=5000, help="Rows for synthetic fallback")
    parser.add_argument(
        "--allow-synthetic-fallback",
        action="store_true",
        help="Allow synthetic dataset generation when --data is missing",
    )
    parser.add_argument("--train-ratio", type=float, default=0.8, help="Train split ratio")
    parser.add_argument("--min-edge", type=float, default=0.05, help="Default min edge threshold")
    parser.add_argument("--min-liq-score", type=float, default=0.7, help="Default min liquidity threshold")
    args = parser.parse_args()

    artifact = train_artifact(
        data_path=Path(args.data),
        output_path=Path(args.out),
        seed=args.seed,
        synthetic_rows=args.synthetic_rows,
        allow_synthetic_fallback=args.allow_synthetic_fallback,
        train_ratio=args.train_ratio,
        min_edge=args.min_edge,
        min_liq_score=args.min_liq_score,
    )

    print(json.dumps({"artifact": args.out, "version": artifact["version"]}, indent=2))


if __name__ == "__main__":
    main()
