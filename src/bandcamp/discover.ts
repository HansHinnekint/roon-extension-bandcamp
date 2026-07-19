import * as cheerio from 'cheerio';
import { z } from 'zod';
import { bandcampFetch, fetchPage } from './client.js';
import { SchemaDrift } from './errors.js';

/**
 * Bandcamp's Discover feed (bandcamp.com/discover) and the "you may also
 * like" recommendations embedded on album/track pages.
 * Verified live (2026-07-19): see docs/protocol-notes.md.
 */

const CategorySchema = z.object({ id: z.number(), label: z.string(), slug: z.string() });
const GenreSchema = z.object({ id: z.number(), label: z.string(), slug: z.string() });
const SubgenreSchema = z.object({
  id: z.number(),
  label: z.string(),
  slug: z.string(),
  parentSlug: z.string(),
});
const SliceSchema = z.object({ id: z.number(), label: z.string(), slug: z.string() });
const LocationSchema = z.object({ id: z.number(), label: z.string(), slug: z.string() });
const TimeSchema = z.object({ id: z.number(), label: z.string(), slug: z.string() });

const DiscoverFiltersSchema = z.object({
  categories: z.array(CategorySchema),
  genres: z.array(GenreSchema),
  subgenres: z.array(SubgenreSchema),
  customTags: z.array(z.unknown()),
  slices: z.array(SliceSchema),
  locations: z.array(LocationSchema),
  times: z.array(TimeSchema),
});

export type DiscoverFilters = z.infer<typeof DiscoverFiltersSchema>;

const DiscoverAppBlobSchema = z.object({
  appData: z.object({
    initialState: DiscoverFiltersSchema,
  }),
});

/**
 * Fetch the genre/subgenre/category/location/time-window options the
 * Discover page itself offers, straight from its embedded state — these
 * ids/slugs are what `discoverBandcamp` expects, and they drift over time
 * (Bandcamp adds genres/locations), so they're scraped rather than hardcoded.
 */
export async function fetchDiscoverFilters(): Promise<DiscoverFilters> {
  const html = await fetchPage('https://bandcamp.com/discover');
  const $ = cheerio.load(html);
  const attr = $('#DiscoverApp').attr('data-blob');
  if (!attr) {
    throw new SchemaDrift('no #DiscoverApp element found on /discover page');
  }
  let raw: unknown;
  try {
    raw = JSON.parse(attr);
  } catch (err) {
    throw new SchemaDrift('#DiscoverApp data-blob is not valid JSON', { cause: err });
  }
  const parsed = DiscoverAppBlobSchema.safeParse(raw);
  if (!parsed.success) {
    throw new SchemaDrift(`discover filters blob failed validation: ${parsed.error.message}`);
  }
  return parsed.data.appData.initialState;
}

const DiscoverItemSchema = z.object({
  item_id: z.number(),
  item_type: z.string(), // "a" (album) observed
  title: z.string(),
  item_url: z.string(),
  band_id: z.number().nullable().optional(),
  album_artist: z.string().nullable().optional(),
  band_name: z.string(),
  band_url: z.string(),
  band_genre_id: z.number().nullable().optional(),
  band_location: z.string().nullable().optional(),
  primary_image: z
    .object({ image_id: z.number(), is_art: z.boolean() })
    .nullable()
    .optional(),
  price: z
    .object({ amount: z.number(), currency: z.string(), is_money: z.boolean() })
    .nullable()
    .optional(),
  release_date: z.string().nullable().optional(),
  track_count: z.number().nullable().optional(),
  duration: z.number().nullable().optional(),
});

export type DiscoverItem = z.infer<typeof DiscoverItemSchema>;

const DiscoverResponseSchema = z.object({
  results: z.array(DiscoverItemSchema),
  result_count: z.number(),
  batch_result_count: z.number(),
  // null when the query matches zero results (verified live 2026-07-19,
  // e.g. an unmatched free-text tag) — otherwise an opaque pagination token.
  cursor: z.string().nullable(),
});

