import * as cheerio from 'cheerio';
import { z } from 'zod';
import { fetchPage, bandcampFetch } from './client.js';
import { SchemaDrift } from './errors.js';

/**
 * Fan collection ("My Collection" / wishlist) fetch + pagination.
 *
 * The fan page (bandcamp.com/{username}) embeds the first `batch_size`
 * (observed: 20) items per collection in `data-blob`. Older items are
 * fetched via POST /api/fancollection/1/collection_items using an opaque
 * `last_token` cursor (format observed: "<unix_ts>:<item_id>:<type>::" —
 * treat as opaque, never parse it). See docs/protocol-notes.md.
 */

const CollectionItemSchema = z.object({
  item_id: z.number(),
  // "album" for full releases; "package" (merch bundles incl. physical) can
  // also carry a playable tralbum via tralbum_id/tralbum_type.
  item_type: z.string(),
  tralbum_id: z.number(),
  tralbum_type: z.string(), // "a" (album) | "t" (track)
  item_title: z.string(),
  item_url: z.string(),
  item_art_id: z.number().nullable().optional(),
  band_name: z.string(),
  band_url: z.string().optional(),
  num_streamable_tracks: z.number().nullable().optional(),
  is_preorder: z.boolean().nullable().optional(),
  purchased: z.string().nullable().optional(),
});

export type CollectionItem = z.infer<typeof CollectionItemSchema>;

const CollectionDataSchema = z.object({
  item_count: z.number(),
  batch_size: z.number(),
  last_token: z.string(),
  sequence: z.array(z.string()),
  // Wishlist's first-page items arrive here instead of `sequence` (verified
  // live 2026-07-19: collection_data uses `sequence`, wishlist_data uses
  // `pending_sequence` for the same purpose — an undocumented asymmetry).
  pending_sequence: z.array(z.string()).optional(),
});

const FanDataSchema = z.object({
  fan_id: z.number(),
  username: z.string(),
});

const FanPageBlobSchema = z.object({
  fan_data: FanDataSchema,
  collection_data: CollectionDataSchema,
  wishlist_data: CollectionDataSchema,
  item_cache: z.object({
    collection: z.record(z.string(), CollectionItemSchema),
    wishlist: z.record(z.string(), CollectionItemSchema),
  }),
});

export interface FanCollectionPage {
  fanId: number;
  username: string;
  collection: { itemCount: number; items: CollectionItem[]; lastToken: string; hasMore: boolean };
  wishlist: { itemCount: number; items: CollectionItem[]; lastToken: string; hasMore: boolean };
}

function decodeDataBlob(html: string): unknown {
  const $ = cheerio.load(html);
  const attr = $('#pagedata').attr('data-blob') ?? $('[data-blob]').first().attr('data-blob');
  if (!attr) throw new SchemaDrift('no data-blob element found on fan page');
  try {
    return JSON.parse(attr);
  } catch (err) {
    throw new SchemaDrift('data-blob attribute is not valid JSON', { cause: err });
  }
}

function orderBySequence(
  cache: Record<string, CollectionItem>,
  sequence: string[],
): CollectionItem[] {
  return sequence.map((key) => cache[key]).filter((v): v is CollectionItem => v !== undefined);
}

/** Fetch the fan page and return the first batch of collection + wishlist. */
export async function fetchFanCollectionPage(
  username: string,
  identityCookie?: string,
): Promise<FanCollectionPage> {
  const html = await fetchPage(
    `https://bandcamp.com/${username}`,
    identityCookie !== undefined ? { identityCookie } : {},
  );
  const raw = decodeDataBlob(html);
  const parsed = FanPageBlobSchema.safeParse(raw);
  if (!parsed.success) {
    throw new SchemaDrift(`fan page data-blob failed validation: ${parsed.error.message}`);
  }
  const { fan_data, collection_data, wishlist_data, item_cache } = parsed.data;
  return {
    fanId: fan_data.fan_id,
    username: fan_data.username,
    collection: {
      itemCount: collection_data.item_count,
      items: orderBySequence(item_cache.collection, collection_data.sequence),
      lastToken: collection_data.last_token,
      hasMore: collection_data.sequence.length < collection_data.item_count,
    },
    wishlist: {
      itemCount: wishlist_data.item_count,
      items: orderBySequence(
        item_cache.wishlist,
        wishlist_data.sequence.length > 0 ? wishlist_data.sequence : (wishlist_data.pending_sequence ?? []),
      ),
      lastToken: wishlist_data.last_token,
      hasMore:
        (wishlist_data.sequence.length > 0
          ? wishlist_data.sequence.length
          : (wishlist_data.pending_sequence?.length ?? 0)) < wishlist_data.item_count,
    },
  };
}

const CollectionItemsResponseSchema = z.object({
  items: z.array(CollectionItemSchema),
  more_available: z.boolean(),
  last_token: z.string(),
});

export interface CollectionItemsPage {
  items: CollectionItem[];
  hasMore: boolean;
  lastToken: string;
}

/**
 * Fetch the next page of a fan's collection or wishlist.
 * `kind` selects the endpoint variant; `olderThanToken` is the opaque
 * cursor from the previous page (or the fan page's initial embed).
 */
export async function fetchCollectionItemsPage(
  fanId: number,
  olderThanToken: string,
  kind: 'collection' | 'wishlist' = 'collection',
  count = 20,
  identityCookie?: string,
): Promise<CollectionItemsPage> {
  const endpoint =
    kind === 'collection'
      ? 'https://bandcamp.com/api/fancollection/1/collection_items'
      : 'https://bandcamp.com/api/fancollection/1/wishlist_items';
  const res = await bandcampFetch(endpoint, {
    method: 'POST',
    contentType: 'application/json',
    body: JSON.stringify({ fan_id: fanId, older_than_token: olderThanToken, count }),
    ...(identityCookie !== undefined ? { identityCookie } : {}),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${kind}_items`);
  const raw = await res.json();
  const parsed = CollectionItemsResponseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new SchemaDrift(`${kind}_items response failed validation: ${parsed.error.message}`);
  }
  return {
    items: parsed.data.items,
    hasMore: parsed.data.more_available,
    lastToken: parsed.data.last_token,
  };
}

/** Fetch a fan's entire collection (or wishlist), paginating until exhausted. */
export async function fetchFullCollection(
  username: string,
  kind: 'collection' | 'wishlist' = 'collection',
  identityCookie?: string,
): Promise<CollectionItem[]> {
  const page = await fetchFanCollectionPage(username, identityCookie);
  const first = kind === 'collection' ? page.collection : page.wishlist;
  const items = [...first.items];
  let hasMore = first.hasMore;
  let lastToken = first.lastToken;
  while (hasMore) {
    const next = await fetchCollectionItemsPage(
      page.fanId,
      lastToken,
      kind,
      20,
      identityCookie,
    );
    items.push(...next.items);
    hasMore = next.hasMore;
    lastToken = next.lastToken;
  }
  return items;
}
