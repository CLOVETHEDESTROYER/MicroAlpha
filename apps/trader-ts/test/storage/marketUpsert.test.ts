import { describe, expect, it } from 'vitest';

import { dedupeMarketRows } from '../../src/storage/marketUpsert';

describe('dedupeMarketRows', () => {
  it('keeps one row per market id', () => {
    const rows = [
      {
        id: 'm1',
        slug: 'first',
        expiryTs: '2026-03-06T00:00:00.000Z',
        yesToken: 'yes-1',
        noToken: 'no-1',
        createdAt: '2026-03-06T00:00:00.000Z',
      },
      {
        id: 'm2',
        slug: 'second',
        expiryTs: '2026-03-06T00:00:00.000Z',
        yesToken: 'yes-2',
        noToken: 'no-2',
        createdAt: '2026-03-06T00:00:00.000Z',
      },
      {
        id: 'm1',
        slug: 'latest',
        expiryTs: '2026-03-06T00:00:00.000Z',
        yesToken: 'yes-1b',
        noToken: 'no-1b',
        createdAt: '2026-03-06T00:00:00.000Z',
      },
    ];

    const deduped = dedupeMarketRows(rows);

    expect(deduped).toHaveLength(2);
    expect(deduped.find((row) => row.id === 'm1')?.slug).toBe('latest');
    expect(deduped.find((row) => row.id === 'm2')?.slug).toBe('second');
  });

  it('returns original array when no dedupe needed', () => {
    const rows = [
      {
        id: 'm1',
        slug: 'only',
        expiryTs: '2026-03-06T00:00:00.000Z',
        yesToken: 'yes-1',
        noToken: 'no-1',
        createdAt: '2026-03-06T00:00:00.000Z',
      },
    ];

    expect(dedupeMarketRows(rows)).toBe(rows);
  });
});
