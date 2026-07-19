/** Shared domain types. */

export interface BandcampTrack {
  title: string;
  artist: string;
  album: string;
  trackNum: number;
  durationSec: number;
  /** Page URL of the album/track — the stable identifier we persist. */
  pageUrl: string;
  /** Bandcamp art id, convertible to artwork URLs. */
  artId?: number;
  /** Signed stream URL — ephemeral, resolved lazily at play time, never persisted. */
  streamUrl?: string;
  streamable: boolean;
}

export interface BandcampAlbum {
  title: string;
  artist: string;
  pageUrl: string;
  artId?: number;
  tracks: BandcampTrack[];
}

export interface QueueItem {
  track: Omit<BandcampTrack, 'streamUrl'>;
}
