import * as cheerio from 'cheerio';
import { z } from 'zod';
import { SchemaDrift } from './errors.js';
import type { BandcampAlbum, BandcampTrack } from '../core/types.js';

/**
 * Parser for the `data-tralbum` JSON embedded in every album/track page.
 * Observed structure (2026-07): see docs/protocol-notes.md. The schema is
 * deliberately minimal — we validate only the fields we consume, so
 * additions on Bandcamp's side don't break us, while removals fail loudly.
 */

const TrackInfoSchema = z.object({
  // null for unreleased preorder tracks
  id: z.number().nullable(),
  title: z.string(),
  artist: z.string().nullable(),
  track_num: z.number().nullable(),
  duration: z.number().nullable(),
  // file is null (or absent) when the track is not streamable for us:
  // play-capped, artist disabled streaming, or preorder.
  file: z.record(z.string(), z.string()).nullable().optional(),
  streaming: z.number().nullable().optional(),
  is_capped: z.boolean().nullable().optional(),
  title_link: z.string().nullable().optional(),
});

const PlayCapDataSchema = z.object({
  streaming_limits_enabled: z.boolean(),
  streaming_limit: z.number(),
});

const TralbumSchema = z.object({
  artist: z.string().nullable(),
  item_type: z.string(), // "album" | "track"
  id: z.number(),
  art_id: z.number().nullable().optional(),
  url: z.string(),
  is_purchased: z.boolean().nullable().optional(),
  // Bandcamp's free-streaming-limit setting for this release (per
  // https://get.bandcamp.help — default 3, artist-configurable, or
  // disabled entirely). The limit is PER TRACK, not a shared album-wide
  // budget: `trackinfo[].is_capped` reflects whether THAT track has already
  // hit it for this requester. Once purchased, streaming is unlimited.
  play_cap_data: PlayCapDataSchema.nullable().optional(),
  trackinfo: z.array(TrackInfoSchema),
  current: z.object({
    title: z.string(),
    art_id: z.number().nullable().optional(),
  }),
});

export type Tralbum = z.infer<typeof TralbumSchema>;

/** Extract and validate the raw tralbum blob from an album/track page. */
export function parseTralbumHtml(html: string): Tralbum {
  const $ = cheerio.load(html);
  const attr = $('script[data-tralbum]').attr('data-tralbum');
  if (!attr) {
    throw new SchemaDrift('no script[data-tralbum] element found on page');
  }
  let raw: unknown;
  try {
    raw = JSON.parse(attr);
  } catch (err) {
    throw new SchemaDrift('data-tralbum attribute is not valid JSON', { cause: err });
  }
  const parsed = TralbumSchema.safeParse(raw);
  if (!parsed.success) {
    throw new SchemaDrift(`tralbum JSON failed validation: ${parsed.error.message}`);
  }
  return parsed.data;
}

/** Map a validated tralbum to our domain model. */
export function tralbumToAlbum(t: Tralbum): BandcampAlbum {
  const albumArtist = t.artist ?? 'Unknown artist';
  const artId = t.art_id ?? t.current.art_id ?? undefined;
  const tracks: BandcampTrack[] = t.trackinfo.map((ti, i) => {
    const streamUrl = ti.file?.['mp3-128'];
    return {
      title: ti.title,
      artist: ti.artist ?? albumArtist,
      album: t.current.title,
      trackNum: ti.track_num ?? i + 1,
      durationSec: ti.duration ?? 0,
      pageUrl: t.url,
      streamable: Boolean(streamUrl && ti.streaming !== 0 && !ti.is_capped),
      ...(artId !== undefined ? { artId } : {}),
      ...(streamUrl !== undefined ? { streamUrl } : {}),
    };
  });
  const streamingLimit =
    t.play_cap_data?.streaming_limits_enabled && !t.is_purchased ? t.play_cap_data.streaming_limit : undefined;
  return {
    title: t.current.title,
    artist: albumArtist,
    pageUrl: t.url,
    tracks,
    ...(artId !== undefined ? { artId } : {}),
    ...(streamingLimit !== undefined ? { streamingLimit } : {}),
  };
}

/** Artwork URL for a Bandcamp art id. Size 10 ≈ 1200px, 5 ≈ 700px, 3 ≈ 100px. */
export function artUrl(artId: number, size: 5 | 10 | 3 = 5): string {
  return `https://f4.bcbits.com/img/a${artId}_${size}.jpg`;
}
