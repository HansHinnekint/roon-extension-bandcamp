/**
 * Phase 1a spike (throwaway allowed): pair with a Roon Core, list zones,
 * and probe how an extension can make Roon play an arbitrary URL.
 *
 * Findings so far (see docs/protocol-notes.md): the public transport service
 * has NO play-URL call. Candidate mechanism: the `internet_radio` browse
 * hierarchy. This script enumerates it to find out.
 *
 * Usage:
 *   npx tsx scripts/spike-roon.ts                       # discover via SOOD multicast
 *   ROON_CORE_HOST=192.168.1.10 ROON_CORE_PORT=9330 npx tsx scripts/spike-roon.ts
 *   TEST_ZONE="Living Room" PLAY_URL="https://..." npx tsx scripts/spike-roon.ts
 *
 * First run requires enabling the extension in Roon: Settings → Extensions.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import RoonApi from 'node-roon-api';
import RoonApiTransport from 'node-roon-api-transport';
import RoonApiBrowse, { type BrowseItem } from 'node-roon-api-browse';
import RoonApiStatus from 'node-roon-api-status';

const CONFIG_DIR = process.env.CONFIG_DIR ?? join(process.cwd(), 'config');
const ROON_STATE = join(CONFIG_DIR, 'roonstate.json');
mkdirSync(CONFIG_DIR, { recursive: true });

const roon = new RoonApi({
  extension_id: 'eu.hinnekint.bandcamp',
  display_name: 'Bandcamp',
  display_version: '0.1.0',
  publisher: 'Hans Hinnekint',
  email: 'hans.hinnekint@mateco.eu',
  website: 'https://github.com/hhinnekint/roon-extension-bandcamp',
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
  core_paired: (core) => {
    clearTimeout(pairTimeout);
    void onPaired(core).catch((e) => console.error('spike failed:', e));
  },
  core_unpaired: (core) => console.log(`✖ unpaired from ${core.display_name}`),
});

const svc_status = new RoonApiStatus(roon);
roon.init_services({
  required_services: [RoonApiTransport, RoonApiBrowse],
  provided_services: [svc_status],
});
svc_status.set_status('Phase 1a spike running', false);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function onPaired(core: any) {
  console.log(`✔ paired with Core: ${core.display_name} (${core.display_version})`);
  const transport = core.services.RoonApiTransport as RoonApiTransport;
  const browse = core.services.RoonApiBrowse as RoonApiBrowse;

  // 1. zones
  const zones = await new Promise<import('node-roon-api-transport').RoonZone[]>((res, rej) =>
    transport.get_zones((err, body) => (err ? rej(new Error(err)) : res(body.zones))),
  );
  console.log('\nzones:');
  for (const z of zones) console.log(`  - ${z.display_name} [${z.state}] (${z.zone_id})`);

  const testZone = process.env.TEST_ZONE
    ? zones.find((z) => z.display_name === process.env.TEST_ZONE)
    : zones[0];
  if (!testZone) throw new Error('no zones found');
  console.log(`\nusing zone: ${testZone.display_name}`);

  const bbrowse = (opts: import('node-roon-api-browse').BrowseOpts) =>
    new Promise<import('node-roon-api-browse').BrowseResult>((res, rej) =>
      browse.browse(opts, (err, body) => (err ? rej(new Error(String(err))) : res(body))),
    );
  const bload = (hierarchy: string, level?: number) =>
    new Promise<import('node-roon-api-browse').LoadResult>((res, rej) =>
      browse.load(
        { hierarchy, ...(level !== undefined ? { level } : {}), count: 100 },
        (err, body) => (err ? rej(new Error(String(err))) : res(body)),
      ),
    );

  // 2. enumerate the internet_radio hierarchy — the candidate URL-play path
  console.log('\n=== internet_radio hierarchy ===');
  const root = await bbrowse({
    hierarchy: 'internet_radio',
    pop_all: true,
    zone_or_output_id: testZone.zone_id,
  });
  console.log('root action:', root.action, root.list ? `list "${root.list.title}" count=${root.list.count}` : '');
  let items: BrowseItem[] = [];
  if (root.action === 'list') {
    const loaded = await bload('internet_radio');
    items = loaded.items;
    for (const it of items) {
      console.log(
        `  item: "${it.title}" hint=${it.hint} key=${it.item_key}` +
          (it.input_prompt ? ` INPUT_PROMPT=${JSON.stringify(it.input_prompt)}` : ''),
      );
    }
  }

  // 3. if PLAY_URL given, drill into each station-looking item to inspect actions,
  //    or use an input-prompt item if one exists.
  const playUrl = process.env.PLAY_URL;
  if (playUrl) {
    const inputItem = items.find((i) => i.input_prompt);
    if (inputItem) {
      console.log(`\nfeeding URL into input item "${inputItem.title}" …`);
      const r = await bbrowse({
        hierarchy: 'internet_radio',
        item_key: inputItem.item_key ?? '',
        input: playUrl,
        zone_or_output_id: testZone.zone_id,
      });
      console.log('result:', JSON.stringify(r, null, 2));
      if (r.action === 'list') {
        const loaded = await bload('internet_radio');
        for (const it of loaded.items)
          console.log(`  → "${it.title}" hint=${it.hint} key=${it.item_key}`);
      }
    } else {
      console.log('\nno input_prompt item at internet_radio root; drilling into first item …');
      if (items[0]?.item_key) {
        const r = await bbrowse({
          hierarchy: 'internet_radio',
          item_key: items[0].item_key,
          zone_or_output_id: testZone.zone_id,
        });
        console.log('result:', JSON.stringify(r, null, 2));
        if (r.action === 'list') {
          const loaded = await bload('internet_radio');
          for (const it of loaded.items)
            console.log(`  → "${it.title}" hint=${it.hint} key=${it.item_key}`);
        }
      }
    }
  }

  console.log('\nspike done — leaving connection open 10 s for Core-side effects, then exiting');
  setTimeout(() => process.exit(0), 10_000);
}

const directHost = process.env.ROON_CORE_HOST;
if (directHost) {
  const port = Number(process.env.ROON_CORE_PORT ?? 9330);
  console.log(`connecting directly to ${directHost}:${port} …`);
  roon.ws_connect({ host: directHost, port, onclose: () => console.log('connection closed') });
} else {
  console.log('starting SOOD discovery (multicast) — waiting for a Roon Core …');
  console.log('(first pairing must be approved in Roon: Settings → Extensions)');
  roon.start_discovery();
}

const PAIR_TIMEOUT_MS = Number(process.env.PAIR_TIMEOUT_MS ?? 60_000);
const pairTimeout = setTimeout(() => {
  console.error(`\ntimeout: no Roon Core paired within ${PAIR_TIMEOUT_MS / 1000} s.`);
  console.error('- is a Roon Core on this LAN / reachable from this machine?');
  console.error('- try ROON_CORE_HOST=<ip> (port 9100/9330) for direct connect');
  console.error('- approve the extension in Roon: Settings → Extensions');
  process.exit(3);
}, PAIR_TIMEOUT_MS);
