import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isBandcampUrl } from '../../src/bandcamp/search.js';

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

function mockFetchOnce(body: string) {
  globalThis.fetch = vi.fn(async () => new Response(body, { status: 200 })) as unknown as typeof fetch;
}

describe('searchBandcamp', () => {
  it('parses a real autocomplete response', async () => {
    const fixture = readFileSync(join(process.cwd(), 'test', 'fixtures', 'search-autocomplete.json'), 'utf8');
    mockFetchOnce(fixture);
    const { searchBandcamp } = await import('../../src/bandcamp/search.js');
    const results = await searchBandcamp('minecraft volume alpha', 'a');

    expect(results.length).toBeGreaterThan(0);
    expect(results[0]!.name).toBe('Minecraft - Volume Alpha');
    expect(results[0]!.item_url_path).toMatch(/^https:\/\/c418\.bandcamp\.com/);
  });

  it('throws SchemaDrift on an unexpected response shape', async () => {
    mockFetchOnce(JSON.stringify({ nope: true }));
    const { searchBandcamp } = await import('../../src/bandcamp/search.js');
    const { SchemaDrift } = await import('../../src/bandcamp/errors.js');
    await expect(searchBandcamp('x')).rejects.toThrow(SchemaDrift);
  });
});

describe('isBandcampUrl', () => {
  it('accepts bandcamp.com and *.bandcamp.com URLs', () => {
    expect(isBandcampUrl('https://c418.bandcamp.com/album/minecraft-volume-alpha')).toBe(true);
    expect(isBandcampUrl('https://bandcamp.com/hansh669')).toBe(true);
  });

  it('rejects non-bandcamp URLs and garbage input', () => {
    expect(isBandcampUrl('https://example.com')).toBe(false);
    expect(isBandcampUrl('not a url')).toBe(false);
  });
});
