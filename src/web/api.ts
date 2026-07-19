import type { Queue } from '../core/queue.js';
import type { RoonTransport } from '../roon/transport.js';
import type { BandcampPlaybackSource } from '../roon/playback-source.js';
import { fetchFullCollection, type CollectionItem } from '../bandcamp/collection.js';
import { searchBandcamp, isBandcampUrl } from '../bandcamp/search.js';
import { fetchPage } from '../bandcamp/client.js';
import { parseTralbumHtml, tralbumToAlbum, artUrl } from '../bandcamp/tralbum.js';
import {
  discoverBandcamp,
  fetchDiscoverFilters,
  parseRecommendationsHtml,
  slugifyTag,
  type DiscoverItem,
  type DiscoverQuery,
} from '../bandcamp/discover.js';
import { validateSession } from '../bandcamp/session.js';
import { SessionExpired } from '../bandcamp/errors.js';
import type { Logger } from '../core/logger.js';

/**
 * JSON API consumed by the companion web page (src/web/public/index.html).
 * This exists because Roon's Remote apps cannot host a third-party
 * extension's own browse hierarchy (see docs/protocol-notes.md) — so
 * browsing happens here instead, and playback is triggered via
 * RoonTransport.playStation once the queue is set.
 */
export interface WebApiDeps {
  queue: Queue;
  playbackSource: BandcampPlaybackSource;
  transport: () => RoonTransport | undefined;
  stationName: string;
  defaultZoneId: () => string | undefined;
  /** Remembers the last zone actually used, so a restart can auto-resume
   *  onto the same zone without the user having to pick one again. */
  setDefaultZoneId: (zoneId: string) => void;
  bandcampUsername: () => string | undefined;
  bandcampIdentityCookie: () => string | undefined;
  logger: Logger;
  /** Interrupts whatever the relay is currently streaming so a queue
   *  position change (skip/previous/stop) takes effect immediately. */
  requestSkip: () => void;
  getSettings: () => {
    username: string | undefined;
    hasCookie: boolean;
    defaultZoneId: string | undefined;
    logLevel: string;
    allowUnownedPreviews: boolean;
  };
  updateSettings: (input: {
    username?: string;
    identityCookie?: string;
    defaultZoneId?: string;
    logLevel?: string;
    allowUnownedPreviews?: boolean;
  }) => void;
}

export interface ApiResponse {
  status: number;
  body: unknown;
}

function ok(body: unknown): ApiResponse {
  return { status: 200, body };
}
function badRequest(message: string): ApiResponse {
  return { status: 400, body: { error: message } };
}
function serverError(message: string): ApiResponse {
  return { status: 500, body: { error: message } };
}

export class WebApi {
  constructor(private readonly deps: WebApiDeps) {}

  /** Authenticate as the fan whenever we have a cookie: is_capped/is_purchased
   *  are computed per-requester, so fetching anonymously (while every other
   *  Bandcamp call in the app authenticates) can show a stricter capped
   *  state than the fan's own account actually has. */
  private async fetchAlbum(url: string) {
    const identityCookie = this.deps.bandcampIdentityCookie();
    const html = await fetchPage(url, identityCookie !== undefined ? { identityCookie } : {});
    return tralbumToAlbum(parseTralbumHtml(html));
  }

  async zones(): Promise<ApiResponse> {
    const transport = this.deps.transport();
    if (!transport) return serverError('not paired with a Roon Core yet');
    const zones = await transport.listZones();
    return ok(zones.map((z) => ({ id: z.zone_id, name: z.display_name, state: z.state })));
  }

  async collection(): Promise<ApiResponse> {
    const username = this.deps.bandcampUsername();
    if (!username) return badRequest('no Bandcamp username configured yet');
    const items = await fetchFullCollection(username, 'collection', this.deps.bandcampIdentityCookie());
    return ok({ itemCount: items.length, items: items.map(toApiItem) });
  }

  async wishlist(): Promise<ApiResponse> {
    const username = this.deps.bandcampUsername();
    if (!username) return badRequest('no Bandcamp username configured yet');
    const items = await fetchFullCollection(username, 'wishlist', this.deps.bandcampIdentityCookie());
    return ok({ itemCount: items.length, items: items.map(toApiItem) });
  }

  async search(query: string | undefined): Promise<ApiResponse> {
    if (!query || !query.trim()) return badRequest('missing query');
    const results = await searchBandcamp(query, 'a');
    return ok(
      results.map((r) => ({
        title: r.name,
        artist: r.band_name,
        url: r.item_url_path,
        artId: r.art_id ?? undefined,
      })),
    );
  }

