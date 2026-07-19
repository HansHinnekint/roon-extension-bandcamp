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

function mockFetchOnce(body: string, init: Partial<Response> = {}) {
  globalThis.fetch = vi.fn(async () =>
    new Response(body, { status: 200, ...init }),
  ) as unknown as typeof fetch;
}

describe('fetchFanCollectionPage', () => {
  it('parses the embedded data-blob into ordered collection + wishlist', async () => {
    mockFetchOnce(load('fan-page-collection.html'));
    const { fetchFanCollectionPage } = await import('../../src/bandcamp/collection.js');
    const page = await fetchFanCollectionPage('hansh669');

    expect(page.username).toBe('hansh669');
    expect(page.fanId).toBeTypeOf('number');
    expect(page.collection.itemCount).toBeGreaterThan(0);
    expect(page.collection.items.length).toBeGreaterThan(0);
    expect(page.collection.items[0]!.item_title).toBeTypeOf('string');
    // collection has more items than the first embedded batch
    expect(page.collection.hasMore).toBe(true);
    expect(page.collection.lastToken).toMatch(/^\d+:\d+:/);
  });
});

describe('fetchCollectionItemsPage', () => {
  it('parses a real paginated collection_items response', async () => {
    mockFetchOnce(load('collection-items-page2.json'), {
      headers: undefined,
    } as Partial<Response>);
    const { fetchCollectionItemsPage } = await import('../../src/bandcamp/collection.js');
    const result = await fetchCollectionItemsPage(4463886, '1769854680:451782598:a::');

    expect(result.items.length).toBeGreaterThan(0);
    expect(result.items[0]!.item_title).toBeTypeOf('string');
    expect(result.hasMore).toBe(true);
    expect(result.lastToken).toMatch(/^\d+:\d+:/);
  });
});

describe('collection schema drift', () => {
  it('throws SchemaDrift when the fan page has no data-blob element', async () => {
    mockFetchOnce('<html><body>nothing</body></html>');
    const { fetchFanCollectionPage } = await import('../../src/bandcamp/collection.js');
    const { SchemaDrift } = await import('../../src/bandcamp/errors.js');
    await expect(fetchFanCollectionPage('nobody')).rejects.toThrow(SchemaDrift);
  });

  it('throws SchemaDrift when collection_items response is missing required fields', async () => {
    mockFetchOnce(JSON.stringify({ items: [{ not: 'valid' }] }));
    const { fetchCollectionItemsPage } = await import('../../src/bandcamp/collection.js');
    const { SchemaDrift } = await import('../../src/bandcamp/errors.js');
    await expect(fetchCollectionItemsPage(1, 'token')).rejects.toThrow(SchemaDrift);
  });
});
