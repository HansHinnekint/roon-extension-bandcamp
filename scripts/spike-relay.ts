/**
 * Phase 1a spike, part 3 — THE gate test.
 *
 * Architecture under test (no direct play-URL API exists in Roon):
 *   Bandcamp (signed mp3 URL) → this relay (HTTP, ICY metadata) → Roon Core
 *   fetches the relay as a "live radio station" → RAAT → endpoint.
 *
 * Setup (one-time, in Roon UI): Browse → My Live Radio → ⊕ Add station →
 * paste  http://<this-machine>:8090/stream  and name it "Bandcamp".
 * This script polls until the station exists, then plays it on TEST_ZONE
 * and reports zone state + now-playing so we can verify metadata.
 *
 * Usage:
 *   TEST_ZONE=Bureau ALBUM_URL=https://c418.bandcamp.com/album/minecraft-volume-alpha \
 *     npx tsx scripts/spike-relay.ts
 */
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { networkInterfaces } from 'node:os';
import RoonApi from 'node-roon-api';
import RoonApiBrowse, { type BrowseOpts } from 'node-roon-api-browse';
import RoonApiTransport from 'node-roon-api-transport';
import RoonApiStatus from 'node-roon-api-status';
import { fetchPage } from '../src/bandcamp/client.js';
import { parseTralbumHtml, tralbumToAlbum } from '../src/bandcamp/tralbum.js';
import type { BandcampAlbum } from '../src/core/types.js';

const PORT = Number(process.env.RELAY_PORT ?? 8090);
const STATION_NAME = process.env.STATION_NAME ?? 'Bandcamp';
const ZONE_NAME = process.env.TEST_ZONE ?? 'Bureau';
const ALBUM_URL =
  process.env.ALBUM_URL ?? 'https://c418.bandcamp.com/album/minecraft-volume-alpha';
const METAINT = 16000;

// ---------------------------------------------------------------- relay ----

let album: BandcampAlbum;
let trackIdx = 0;

function currentTitle(): string {
  const t = album.tracks[trackIdx];
  return t ? `${t.artist} - ${t.title}` : 'Bandcamp';
}

function icyMetaBlock(title: string): Buffer {
  const text = `StreamTitle='${title.replace(/'/g, ' ')}';`;
  const len = Math.ceil(text.length / 16);
  const buf = Buffer.alloc(1 + len * 16);
  buf[0] = len;
  buf.write(text, 1, 'latin1');
  return buf;
}

async function freshStreamUrl(idx: number): Promise<string | undefined> {
  // re-resolve the page so the signed URL is always fresh
  const html = await fetchPage(album.pageUrl);
  const fresh = tralbumToAlbum(parseTralbumHtml(html));
  return fresh.tracks[idx]?.streamUrl;
}

/**
 * Bandcamp mp3-128 files carry a ~116 kB ID3v2 tag (embedded art) and often
 * a trailing ID3v1 block. Radio streams must be raw MPEG frames — Roon's
 * analyzer rejects the stream otherwise. Strip both.
 */
function stripId3(buf: Buffer): Buffer {
  let start = 0;
  if (buf.length > 10 && buf.toString('latin1', 0, 3) === 'ID3') {
    const size =
      ((buf[6]! & 0x7f) << 21) | ((buf[7]! & 0x7f) << 14) | ((buf[8]! & 0x7f) << 7) | (buf[9]! & 0x7f);
    start = 10 + size;
  }
  let end = buf.length;
  if (end - start > 128 && buf.toString('latin1', end - 128, end - 125) === 'TAG') end -= 128;
  return buf.subarray(start, end);
}

// Radio probers give up fast: the first audio byte must be instant.
// Buffer whole tracks in memory (a few MB at mp3-128) — no mid-track stalls.
const trackCache = new Map<number, Buffer>();

async function getTrackAudio(idx: number): Promise<Buffer | null> {
  const cached = trackCache.get(idx);
  if (cached) return cached;
  const url = album.tracks[idx]?.streamUrl && idx === 0
    ? album.tracks[idx]!.streamUrl!
    : await freshStreamUrl(idx);
  if (!url) return null;
  const res = await fetch(url);
  if (!res.ok) {
    console.log(`[relay] track ${idx + 1} fetch failed: HTTP ${res.status}`);
    return null;
  }
  const audio = stripId3(Buffer.from(await res.arrayBuffer()));
  trackCache.set(idx, audio);
  if (trackCache.size > 3) trackCache.delete(trackCache.keys().next().value!);
  console.log(`[relay] buffered track ${idx + 1} (${Math.round(audio.length / 1024)} kB, ID3 stripped)`);
  return audio;
}

