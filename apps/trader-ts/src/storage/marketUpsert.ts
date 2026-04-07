import type { MarketEvent } from '../services/eventTypes';

export const dedupeMarketRows = (rows: MarketEvent[]): MarketEvent[] => {
  if (rows.length < 2) {
    return rows;
  }

  const deduped = new Map<string, MarketEvent>();

  for (const row of rows) {
    deduped.set(row.id, row);
  }

  return [...deduped.values()];
};