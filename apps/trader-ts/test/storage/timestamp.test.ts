import { describe, expect, it } from 'vitest';

import { tryParseTimestamp } from '../../src/storage/timestamp';

describe('tryParseTimestamp', () => {
  it('parses valid timestamps', () => {
    const parsed = tryParseTimestamp('2026-03-06T00:00:00.000Z');

    expect(parsed).not.toBeNull();
    expect(parsed?.toISOString()).toBe('2026-03-06T00:00:00.000Z');
  });

  it('returns null for invalid timestamps', () => {
    expect(tryParseTimestamp('0NaN-NaN-NaNTNaN:NaN:NaN.NaN+NaN:NaN')).toBeNull();
    expect(tryParseTimestamp('not-a-date')).toBeNull();
  });

  it('parses unix epoch seconds and milliseconds', () => {
    expect(tryParseTimestamp('1772940900')?.toISOString()).toBe('2026-03-08T03:35:00.000Z');
    expect(tryParseTimestamp('1772940900000')?.toISOString()).toBe('2026-03-08T03:35:00.000Z');
  });
});
