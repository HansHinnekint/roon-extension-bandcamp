import { pino } from 'pino';

/**
 * Structured JSON logger to stdout (journald under systemd).
 * Redacts any field named cookie/token/session at any depth —
 * Bandcamp identity cookies and Roon pairing tokens must never
 * appear in logs.
 */
const REDACT_PATHS = [
  'cookie',
  'token',
  'session',
  '*.cookie',
  '*.token',
  '*.session',
  '*.*.cookie',
  '*.*.token',
  '*.*.session',
  'headers.Cookie',
  'headers.cookie',
  '*.headers.Cookie',
  '*.headers.cookie',
];

export function createLogger(level: string = process.env.LOG_LEVEL ?? 'info') {
  return pino({
    level,
    redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
    base: null, // omit pid/hostname; journald adds them
  });
}

export const logger = createLogger();
export type Logger = ReturnType<typeof createLogger>;