/**
 * Normalize free-text tag input (genre, label name, arbitrary Bandcamp tag —
 * e.g. "Gondwana Records") into the slug form `tag_norm_names` requires.
 * Verified live (2026-07-19): the endpoint silently returns zero results for
 * anything not already lowercase/hyphenated — no error, no fuzzy matching —
 * so unslugified input fails silently rather than throwing.
 */
export function slugifyTag(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export interface DiscoverQuery {
  /** Genre/subgenre/custom-tag slugs, e.g. ["electronic"]. Empty = all.
   *  Multiple tags AND together (verified live: genre + label tag combined
   *  narrows results to that label's releases within that genre). */
  tags?: string[];
  /** From DiscoverFilters.categories; 0 = all categories (default). */
  categoryId?: number;
  /** From DiscoverFilters.locations; 0 = anywhere (default). */
  locationId?: number;
  /** From DiscoverFilters.slices: "top" (best-selling), "new" (new arrivals), "rand" (surprise me). */
  slice?: 'top' | 'new' | 'rand';
  /** From DiscoverFilters.times; omit/null = no time restriction. */
  timeFacetId?: number | null;
  /** Opaque pagination cursor from a previous page; '*' (default) starts at page 1. */
  cursor?: string;
  size?: number;
}

export interface DiscoverPage {
  items: DiscoverItem[];
  /** Null when this query matched zero results — there is no next page. */
  cursor: string | null;
  hasMore: boolean;
}

/** Browse the Discover feed (genre/tag/location/sort), Bandcamp's main non-search discovery surface. */
export async function discoverBandcamp(query: DiscoverQuery = {}): Promise<DiscoverPage> {
  const size = query.size ?? 20;
  const res = await bandcampFetch('https://bandcamp.com/api/discover/1/discover_web', {
    method: 'POST',
    contentType: 'application/json',
    body: JSON.stringify({
      category_id: query.categoryId ?? 0,
      tag_norm_names: query.tags ?? [],
      geoname_id: query.locationId ?? 0,
      slice: query.slice ?? 'top',
      time_facet_id: query.timeFacetId ?? null,
      cursor: query.cursor ?? '*',
      size,
      include_result_types: ['a'],
      followed_bands: false,
    }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching discover feed`);
  const raw = await res.json();
  const parsed = DiscoverResponseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new SchemaDrift(`discover_web response failed validation: ${parsed.error.message}`);
  }
  return {
    items: parsed.data.results,
    cursor: parsed.data.cursor,
    // discover_web has no explicit "more available" flag (see docs/protocol-notes.md) —
    // a full batch is the only signal that another page might exist; a null
    // cursor (zero-result query) always means no more.
    hasMore: parsed.data.cursor !== null && parsed.data.results.length >= size,
  };
}

export interface RecommendedRelease {
  albumId: number;
  title: string;
  artist: string;
  pageUrl: string;
  artUrl?: string;
}

/**
 * "If you like X, you may also like" — server-rendered into every
 * album/track page, no separate API call. Some pages simply omit the
 * container (e.g. very small/obscure catalogs) — that's normal, not drift.
 */
export function parseRecommendationsHtml(html: string): RecommendedRelease[] {
  const $ = cheerio.load(html);
  const container = $('#recommendations_container');
  if (container.length === 0) return [];

  const items: RecommendedRelease[] = [];
  container.find('li.recommended-album').each((_, el) => {
    const li = $(el);
    const albumId = li.attr('data-albumid');
    const title = li.attr('data-albumtitle');
    const artist = li.attr('data-artist');
    const href = li.find('a.album-link').first().attr('href');
    if (!albumId || !title || !artist || !href) {
      throw new SchemaDrift('recommended-album element missing expected data attributes');
    }
    const art = li.find('img.album-art').first().attr('src');
    items.push({
      albumId: Number(albumId),
      title,
      artist,
      pageUrl: href.split('?')[0] ?? href,
      ...(art ? { artUrl: art } : {}),
    });
  });
  return items;
}