  async discover(query: {
    tag?: string | undefined;
    customTag?: string | undefined;
    categoryId?: string | undefined;
    locationId?: string | undefined;
    sort?: string | undefined;
    cursor?: string | undefined;
  }): Promise<ApiResponse> {
    const tags = [
      ...(query.tag ? [query.tag] : []),
      ...(query.customTag?.trim() ? [slugifyTag(query.customTag)] : []),
    ];
    const discoverQuery: DiscoverQuery = {
      tags,
      slice: query.sort === 'new' || query.sort === 'rand' ? query.sort : 'top',
      ...(query.categoryId ? { categoryId: Number(query.categoryId) } : {}),
      ...(query.locationId ? { locationId: Number(query.locationId) } : {}),
      ...(query.cursor ? { cursor: query.cursor } : {}),
    };
    const page = await discoverBandcamp(discoverQuery);
    return ok({
      items: page.items.map(toDiscoverApiItem),
      cursor: page.cursor,
      hasMore: page.hasMore,
    });
  }

  async discoverFilters(): Promise<ApiResponse> {
    const filters = await fetchDiscoverFilters();
    return ok(filters);
  }

  async recommendations(url: string | undefined): Promise<ApiResponse> {
    if (!url || !isBandcampUrl(url)) return badRequest('missing or invalid Bandcamp url');
    const html = await fetchPage(url);
    return ok(parseRecommendationsHtml(html));
  }

  /** Track listing for the "click an album to see it bigger, then choose
   *  play-album or play-from-track" detail view. */
  async albumDetail(url: string | undefined): Promise<ApiResponse> {
    if (!url || !isBandcampUrl(url)) return badRequest('missing or invalid Bandcamp url');
    const album = await this.fetchAlbum(url);
    return ok({
      title: album.title,
      artist: album.artist,
      pageUrl: album.pageUrl,
      artUrl: album.artId !== undefined ? artUrl(album.artId, 5) : undefined,
      tracks: album.tracks.map((t) => ({
        trackNum: t.trackNum,
        title: t.title,
        durationSec: t.durationSec,
        streamable: t.streamable,
      })),
    });
  }

  nowPlaying(): ApiResponse {
    const current = this.deps.queue.current();
    const notStreamable = this.deps.playbackSource.getLastNotStreamable();
    return ok({
      current: current
        ? {
            title: current.track.title,
            artist: current.track.artist,
            album: current.track.album,
            pageUrl: current.track.pageUrl,
          }
        : null,
      hasNext: this.deps.queue.hasNext(),
      hasPrevious: this.deps.queue.hasPrevious(),
      queueLength: this.deps.queue.length,
      notStreamable: notStreamable
        ? { title: notStreamable.title, artist: notStreamable.artist, pageUrl: notStreamable.pageUrl }
        : null,
    });
  }

  async play(input: { url?: string; zoneId?: string; startTrackNum?: number }): Promise<ApiResponse> {
    if (!input.url || !isBandcampUrl(input.url)) return badRequest('missing or invalid Bandcamp url');
    const zoneId = input.zoneId ?? this.deps.defaultZoneId();
    if (!zoneId) return badRequest('no zone specified and no default zone configured');
    const transport = this.deps.transport();
    if (!transport) return serverError('not paired with a Roon Core yet');

    const album = await this.fetchAlbum(input.url);
    // Playing "from" a track means that track and everything after it, in
    // album order — not just that one track — matching how a normal album
    // player's "play from here" behaves.
    const tracksFromStart =
      input.startTrackNum !== undefined
        ? album.tracks.filter((t) => t.trackNum >= input.startTrackNum!)
        : album.tracks;
    const streamableTracks = tracksFromStart.filter((t) => t.streamable);
    if (streamableTracks.length === 0) {
      const limitNote = album.streamingLimit
        ? ` — Bandcamp's free-streaming limit for this release is ${album.streamingLimit} play(s) per track, and these tracks look like they've already hit it`
        : '';
      return badRequest(`no streamable tracks on this album${limitNote}`);
    }

    this.deps.queue.playNow(streamableTracks);
    this.deps.setDefaultZoneId(zoneId);
    // Cuts over a driver connection that's already streaming, the same way
    // skip does — cheap and always safe to call.
    this.deps.requestSkip();
    // Only (re)select the station in Roon when this zone isn't already
    // playing it — checked live against Roon's own zone state, not a flag we
    // track ourselves (a first attempt at that drifted from reality: Roon
    // can stop a zone independently of us, e.g. the user stops it from a
    // Roon Remote, and a stale "still active" flag then silently swallowed
    // Play clicks — the queue/now-playing updated but nothing actually
    // played). Re-selecting an already-active station makes Roon open a
    // second connection to the relay; since the first connection is already
    // the "driver" (see relay.ts), the new one is treated as a disposable
    // one-shot "follower" — but Roon's own playback pointer can end up
    // pinned to that follower instead, so once it streams its one packet
    // and ends, the zone appears to keep playing whatever the ORIGINAL
    // driver has (observed live: clicking Play on a Discover result while
    // something was already playing left the old track playing instead of
    // switching). Exactly the "tried and reverted" failure from the skip
    // path in docs/protocol-notes.md, just reachable from here too. "loading"
    // counts as already-active too — it's the transient state right after we
    // (or Roon) just started this same station.
    const zones = await transport.listZones();
    const zone = zones.find((z) => z.zone_id === zoneId);
    if (!zone || (zone.state !== 'playing' && zone.state !== 'loading')) {
      await transport.playStation(this.deps.stationName, zoneId);
    }
    return ok({ started: true, album: album.title, trackCount: streamableTracks.length });
  }

