const toEpochMs = (value: number): number => {
  if (value > 1_000_000_000_000) {
    return value;
  }

  if (value > 1_000_000_000) {
    return value * 1_000;
  }

  return value;
};

export const tryParseTimestamp = (value: string): Date | null => {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return null;
  }

  const numeric = Number(trimmed);
  if (Number.isFinite(numeric)) {
    const parsedNumeric = new Date(toEpochMs(numeric));
    if (!Number.isNaN(parsedNumeric.getTime())) {
      return parsedNumeric;
    }
  }

  const parsed = new Date(trimmed);

  if (Number.isNaN(parsed.getTime())) {
    return null;
  }

  return parsed;
};
