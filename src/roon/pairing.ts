import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import RoonApi, { type RoonCore } from 'node-roon-api';
import RoonApiTransport from 'node-roon-api-transport';
import RoonApiBrowse from 'node-roon-api-browse';
import RoonApiStatus from 'node-roon-api-status';
import { configDir } from '../core/config.js';
import type { Logger } from '../core/logger.js';

// Single source of truth for the version Roon displays in Settings ->
// Extensions — read from package.json rather than duplicated as a literal,
// which drifted silently (still said "0.1.0" after a 0.2.0 release).
const __dirname = dirname(fileURLToPath(import.meta.url));
const { version: packageVersion } = JSON.parse(
  readFileSync(join(__dirname, '../../package.json'), 'utf8'),
) as { version: string };

export interface PairingOptions {
  logger: Logger;
  onCorePaired: (core: RoonCore) => void;
  onCoreUnpaired: (core: RoonCore) => void;
  /** Direct host:port instead of SOOD multicast discovery (which failed on this network — see docs/protocol-notes.md). */
  directConnect?: { host: string; port: number };
}

/**
 * Wraps RoonApi pairing + the required/provided services this extension
 * uses. SOOD multicast discovery did not work on the target network, so
 * direct connect is the primary path (see docs/protocol-notes.md); discovery
 * remains available as a fallback for networks where it does work.
 */
const RECONNECT_BASE_MS = 2_000;
const RECONNECT_MAX_MS = 30_000;

/** Exported for unit testing — capped exponential backoff, attempt is 0-based. */
export function computeReconnectDelayMs(attempt: number): number {
  return Math.min(RECONNECT_BASE_MS * 2 ** attempt, RECONNECT_MAX_MS);
}

export class RoonConnection {
  readonly roon: RoonApi;
  readonly status: RoonApiStatus;
  private readonly logger: Logger;
  private readonly directConnect: PairingOptions['directConnect'];
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;

  constructor(opts: PairingOptions) {
    this.logger = opts.logger;
    this.directConnect = opts.directConnect;
    const stateFile = join(configDir(), 'roonstate.json');

    this.roon = new RoonApi({
      extension_id: 'eu.hinnekint.bandcamp',
      display_name: 'Bandcamp',
      display_version: packageVersion,
      publisher: 'Hans Hinnekint',
      email: 'hans.hinnekint@mateco.eu',
      website: 'https://github.com/hhinnekint/roon-extension-bandcamp',
      log_level: 'none',
      set_persisted_state: (state) => {
        mkdirSync(configDir(), { recursive: true });
        writeFileSync(stateFile, JSON.stringify(state, null, 2));
      },
      get_persisted_state: () => {
        if (!existsSync(stateFile)) return {};
        try {
          return JSON.parse(readFileSync(stateFile, 'utf8'));
        } catch {
          return {};
        }
      },
      core_paired: (core) => {
        this.logger.info({ core: core.display_name }, 'roon: paired');
        this.reconnectAttempt = 0;
        opts.onCorePaired(core);
      },
      core_unpaired: (core) => {
        this.logger.warn({ core: core.display_name }, 'roon: unpaired');
        opts.onCoreUnpaired(core);
      },
    });

    this.status = new RoonApiStatus(this.roon);
    this.roon.init_services({
      required_services: [RoonApiTransport, RoonApiBrowse],
      provided_services: [this.status],
    });
  }

  connect(): void {
    if (this.directConnect) {
      this.logger.info(this.directConnect, 'roon: connecting directly');
      this.roon.ws_connect({
        host: this.directConnect.host,
        port: this.directConnect.port,
        onclose: () => {
          this.logger.warn('roon: connection closed');
          this.scheduleReconnect();
        },
      });
    } else {
      this.logger.info('roon: starting discovery');
      this.roon.start_discovery();
    }
  }

  /**
   * Direct connect has no built-in retry (unlike SOOD discovery, which
   * periodically re-scans) — if the Core restarts, the websocket just
   * closes and nothing reconnects on its own. Retry with capped
   * exponential backoff so the extension recovers without a manual restart.
   */
  private scheduleReconnect(): void {
    if (this.stopped || !this.directConnect) return;
    const delay = computeReconnectDelayMs(this.reconnectAttempt);
    this.reconnectAttempt += 1;
    this.logger.info({ delayMs: delay }, 'roon: scheduling reconnect');
    this.reconnectTimer = setTimeout(() => {
      if (this.stopped) return;
      this.connect();
    }, delay);
  }

  disconnect(): void {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.roon.stop_discovery();
  }
}
