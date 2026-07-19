/**
 * One-off: capture a sanitized discover_web JSON fixture.
 * Not part of the regular fixture tooling since it's the only POST/JSON
 * endpoint we currently need a fixture for; fold into fetch-fixture.ts if a
 * second one ever comes up.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bandcampFetch } from '../src/bandcamp/client.js';

const res = await bandcampFetch('https://bandcamp.com/api/discover/1/discover_web', {
  method: 'POST',
  contentType: 'application/json',
  body: JSON.stringify({
    category_id: 0,
    tag_norm_names: ['electronic'],
    geoname_id: 0,
    slice: 'top',
    time_facet_id: null,
    cursor: '*',
    size: 5,
    include_result_types: ['a'],
    followed_bands: false,
  }),
});
const text = await res.text();
const sanitized = text
  .replace(/"ts":\d+/g, '"ts":9999999999')
  .replace(/ts=\d+/g, 'ts=9999999999')
  .replace(/"t":"[0-9a-f]{16,}"/g, '"t":"SANITIZED"')
  .replace(/&t=[0-9a-f]{16,}/g, '&t=SANITIZED')
  .replace(/token=[0-9]+_[0-9a-f]+/g, 'token=SANITIZED');

const file = join(process.cwd(), 'test', 'fixtures', 'discover-web-response.json');
writeFileSync(file, sanitized, 'utf8');
console.log(`saved ${file} (${Math.round(sanitized.length / 1024)} kB)`);
