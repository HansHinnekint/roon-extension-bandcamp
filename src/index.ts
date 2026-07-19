/**
 * Composition root. Wires the Roon connection, the Bandcamp-backed play
 * queue, the audio relay, and the companion web UI (browsing happens there
 * because Roon's own Remote apps cannot host a third-party extension's
 * browse hierarchy — see docs/protocol-notes.md) into one running process.
 */
import { logger } from './core/logger.js';
import { loadState, saveState } from './core/config.js';
import { Queue, type QueueState } from './core/queue.js';
import { RoonConnection } from './roon/pairing.js';
import { RoonTransport } from './roon/transport.js';
import { AudioRelay } from './roon/relay.js';
import { BandcampPlaybackSource } from './roon/playback-source.js';
import { WebApi } from './web/api.js';
import { WebServer } from './web/server.js';
import { fetchFanCollectionPage } from './bandcamp/collection.js';

const STATION_NAME = process.env.STATION_NAME ?? 'Bandcamp';
const WEB_PORT = Number(process.env.WEB_PORT ?? 3000);

const state = loadState();

function persistQueue(): void {
  const queueState = queue.toState();
  saveState({ ...state, queue: { items: queueState.items as unknown[], position: queueState.position } });
}

function setDefaultZoneId(zoneId: string): void {
  state.settings.defaultZoneId = zoneId;
  persistQueue();
}

function getSettings() {
  return {
    username: state.bandcamp.username,
    hasCookie: Boolean(state.bandcamp.identityCookie),
    defaultZoneId: state.settings.defaultZoneId,
    logLevel: state.settings.logLevel,
    allowUnownedPreviews: state.settings.allowUnownedPreviews,
  };
}

function updateSettings(input: {
  username?: string;
  identityCookie?: string;
  defaultZoneId?: string;
  logLevel?: string;
  allowUnownedPreviews?: boolean;
}): void {
  if (input.username !== undefined) state.bandcamp.username = input.username;
  if (input.identityCookie !== undefined) state.bandcamp.identityCookie = input.identityCookie;
  if (input.defaultZoneId !== undefined) state.settings.defaultZoneId = input.defaultZoneId;
  if (input.logLevel !== undefined) state.settings.logLevel = input.logLevel;
  if (input.allowUnownedPreviews !== undefined) state.settings.allowUnownedPreviews = input.allowUnownedPreviews;
  persistQueue();
}

// Restores whatever was playing before the last restart/crash — without
// this, every restart silently drops the queue and the user has to
// re-select an album (observed during Phase 3 live testing).
const queue = new Queue(state.queue as unknown as QueueState, persistQueue);

let transport: RoonTransport | undefined;

/**
 * Roon's extension list only shows one status line, so make it useful per
 * the plan (§4.5): "Connected — N items in collection" when we can say so,
 * falling back to the plain pairing message otherwise. Best-effort — a
 * failed collection fetch here must never affect pairing itself.
 */
function updateStatus(baseMessage: string): void {
  roonConnection.status.set_status(baseMessage, false);
  const username = state.bandcamp.username;
  if (!username) return;
  fetchFanCollectionPage(username, state.bandcamp.identityCookie)
    .then((page) => {
      roonConnection.status.set_status(`${baseMessage} — ${page.collection.itemCount} items in collection`, false);
    })
    .catch((err: unknown) => logger.warn({ err, username }, 'status: failed to fetch collection count'));
}

const roonConnection = new RoonConnection({
  logger,
  ...(process.env.ROON_CORE_HOST
    ? {
        directConnect: {
          host: process.env.ROON_CORE_HOST,
          port: Number(process.env.ROON_CORE_PORT ?? 9330),
        },
      }
    : {}),
  onCorePaired: (core) => {
    transport = new RoonTransport(core, logger);
    updateStatus(`Paired with ${core.display_name}`);
    // Recover from a crash/restart without a manual replay: if there was a
    // queue in progress and we know which zone it was on, resume it.
    const zoneId = state.settings.defaultZoneId;
    if (!queue.isEmpty() && zoneId) {
      transport
        .playStation(STATION_NAME, zoneId)
        .then(() => logger.info({ zoneId }, 'roon: resumed queue after (re)pairing'))
        .catch((err: unknown) => logger.warn({ err, zoneId }, 'roon: failed to resume queue after (re)pairing'));
    }
  },
  onCoreUnpaired: () => {
    transport = undefined;
    roonConnection.status.set_status('Roon Core disconnected', true);
  },
});

const playbackSource = new BandcampPlaybackSource(queue, logger, () => state.bandcamp.identityCookie);
const relay = new AudioRelay({ stationName: STATION_NAME, source: playbackSource, logger });

const api = new WebApi({
  queue,
  playbackSource,
  transport: () => transport,
  stationName: STATION_NAME,
  defaultZoneId: () => state.settings.defaultZoneId,
  setDefaultZoneId,
  bandcampUsername: () => state.bandcamp.username,
  bandcampIdentityCookie: () => state.bandcamp.identityCookie,
  logger,
  requestSkip: () => relay.requestSkip(),
  getSettings,
  updateSettings,
});

const webServer = new WebServer({ port: WEB_PORT, relay, api, logger });

async function shutdown(signal: string): Promise<void> {
  logger.info({ signal }, 'shutting down');
  persistQueue();
  await webServer.stop();
  roonConnection.disconnect();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

await webServer.start();
logger.info({ port: WEB_PORT }, 'web UI + relay listening');
roonConnection.connect();