// mp3-128 ≈ 16 kB/s. Send an initial burst so playback starts fast, then
// pace at realtime like a proper radio station (Roon must not out-read us).
const BYTES_PER_SEC = 16_000;
const BURST_BYTES = 192_000; // ~12 s of audio

const server = createServer((req, res) => {
  console.log(`[relay] ${req.method} ${req.url} from ${req.socket.remoteAddress} ua=${req.headers['user-agent'] ?? '?'} icy=${req.headers['icy-metadata'] ?? '-'}`);
  // Icecast emulation: raw un-chunked HTTP/1.0-style response written
  // straight to the socket. Node's res object would chunk (HTTP/1.1),
  // which radio clients do not expect.
  const socket = req.socket;
  res.detachSocket?.(socket);
  const wantsIcy = req.headers['icy-metadata'] === '1';
  socket.write(
    'HTTP/1.0 200 OK\r\n' +
      'Content-Type: audio/mpeg\r\n' +
      `icy-name: ${STATION_NAME}\r\n` +
      'icy-br: 128\r\n' +
      (wantsIcy ? `icy-metaint: ${METAINT}\r\n` : '') +
      'Cache-Control: no-cache, no-store\r\n' +
      'Connection: close\r\n' +
      '\r\n',
  );

  let alive = true;
  socket.on('close', () => (alive = false));
  socket.on('error', () => (alive = false));

  let sinceMeta = 0;
  let pendingTitle: string | null = currentTitle();
  let sentBytes = 0;
  const startedAt = Date.now();

  const writeRaw = (buf: Buffer): Promise<void> =>
    new Promise((resolve) => {
      if (!alive) return resolve();
      if (socket.write(buf)) resolve();
      else socket.once('drain', () => resolve());
    });

  const writeAudio = async (chunk: Buffer): Promise<void> => {
    let off = 0;
    while (off < chunk.length && alive) {
      const room = wantsIcy ? METAINT - sinceMeta : chunk.length - off;
      const slice = chunk.subarray(off, off + Math.min(room, chunk.length - off));
      off += slice.length;
      sinceMeta += slice.length;
      await writeRaw(slice);
      if (wantsIcy && sinceMeta === METAINT) {
        await writeRaw(pendingTitle ? icyMetaBlock(pendingTitle) : Buffer.from([0]));
        pendingTitle = null;
        sinceMeta = 0;
      }
      // realtime pacing after the initial burst
      sentBytes += slice.length;
      if (sentBytes > BURST_BYTES) {
        const aheadMs =
          ((sentBytes - BURST_BYTES) / BYTES_PER_SEC) * 1000 - (Date.now() - startedAt);
        if (aheadMs > 100) await sleep(Math.min(aheadMs, 1000));
      }
    }
  };

  void (async () => {
    try {
      for (let n = 0; alive; n++) {
        const idx = (trackIdx + n) % album.tracks.length;
        const t = album.tracks[idx]!;
        pendingTitle = `${t.artist} - ${t.title}`;
        const audio = await getTrackAudio(idx);
        if (!audio) continue;
        console.log(`[relay] → streaming track ${idx + 1}: ${t.title}`);
        // prefetch next track while this one streams paced (fire & forget)
        void getTrackAudio((idx + 1) % album.tracks.length).catch(() => {});
        await writeAudio(audio);
      }
    } catch (e) {
      console.log(`[relay] client gone or error: ${(e as Error).message}`);
    } finally {
      socket.end();
      console.log(`[relay] connection from ${socket.remoteAddress} closed (${Math.round(sentBytes / 1024)} kB sent)`);
    }
  })();
});

// ----------------------------------------------------------------- roon ----

const CONFIG_DIR = process.env.CONFIG_DIR ?? join(process.cwd(), 'config');
const ROON_STATE = join(CONFIG_DIR, 'roonstate.json');
mkdirSync(CONFIG_DIR, { recursive: true });

