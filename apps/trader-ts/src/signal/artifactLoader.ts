import { readFile } from 'node:fs/promises';

export interface ModelArtifact {
  model_type: 'logreg';
  features: string[];
  coef: number[];
  intercept: number;
  thresholds: {
    min_edge: number;
    min_liq_score: number;
  };
  version: string;
}

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const toFiniteNumber = (value: unknown, fallback: number): number =>
  isFiniteNumber(value) ? value : fallback;

const assertArtifactShape = (candidate: unknown): ModelArtifact => {
  if (!candidate || typeof candidate !== 'object') {
    throw new Error('Model artifact must be a JSON object.');
  }

  const raw = candidate as Record<string, unknown>;
  const features = Array.isArray(raw.features)
    ? raw.features.map((item) => String(item))
    : [];
  const coefficients = Array.isArray(raw.coef)
    ? raw.coef.map((item) => Number(item)).filter((value) => Number.isFinite(value))
    : [];

  if (features.length === 0) {
    throw new Error('Model artifact is missing features array.');
  }

  if (coefficients.length !== features.length) {
    throw new Error('Model artifact coef length must match features length.');
  }

  const thresholds =
    raw.thresholds && typeof raw.thresholds === 'object'
      ? (raw.thresholds as Record<string, unknown>)
      : {};

  return {
    model_type: 'logreg',
    features,
    coef: coefficients,
    intercept: toFiniteNumber(raw.intercept, 0),
    thresholds: {
      min_edge: toFiniteNumber(thresholds.min_edge, 0.05),
      min_liq_score: toFiniteNumber(thresholds.min_liq_score, 0.7),
    },
    version: String(raw.version ?? 'unknown'),
  };
};

export const loadModelArtifact = async (artifactPath: string): Promise<ModelArtifact> => {
  const serialized = await readFile(artifactPath, 'utf-8');
  const parsed = JSON.parse(serialized) as unknown;
  return assertArtifactShape(parsed);
};
