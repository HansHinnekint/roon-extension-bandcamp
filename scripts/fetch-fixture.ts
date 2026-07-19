/**
 * Capture a Bandcamp page as a sanitized test fixture.
 *
 * Sanitization: signed stream URLs (t4.bcbits.com/stream/...) have their
 * signature/token query params replaced with fixed placeholder values so
 * fixtures never contain live signed URLs. Everything else is kept verbatim —
 * parsers must handle real page structure.
 *
 * Usage: npx tsx scripts/fetch-fixture.ts <url> <fixture-name>
 *   e.g. npx tsx scripts/fetch-fixture.ts https://c418.bandcamp.com/album/minecraft-volume-alpha album-unowned-streamable
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fetchPage } from '../src/bandcamp/client.js';

const [url, name] = process.argv.slice(2);
if (!url || !name) {
  console.error('usage: tsx scripts/fetch-fixture.ts <url> <fixture-name>');
  process.exit(1);
}

const html = await fetchPage(url);

const sanitized = html
  // neutralize signed stream URL params: ts, t, token
  .replace(/ts=\d+/g, 'ts=9999999999')
  .replace(/t=[0-9a-f]{16,}/g, 't=SANITIZED')
  .replace(/token=[0-9]+_[0-9a-f]+/g, 'token=SANITIZED')
  .replace(/&quot;token&quot;:&quot;[^&]*&quot;/g, '&quot;token&quot;:&quot;SANITIZED&quot;');

const dir = join(process.cwd(), 'test', 'fixtures');
mkdirSync(dir, { recursive: true });
const file = join(dir, `${name}.html`);
writeFileSync(file, sanitized, 'utf8');
console.log(`saved ${file} (${Math.round(sanitized.length / 1024)} kB) from ${url}`);
