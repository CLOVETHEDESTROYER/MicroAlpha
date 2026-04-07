from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np
import pandas as pd

FEATURE_COLUMNS = [
    "yes_mid",
    "yes_spread",
    "imbalance_top5",
    "momentum_30s",
    "rv_60s",
    "time_to_expiry",
    "liq_score",
]
TARGET_COLUMN = "outcome_up"


@dataclass(frozen=True)
class DatasetInfo:
    source: str
    row_count: int
    path: str


def _sigmoid(values: np.ndarray) -> np.ndarray:
    return 1.0 / (1.0 + np.exp(-values))


def generate_synthetic_dataset(row_count: int, seed: int) -> pd.DataFrame:
    rng = np.random.default_rng(seed)

    timestamps = pd.date_range("2026-01-01T00:00:00Z", periods=row_count, freq="s")
    market_ids = [f"mkt-{idx % 40:03d}" for idx in range(row_count)]

    imbalance_top5 = rng.uniform(-1.0, 1.0, size=row_count)
    momentum_30s = rng.normal(loc=0.0, scale=0.015, size=row_count)
    rv_60s = np.clip(rng.lognormal(mean=-4.3, sigma=0.45, size=row_count), 0.0001, 0.25)
    time_to_expiry = rng.uniform(20.0, 300.0, size=row_count)
    liq_score = np.clip(rng.beta(a=4.0, b=2.0, size=row_count), 0.0, 1.0)

    latent_signal = (
        0.9 * imbalance_top5
        + 1.3 * momentum_30s
        - 1.7 * rv_60s
        - 0.0018 * time_to_expiry
        + 0.85 * liq_score
        + rng.normal(0.0, 0.35, size=row_count)
    )

    true_p_up = _sigmoid(latent_signal)
    market_noise = rng.normal(0.0, 0.06, size=row_count)
    yes_mid = np.clip(true_p_up + market_noise, 0.02, 0.98)
    yes_spread = np.clip(0.003 + (1.0 - liq_score) * 0.03 + rng.normal(0.0, 0.002, size=row_count), 0.001, 0.08)

    outcome_up = rng.binomial(n=1, p=true_p_up, size=row_count)

    return pd.DataFrame(
        {
            "timestamp": timestamps,
            "market_id": market_ids,
            "yes_mid": yes_mid,
            "yes_spread": yes_spread,
            "imbalance_top5": imbalance_top5,
            "momentum_30s": momentum_30s,
            "rv_60s": rv_60s,
            "time_to_expiry": time_to_expiry,
            "liq_score": liq_score,
            "outcome_up": outcome_up,
        }
    )


def validate_dataset(frame: pd.DataFrame) -> pd.DataFrame:
    missing = [column for column in [*FEATURE_COLUMNS, TARGET_COLUMN] if column not in frame.columns]
    if missing:
        raise ValueError(f"Dataset is missing required columns: {missing}")

    normalized = frame.copy()
    for column in FEATURE_COLUMNS:
        normalized[column] = pd.to_numeric(normalized[column], errors="coerce")

    normalized[TARGET_COLUMN] = pd.to_numeric(normalized[TARGET_COLUMN], errors="coerce").fillna(0).astype(int)
    normalized = normalized.dropna(subset=FEATURE_COLUMNS)

    normalized[TARGET_COLUMN] = (normalized[TARGET_COLUMN] > 0).astype(int)
    return normalized.reset_index(drop=True)


def load_or_create_dataset(
    data_path: Path,
    *,
    seed: int,
    synthetic_rows: int,
    allow_synthetic_fallback: bool,
) -> tuple[pd.DataFrame, DatasetInfo]:
    if data_path.exists():
        loaded = pd.read_csv(data_path)
        validated = validate_dataset(loaded)
        return validated, DatasetInfo(source="file", row_count=len(validated), path=str(data_path))

    if not allow_synthetic_fallback:
        raise FileNotFoundError(
            "Dataset file was not found and synthetic fallback is disabled. "
            "Generate a real dataset first (for example: `python -m research.training.build_dataset ...`) "
            "or re-run with synthetic fallback enabled."
        )

    generated = generate_synthetic_dataset(row_count=synthetic_rows, seed=seed)
    validated = validate_dataset(generated)

    data_path.parent.mkdir(parents=True, exist_ok=True)
    validated.to_csv(data_path, index=False)

    return validated, DatasetInfo(source="synthetic", row_count=len(validated), path=str(data_path))
