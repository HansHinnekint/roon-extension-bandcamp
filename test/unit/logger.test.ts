import { describe, it, expect } from 'vitest';
import { Writable } from 'node:stream';
import { pino } from 'pino';

// Recreate the logger with a capturing destination so we can assert on
// the serialized output. Uses the same redact config as src/core/logger.ts.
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

function captureLogger() {
  const lines: string[] = [];
  const dest = new Writable({
    write(chunk, _enc, cb) {
      lines.push(chunk.toString());
      cb();
    },
  });
  const log = pino({ redact: { paths: REDACT_PATHS, censor: '[REDACTED]' } }, dest);
  return { log, lines };
}

const SECRET = 'identity-cookie-value-abc123';

describe('logger redaction', () => {
  it('redacts top-level cookie/token/session fields', () => {
    const { log, lines } = captureLogger();
    log.info({ cookie: SECRET, token: SECRET, session: SECRET }, 'auth');
    const out = lines.join('');
    expect(out).not.toContain(SECRET);
    expect(out).toContain('[REDACTED]');
  });

  it('redacts nested cookie fields (e.g. request headers)', () => {
    const { log, lines } = captureLogger();
    log.info({ request: { headers: { Cookie: SECRET } } }, 'fetch');
    log.info({ bandcamp: { session: SECRET } }, 'state');
    const out = lines.join('');
    expect(out).not.toContain(SECRET);
  });
});
