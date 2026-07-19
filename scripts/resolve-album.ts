/**
 * Phase 1b spike: given a Bandcamp album/track URL, print resolved stream
 * URLs for all tracks and verify the first one serves audio.
 *
 * Usage: npx tsx scripts/resolve-album.ts <bandcamp-url> [--check]
 */
import { fetchPage, bandcampFetch } from '../src/bandcamp/client.js';
import { parseTralbumHtml, tralbumToAlbum, artUrl } from '../src/bandcamp/tralbum.js';

const url = process.argv[2];
const check = process.argv.includes('--check');

if (!url) {
  console.error('usage: tsx scripts/resolve-album.ts <bandcamp-album-url> [--check]');
  process.exit(1);
}

const html = await fetchPage(url);
const tralbum = parseTralbumHtml(html);
const album = tralbumToAlbum(tralbum);

console.log(`\n${album.artist} — ${album.title}`);
console.log(`page: ${album.pageUrl}`);
if (album.artId) console.log(`art:  ${artUrl(album.artId)}`);
console.log(`tracks: ${album.tracks.length}\n`);

for (const t of album.tracks) {
  const dur = `${Math.floor(t.durationSec / 60)}:${String(Math.round(t.durationSec % 60)).padStart(2, '0')}`;
  if (t.streamable && t.streamUrl) {
    console.log(`${String(t.trackNum).padStart(2)}. ${t.title} (${dur})`);
    console.log(`    ${t.streamUrl}`);
  } else {
    console.log(`${String(t.trackNum).padStart(2)}. ${t.title} (${dur})  [NOT STREAMABLE]`);
  }
}

if (check) {
  const first = album.tracks.find((t) => t.streamable && t.streamUrl);
  if (!first?.streamUrl) {
    console.error('\nno streamable track to check');
    process.exit(2);
  }
  const res = await bandcampFetch(first.streamUrl);
  const type = res.headers.get('content-type');
  const len = res.headers.get('content-length');
  console.log(`\ncheck: HTTP ${res.status}, content-type=${type}, content-length=${len}`);
  await res.body?.cancel();
  if (!res.ok || !type?.includes('audio')) process.exit(2);
  console.log('stream URL serves audio ✔');
}
