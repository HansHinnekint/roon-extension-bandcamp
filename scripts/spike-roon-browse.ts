/**
 * Phase 1a spike, part 2: explore the `browse` hierarchy looking for any
 * path that accepts a URL (input_prompt), and inspect what a radio-station
 * action item offers WITHOUT triggering playback (no zone_or_output_id).
 *
 * Token from the first spike is persisted, so this pairs without approval.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import RoonApi from 'node-roon-api';
import RoonApiBrowse, { type BrowseItem, type BrowseOpts } from 'node-roon-api-browse';
import RoonApiTransport from 'node-roon-api-transport';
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
  core_paired: (core) => void explore(core).catch((e) => (console.error('failed:', e), process.exit(1))),
  core_unpaired: () => {},
});

const svc_status = new RoonApiStatus(roon);
roon.init_services({
  required_services: [RoonApiTransport, RoonApiBrowse],
  provided_services: [svc_status],
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function explore(core: any) {
  console.log(`✔ paired with ${core.display_name}`);
  const browse = core.services.RoonApiBrowse as RoonApiBrowse;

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

  function fmt(it: BrowseItem) {
    return (
      `"${it.title}"${it.subtitle ? ` (${it.subtitle})` : ''} hint=${it.hint}` +
      (it.input_prompt ? ` INPUT=${JSON.stringify(it.input_prompt)}` : '')
    );
  }

  // breadth-first walk of the browse hierarchy, list-items only, max depth 3.
  // Never selects hint=action items (that could trigger playback / mutations).
  console.log('\n=== hierarchy: browse (depth-limited walk, lists only) ===');
  const r = await bbrowse({ hierarchy: 'browse', pop_all: true });
  if (r.action !== 'list') throw new Error(`root action=${r.action}`);
  const root = await bload('browse');
  console.log(`root list "${root.list.title}":`);
  for (const it of root.items) console.log(`  ${fmt(it)}`);

  interface Node { path: string[]; item: BrowseItem }
  let frontier: Node[] = root.items
    .filter((i) => i.item_key && (i.hint === 'list' || i.hint === null || i.hint === 'action_list'))
    .map((i) => ({ path: [i.title], item: i }));

  for (let depth = 1; depth <= 3; depth++) {
    const next: Node[] = [];
    for (const node of frontier) {
      // navigate: pop to root, then walk down the recorded path via fresh keys
      let items: BrowseItem[] = [];
      try {
        await bbrowse({ hierarchy: 'browse', pop_all: true });
        let level = await bload('browse');
        let ok = true;
        for (const title of node.path) {
          const found = level.items.find((i) => i.title === title);
          if (!found?.item_key) { ok = false; break; }
          const rr = await bbrowse({ hierarchy: 'browse', item_key: found.item_key });
          if (rr.action !== 'list') { ok = false; break; }
          level = await bload('browse');
        }
        if (!ok) continue;
        items = level.items;
      } catch {
        continue;
      }
      const interesting = items.filter((i) => i.input_prompt);
      for (const i of interesting)
        console.log(`  [depth ${depth}] ${node.path.join(' > ')} > ${fmt(i)}`);
      if (depth === 1)
        for (const i of items) console.log(`  ${node.path.join(' > ')} > ${fmt(i)}`);
      for (const i of items) {
        if (i.item_key && (i.hint === 'list' || i.hint === 'action_list'))
          next.push({ path: [...node.path, i.title], item: i });
      }
    }
    frontier = next.slice(0, 40); // cap fan-out
  }

  // inspect a station action item WITHOUT a zone id (should not start playback)
  console.log('\n=== internet_radio: drill into first station without zone ===');
  await bbrowse({ hierarchy: 'internet_radio', pop_all: true });
  const stations = await bload('internet_radio');
  const st = stations.items[0];
  if (st?.item_key) {
    const rr = await bbrowse({ hierarchy: 'internet_radio', item_key: st.item_key });
    console.log(`select "${st.title}" (no zone) →`, JSON.stringify(rr, null, 2));
    if (rr.action === 'list') {
      const sub = await bload('internet_radio');
      for (const i of sub.items) console.log(`  ${fmt(i)}`);
    }
  }

  console.log('\ndone');
  process.exit(0);
}

const host = process.env.ROON_CORE_HOST ?? '172.19.3.210';
const port = Number(process.env.ROON_CORE_PORT ?? 9330);
console.log(`connecting to ${host}:${port} …`);
roon.ws_connect({ host, port, onclose: () => console.log('connection closed') });

setTimeout(() => { console.error('timeout'); process.exit(3); }, 120_000);