  async control(action: string): Promise<ApiResponse> {
    const transport = this.deps.transport();
    const zoneId = this.deps.defaultZoneId();
    switch (action) {
      case 'next': {
        // Await the prefetch before interrupting the relay, so the new
        // track's audio is already in hand when the stream loop resumes —
        // otherwise the ~11 MB download happens in the relay's hot path
        // and the listener hears silence for however long that takes.
        //
        // NOTE: re-selecting the station (transport.playStation again) to
        // force Roon onto a fresh connection was tried and reverted — Roon
        // opened new connections without necessarily dropping the old one,
        // and this relay's driver assignment (first-come-stays-driver)
        // treated the new ones as disposable followers, which Roon then
        // appeared to switch to, cutting audio after one packet. A correct
        // "evict the old driver" redesign is needed before retrying this;
        // see docs/protocol-notes.md.
        const advanced = await this.deps.playbackSource.skipToNext();
        this.deps.requestSkip();
        return ok({ advanced });
      }
      case 'previous': {
        const moved = await this.deps.playbackSource.skipToPrevious();
        this.deps.requestSkip();
        return ok({ moved });
      }
      case 'stop': {
        if (transport && zoneId) await transport.control(zoneId, 'stop');
        this.deps.queue.clear();
        this.deps.requestSkip();
        return ok({ stopped: true });
      }
      default:
        return badRequest(`unknown action "${action}"`);
    }
  }

  settings(): ApiResponse {
    return ok(this.deps.getSettings());
  }

  /**
   * Cookie-paste flow (deliberately not username/password — see
   * docs/protocol-notes.md and the conversation that decided this): the
   * cookie is validated against the user's own collection page before
   * being persisted, so a typo or expired paste is caught immediately
   * instead of silently failing on the next collection fetch.
   */
  async updateSettings(input: {
    username?: string;
    identityCookie?: string;
    defaultZoneId?: string;
    logLevel?: string;
    allowUnownedPreviews?: boolean;
  }): Promise<ApiResponse> {
    if (input.identityCookie) {
      const username = input.username ?? this.deps.bandcampUsername();
      if (!username) return badRequest('set a Bandcamp username before pasting a cookie');
      try {
        await validateSession(username, input.identityCookie);
      } catch (err) {
        if (err instanceof SessionExpired) {
          return badRequest(`could not validate that cookie for "${username}": ${err.message}`);
        }
        throw err;
      }
    }
    this.deps.updateSettings(input);
    return ok(this.deps.getSettings());
  }
}

function toApiItem(item: CollectionItem) {
  return {
    title: item.item_title,
    artist: item.band_name,
    url: item.item_url,
    artId: item.item_art_id ?? undefined,
    streamableTracks: item.num_streamable_tracks ?? undefined,
  };
}

function toDiscoverApiItem(item: DiscoverItem) {
  return {
    title: item.title,
    artist: item.album_artist ?? item.band_name,
    url: item.item_url,
    artId: item.primary_image?.image_id,
    location: item.band_location || undefined,
  };
}
