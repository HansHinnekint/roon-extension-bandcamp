import type { Queue } from '../core/queue.js';
import type { QueueItem } from '../core/types.js';
import { fetchPage } from '../bandcamp/client.js';
import { parseTralbumHtml, tralbumToAlbum } from '../bandcamp/tralbum.js';
import { stripId3, type RelayTrack, type RelayTrackSource } from './relay.js';
import type { Logger } from '../core/logger.js';

/**
 * Bridges the extension's queue (src/core/queue.ts) to the audio relay
 * (RelayTrackSource): resolves a fresh signed stream URL per track (they
 * expire — see docs/protocol-notes.md), fetches and ID3-strips the audio,
 * and caches a few recent tracks so re-reading the current track (e.g. a
 * second probing connection from Roon) doesn't re-fetch from Bandcamp.
 */
export class BandcampPlaybackSource implements RelayTrackSource {
  private readonly cache = new Map<string, Buffer>();
  private readonly maxCacheEntries = 3;

  constructor(
    private readonly queue: Queue,
    private readonly logger: Logger,
  ) {}

  async currentTrack(): Promise<RelayTrack | null> {
    const item = this.queue.current();
    if (!item) return null;
    const audio = await this.getAudio(item);
    if (!audio) return null;
    return { title: item.track.title, artist: item.track.artist, audio };
  }

  advance(): boolean {
    const next = this.queue.advance();
    if (next) void this.getAudio(next).catch(() => {}); // prefetch, best-effort
    return next !== undefined;
  }

  /**
   * Manual skip (Next button). Unlike advance() above — which the relay
   * calls on natural end-of-track and only needs to *start* a background
   * prefetch for what's coming — a manual skip needs the new track's audio
   * ready as soon as the relay's stream loop asks for it, or the listener
   * hears nothing for however long the ~11 MB download takes. Awaiting the
   * fetch here means that wait happens once, up front, instead of the
   * relay's hot path blocking on it after already having interrupted
   * playback.
   */
  async skipToNext(): Promise<boolean> {
    const next = this.queue.advance();
    if (next) await this.getAudio(next).catch(() => null);
    return next !== undefined;
  }

  async skipToPrevious(): Promise<boolean> {
    const prev = this.queue.previous();
    if (prev) await this.getAudio(prev).catch(() => null);
    return prev !== undefined;
  }

  private cacheKey(item: QueueItem): string {
    return `${item.track.pageUrl}#${item.track.trackNum}`;
  }

  private async getAudio(item: QueueItem): Promise<Buffer | null> {
    const key = this.cacheKey(item);
    const cached = this.cache.get(key);
    if (cached) return cached;

    const streamUrl = await this.resolveFreshStreamUrl(item.track);
    if (!streamUrl) {
      this.logger.warn({ title: item.track.title }, 'playback: track not streamable, skipping');
      return null;
    }
    const res = await fetch(streamUrl);
    if (!res.ok) {
      this.logger.warn(
        { title: item.track.title, status: res.status },
        'playback: stream fetch failed, skipping',
      );
      return null;
    }
    const audio = stripId3(Buffer.from(await res.arrayBuffer()));
    this.cache.set(key, audio);
    if (this.cache.size > this.maxCacheEntries) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    return audio;
  }

  private async resolveFreshStreamUrl(
    track: QueueItem['track'],
  ): Promise<string | undefined> {
    const html = await fetchPage(track.pageUrl);
    const album = tralbumToAlbum(parseTralbumHtml(html));
    return album.tracks.find((t) => t.trackNum === track.trackNum)?.streamUrl;
  }
}
