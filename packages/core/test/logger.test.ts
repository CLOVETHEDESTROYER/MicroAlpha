import { describe, expect, it, vi } from 'vitest';

import { createLogger } from '../src/logger';

describe('createLogger', () => {
  it('redacts sensitive keys in metadata', () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const logger = createLogger('unit-test');

    logger.info('testing', {
      token: 'abc123',
      nested: {
        privateKey: 'secret-value',
      },
      safe: 'value',
    });

    const payload = JSON.parse(logSpy.mock.calls[0][0] as string);
    expect(payload.meta.token).toBe('[REDACTED]');
    expect(payload.meta.nested.privateKey).toBe('[REDACTED]');
    expect(payload.meta.safe).toBe('value');

    logSpy.mockRestore();
  });
});
