import { z } from 'zod';
import { bandcampFetch } from './client.js';
import { SchemaDrift } from './errors.js';

/**
 * Bandcamp's autocomplete search — used for the browse-menu search input.
 * Verified live (2026-07-19): POST bcsearch_public_api/1/autocomplete_elastic
 * with { search_text, search_filter, full_page, fan_id }. `search_filter: "a"`
 * scopes to albums; omit/adjust to broaden to tracks/artists/labels.
 */

const SearchResultSchema = z.object({
  type: z.string(), // "a" (album) | "t" (track) | "b" (band/label) | ...
  id: z.number(),
  art_id: z.number().nullable().optional(),
  name: z.string(),
  band_id: z.number().nullable().optional(),
  band_name: z.string().nullable().optional(),
  item_url_path: z.string(),
});

export type SearchResult = z.infer<typeof SearchResultSchema>;

const AutocompleteResponseSchema = z.object({
  auto: z.object({
    results: z.array(SearchResultSchema),
  }),
});

export async function searchBandcamp(
  query: string,
  filter: 'a' | 't' | 'b' | undefined = undefined,
): Promise<SearchResult[]> {
  const res = await bandcampFetch('https://bandcamp.com/api/bcsearch_public_api/1/autocomplete_elastic', {
    method: 'POST',
    contentType: 'application/json',
    body: JSON.stringify({
      search_text: query,
      search_filter: filter ?? '',
      full_page: false,
      fan_id: null,
    }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} searching Bandcamp`);
  const raw = await res.json();
  const parsed = AutocompleteResponseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new SchemaDrift(`autocomplete response failed validation: ${parsed.error.message}`);
  }
  return parsed.data.auto.results;
}

/** True if the string looks like a bandcamp.com / *.bandcamp.com URL. */
export function isBandcampUrl(input: string): boolean {
  try {
    const u = new URL(input);
    return u.hostname === 'bandcamp.com' || u.hostname.endsWith('.bandcamp.com');
  } catch {
    return false;
  }
}
