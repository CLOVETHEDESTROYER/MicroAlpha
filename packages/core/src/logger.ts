export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface Logger {
  debug(message: string, meta?: unknown): void;
  info(message: string, meta?: unknown): void;
  warn(message: string, meta?: unknown): void;
  error(message: string, meta?: unknown): void;
}

interface LogLine {
  timestamp: string;
  level: LogLevel;
  service: string;
  message: string;
  meta?: unknown;
}

const REDACT_PATTERNS = [/secret/i, /password/i, /token/i, /private/i, /key/i];

const isRedactedKey = (key: string): boolean => REDACT_PATTERNS.some((pattern) => pattern.test(key));

const sanitizeMeta = (meta: unknown): unknown => {
  if (meta === null || meta === undefined) {
    return meta;
  }

  if (Array.isArray(meta)) {
    return meta.map((value) => sanitizeMeta(value));
  }

  if (typeof meta === 'object') {
    const source = meta as Record<string, unknown>;
    const output: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(source)) {
      output[key] = isRedactedKey(key) ? '[REDACTED]' : sanitizeMeta(value);
    }

    return output;
  }

  return meta;
};

const emit = (line: LogLine): void => {
  const serialized = JSON.stringify(line);
  if (line.level === 'error') {
    console.error(serialized);
    return;
  }

  console.log(serialized);
};

export const createLogger = (service: string): Logger => {
  const write = (level: LogLevel, message: string, meta?: unknown): void => {
    emit({
      timestamp: new Date().toISOString(),
      level,
      service,
      message,
      meta: sanitizeMeta(meta),
    });
  };

  return {
    debug: (message, meta) => write('debug', message, meta),
    info: (message, meta) => write('info', message, meta),
    warn: (message, meta) => write('warn', message, meta),
    error: (message, meta) => write('error', message, meta),
  };
};