const roon = new RoonApi({
  extension_id: 'eu.hinnekint.bandcamp',
  display_name: 'Bandcamp',
  display_version: '0.1.0',
  publisher: 'Hans Hinnekint',
  email: 'hans.hinnekint@mateco.eu',
  log_level: process.env.ROON_LOG ?? 'none',
  set_persisted_state: (state) => writeFileSync(ROON_STATE, JSON.stringify(state, null, 2)),
  get_persisted_state: () => {
    if (!existsSync(ROON_STATE)) return {};
    try {
      return JSON.parse(readFileSync(ROON_STATE, 'utf8'));
    } catch {
      return {};
    }
  },
  core_paired: (core) => void run(core).catch((e) => (console.error('failed:', e), process.exit(1))),
  core_unpaired: () => console.log('✖ unpaired'),
});

const svc_status = new RoonApiStatus(roon);
roon.init_services({
  required_services: [RoonApiTransport, RoonApiBrowse],
  provided_services: [svc_status],
});
svc_status.set_status('Relay spike running', false);

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function run(core: any) {
  console.log(`✔ paired with ${core.display_name}`);
  const browse = core.services.RoonApiBrowse as RoonApiBrowse;
  const transport = core.services.RoonApiTransport as RoonApiTransport;

  const bbrowse = (opts: BrowseOpts) =>
    new Promise<import('node-roon-api-browse').BrowseResult>((res, rej) =>
      browse.browse(opts, (err, body) => (err ? rej(new Error(String(err))) : res(body))),
    );
  const bload = (hierarchy: string) =>
    new Promise<import('node-roon-api-browse').LoadResult>((res, rej) =>
      browse.load({ hierarchy, count: 100 }, (err, body) =>
        err ? rej(new Error(String(err))) : res(body),
      ),
    );

  // find zone
  const zones = await new Promise<import('node-roon-api-transport').RoonZone[]>((res, rej) =>
    transport.get_zones((err, body) => (err ? rej(new Error(String(err))) : res(body.zones))),
  );
  const zone = zones.find((z) => z.display_name === ZONE_NAME);
  if (!zone) throw new Error(`zone "${ZONE_NAME}" not found (have: ${zones.map((z) => z.display_name).join(', ')})`);

  // watch transport events for the zone
  transport.subscribe_zones((response, msg) => {
    if (response !== 'Changed') return;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const changed: any[] = msg.zones_changed ?? [];
    for (const z of changed) {
      if (z.zone_id !== zone.zone_id) continue;
      console.log(
        `[zone] state=${z.state} now_playing=${JSON.stringify(z.now_playing?.three_line ?? null)} len=${z.now_playing?.length ?? '-'}`,
      );
    }
  });

  // wait for the station to exist
  console.log(`\nlooking for station "${STATION_NAME}" in My Live Radio …`);
  let stationKey: string | undefined;
  for (;;) {
    await bbrowse({ hierarchy: 'internet_radio', pop_all: true });
    const list = await bload('internet_radio');
    const st = list.items.find((i) => i.title === STATION_NAME);
    if (st?.item_key) {
      stationKey = st.item_key;
      break;
    }
    console.log(`  not there yet — add it in Roon UI: Live Radio → add station → http://<this-machine>:${PORT}/stream — retrying in 10 s`);
    await sleep(10_000);
  }

  console.log(`✔ station found — playing it on "${ZONE_NAME}" …`);
  const r = await bbrowse({
    hierarchy: 'internet_radio',
    item_key: stationKey,
    zone_or_output_id: zone.zone_id,
  });
  console.log('play result:', JSON.stringify(r));
  console.log('\nwatching zone events — Ctrl+C to stop. VERIFY AUDIO IS AUDIBLE.');
}

server.listen(PORT, '0.0.0.0', async () => {
  const ips = Object.values(networkInterfaces())
    .flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal)
    .map((a) => a!.address);
  console.log(`[relay] listening on port ${PORT}; reachable at:`);
  for (const ip of ips) console.log(`   http://${ip}:${PORT}/stream`);

  const html = await fetchPage(ALBUM_URL);
  album = tralbumToAlbum(parseTralbumHtml(html));
  console.log(`[relay] loaded album: ${album.artist} — ${album.title} (${album.tracks.length} tracks)`);
  await getTrackAudio(0); // warm the cache: first byte must be instant

  const host = process.env.ROON_CORE_HOST ?? '172.19.3.210';
  const port = Number(process.env.ROON_CORE_PORT ?? 9330);
  console.log(`connecting to Roon Core at ${host}:${port} …`);
  roon.ws_connect({ host, port, onclose: () => console.log('roon connection closed') });
});
