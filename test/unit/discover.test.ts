import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const FIXTURES = join(process.cwd(), 'test', 'fixtures');
function load(name: string): string {
  return readFileSync(join(FIXTURES, name), 'utf8');
}

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

function mockFetchOnce(body: string) {
  globalThis.fetch = vi.fn(async () => new Response(body, { status: 200 })) as unknown as typeof fetch;
}

describe('slugifyTag', () => {
  it('normalizes free-text tag/label input to Bandcamp slug form', async () => {
    const { slugifyTag } = await import('../../src/bandcamp/discover.js');
    expect(slugifyTag('Gondwana Records')).toBe('gondwana-records');
    expect(slugifyTag('gondwana')).toBe('gondwana');
    expect(slugifyTag('  Hip-Hop/Rap  ')).toBe('hip-hop-rap');
    expect(slugifyTag('R&B/Soul')).toBe('r-b-soul');
  });
});

describe('discoverBandcamp', () => {
  it('parses a real discover_web response', async () => {
    mockFetchOnce(load('discover-web-response.json'));
    const { discoverBandcamp } = await import('../../src/bandcamp/discover.js');
    const page = await discoverBandcamp({ tags: ['electronic'], size: 5 });

    expect(page.items.length).toBe(5);
    expect(page.items[0]!.title).toBe('streetcat');
    expect(page.items[0]!.band_name).toBe('FLAVOR FOLEY');
    expect(page.cursor).toBeTypeOf('string');
    expect(page.hasMore).toBe(true); // batch filled the requested size
  });

  it('handles a zero-result query (unmatched tag) without throwing', async () => {
    // verified live 2026-07-19: an unmatched tag_norm_names entry returns
    // cursor: null, not an opaque token — a real response shape, not drift.
    mockFetchOnce(
      JSON.stringify({
        results: [],
        result_count: 0,
        batch_result_count: 0,
        discover_spec_id: 1,
        is_following_discover_spec: null,
        cursor: null,
      }),
    );
    const { discoverBandcamp } = await import('../../src/bandcamp/discover.js');
    const page = await discoverBandcamp({ tags: ['cyclical-dreams'] });

    expect(page.items).toEqual([]);
    expect(page.cursor).toBeNull();
    expect(page.hasMore).toBe(false);
  });

  it('throws SchemaDrift on an unexpected response shape', async () => {
    mockFetchOnce(JSON.stringify({ nope: true }));
    const { discoverBandcamp } = await import('../../src/bandcamp/discover.js');
    const { SchemaDrift } = await import('../../src/bandcamp/errors.js');
    await expect(discoverBandcamp()).rejects.toThrow(SchemaDrift);
  });
});

describe('fetchDiscoverFilters', () => {
  it('parses the embedded #DiscoverApp data-blob', async () => {
    mockFetchOnce(load('discover-page.html'));
    const { fetchDiscoverFilters } = await import('../../src/bandcamp/discover.js');
    const filters = await fetchDiscoverFilters();

    expect(filters.genres.length).toBeGreaterThan(0);
    expect(filters.genres.some((g) => g.slug === 'electronic')).toBe(true);
    expect(filters.slices.map((s) => s.slug)).toEqual(['top', 'new', 'rand']);
    expect(filters.locations[0]!.slug).toBe('0');
  });

  it('throws SchemaDrift when the page has no #DiscoverApp element', async () => {
    mockFetchOnce('<html><body>nothing</body></html>');
    const { fetchDiscoverFilters } = await import('../../src/bandcamp/discover.js');
    const { SchemaDrift } = await import('../../src/bandcamp/errors.js');
    await expect(fetchDiscoverFilters()).rejects.toThrow(SchemaDrift);
  });
});

describe('parseRecommendationsHtml', () => {
  it('parses the "you may also like" section of a real album page', async () => {
    const html = load('album-with-recommendations.html');
    const { parseRecommendationsHtml } = await import('../../src/bandcamp/discover.js');
    const recs = parseRecommendationsHtml(html);

    expect(recs.length).toBeGreaterThan(0);
    expect(recs[0]!.title).toBeTypeOf('string');
    expect(recs[0]!.artist).toBeTypeOf('string');
    expect(recs[0]!.pageUrl).toMatch(/^https:\/\//);
  });

  it('returns an empty array when the page has no recommendations container', async () => {
    const { parseRecommendationsHtml } = await import('../../src/bandcamp/discover.js');
    expect(parseRecommendationsHtml('<html><body>no recs here</body></html>')).toEqual([]);
  });

  it('throws SchemaDrift when a recommended-album element is missing expected attributes', async () => {
    const { parseRecommendationsHtml } = await import('../../src/bandcamp/discover.js');
    const { SchemaDrift } = await import('../../src/bandcamp/errors.js');
    const html = `<html><body><div id="recommendations_container">
      <ul><li class="recommended-album" data-albumid="1"></li></ul>
    </div></body></html>`;
    expect(() => parseRecommendationsHtml(html)).toThrow(SchemaDrift);
  });
});
