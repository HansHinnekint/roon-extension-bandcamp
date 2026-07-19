/**
 * Composition root. Wires the Roon connection, the Bandcamp-backed play
 * queue, the audio relay, and the companion web UI (browsing happens there
 * because Roon's own Remote apps cannot host a third-party extension's
 * browse hierarchy — see docs/protocol-notes.md) into one running process.
 */
import { logger } from './core/logger.js';
import { loadState, saveState } from './core/config.js';
import { Queue } from './core/queue.js';
import { RoonConnection } from './roon/pairing.js';
import { RoonTransport } from './roon/transport.js';
import { AudioRelay } from './roon/relay.js';
import { BandcampPlaybackSource } from './roon/playback-source.js';
import { WebApi } from './web/api.js';
import { WebServer } from './web/server.js';

const STATION_NAME = process.env.STATION_NAME ?? 'Bandcamp';
const WEB_PORT = Number(process.env.WEB_PORT ?? 3000);

const state = loadState();
const queue = new Queue({ items: [], position: 0 });

let transport: RoonTransport | undefined;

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
    roonConnection.status.set_status(`Paired with ${core.display_name}`, false);
  },
  onCoreUnpaired: () => {
    transport = undefined;
    roonConnection.status.set_status('Roon Core disconnected', true);
  },
});

const playbackSource = new BandcampPlaybackSource(queue, logger);
const relay = new AudioRelay({ stationName: STATION_NAME, source: playbackSource, logger });

const api = new WebApi({
  queue,
  playbackSource,
  transport: () => transport,
  stationName: STATION_NAME,
  defaultZoneId: () => state.settings.defaultZoneId,
  bandcampUsername: () => state.bandcamp.username,
  logger,
  requestSkip: () => relay.requestSkip(),
});

const webServer = new WebServer({ port: WEB_PORT, relay, api, logger });

function persistQueue(): void {
  const queueState = queue.toState();
  saveState({
    ...state,
    queue: { items: queueState.items as unknown[], position: queueState.position },
  });
}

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
