import { describe, expect, it } from 'vitest';

import { buildInsertPlan } from '../../src/storage/sql';

describe('buildInsertPlan', () => {
  it('builds parameter placeholders and flattened values', () => {
    const plan = buildInsertPlan(
      [
        { id: 'm1', price: 0.51 },
        { id: 'm2', price: 0.49 },
      ],
      [(row) => row.id, (row) => row.price],
    );

    expect(plan.placeholders).toBe('($1, $2), ($3, $4)');
    expect(plan.values).toEqual(['m1', 0.51, 'm2', 0.49]);
  });

  it('handles empty rows', () => {
    const plan = buildInsertPlan([], [() => 1]);
    expect(plan.placeholders).toBe('');
    expect(plan.values).toEqual([]);
  });
});
