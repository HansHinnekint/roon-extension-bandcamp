import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import RoonApi, { type RoonCore } from 'node-roon-api';
import RoonApiTransport from 'node-roon-api-transport';
import RoonApiBrowse from 'node-roon-api-browse';
import RoonApiStatus from 'node-roon-api-status';
import { configDir } from '../core/config.js';
import type { Logger } from '../core/logger.js';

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
export class RoonConnection {
  readonly roon: RoonApi;
  readonly status: RoonApiStatus;
  private readonly logger: Logger;
  private readonly directConnect: PairingOptions['directConnect'];

  constructor(opts: PairingOptions) {
    this.logger = opts.logger;
    this.directConnect = opts.directConnect;
    const stateFile = join(configDir(), 'roonstate.json');

    this.roon = new RoonApi({
      extension_id: 'eu.hinnekint.bandcamp',
      display_name: 'Bandcamp',
      display_version: '0.1.0',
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
        onclose: () => this.logger.warn('roon: connection closed'),
      });
    } else {
      this.logger.info('roon: starting discovery');
      this.roon.start_discovery();
    }
  }

  disconnect(): void {
    this.roon.stop_discovery();
  }
}
