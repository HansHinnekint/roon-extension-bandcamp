import type { RoonCore } from 'node-roon-api';
import type RoonApiTransportT from 'node-roon-api-transport';
import type { RoonZone } from 'node-roon-api-transport';
import type RoonApiBrowseT from 'node-roon-api-browse';
import type { Logger } from '../core/logger.js';

/**
 * Zone listing/control + the mechanism that actually starts playback:
 * selecting the pre-registered "Bandcamp" Live Radio station via the browse
 * API with a target zone. See docs/protocol-notes.md — there is no direct
 * play-URL call in the Roon API; this is the only working path.
 */
export class RoonTransport {
  private readonly transport: RoonApiTransportT;
  private readonly browse: RoonApiBrowseT;
  private readonly logger: Logger;

  constructor(core: RoonCore, logger: Logger) {
    this.transport = core.services.RoonApiTransport as RoonApiTransportT;
    this.browse = core.services.RoonApiBrowse as RoonApiBrowseT;
    this.logger = logger;
  }

  listZones(): Promise<RoonZone[]> {
    return new Promise((resolve, reject) => {
      this.transport.get_zones((err, body) => (err ? reject(new Error(err)) : resolve(body.zones)));
    });
  }

  async findZoneByName(name: string): Promise<RoonZone | undefined> {
    const zones = await this.listZones();
    return zones.find((z) => z.display_name === name);
  }

  subscribeZones(onChange: (zone: RoonZone) => void): void {
    this.transport.subscribe_zones((response, msg) => {
      if (response !== 'Changed') return;
      const changed = (msg as { zones_changed?: RoonZone[] }).zones_changed ?? [];
      for (const z of changed) onChange(z);
    });
  }

  control(zoneId: string, action: 'play' | 'pause' | 'playpause' | 'stop' | 'previous' | 'next'): Promise<void> {
    return new Promise((resolve, reject) => {
      this.transport.control(zoneId, action, (err) => (err ? reject(new Error(err)) : resolve()));
    });
  }

  private browseOnce(opts: Parameters<RoonApiBrowseT['browse']>[0]) {
    return new Promise<import('node-roon-api-browse').BrowseResult>((resolve, reject) => {
      this.browse.browse(opts, (err, body) => (err ? reject(new Error(String(err))) : resolve(body)));
    });
  }

  private loadOnce(hierarchy: string) {
    return new Promise<import('node-roon-api-browse').LoadResult>((resolve, reject) => {
      this.browse.load({ hierarchy, count: 100 }, (err, body) =>
        err ? reject(new Error(String(err))) : resolve(body),
      );
    });
  }

  /**
   * Start (or restart) playback of the pre-registered Live Radio station on
   * a zone. The user must have added the relay's URL as a station named
   * `stationName` in Roon beforehand (one-time manual step).
   */
  async playStation(stationName: string, zoneId: string): Promise<void> {
    await this.browseOnce({ hierarchy: 'internet_radio', pop_all: true });
    const list = await this.loadOnce('internet_radio');
    const station = list.items.find((i) => i.title === stationName);
    if (!station?.item_key) {
      throw new Error(
        `Live Radio station "${stationName}" not found — add it once in Roon: ` +
          'Browse > Live Radio > Add station.',
      );
    }
    this.logger.info({ stationName, zoneId }, 'roon: starting station playback');
    const result = await this.browseOnce({
      hierarchy: 'internet_radio',
      item_key: station.item_key,
      zone_or_output_id: zoneId,
    });
    if (result.action === 'message' && result.is_error) {
      throw new Error(`playStation failed: ${result.message}`);
    }
  }
}
