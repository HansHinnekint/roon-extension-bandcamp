import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseTralbumHtml, tralbumToAlbum, artUrl } from '../../src/bandcamp/tralbum.js';
import { SchemaDrift } from '../../src/bandcamp/errors.js';

const FIXTURES = join(process.cwd(), 'test', 'fixtures');
function load(name: string): string {
  return readFileSync(join(FIXTURES, `${name}.html`), 'utf8');
}

describe('parseTralbumHtml + tralbumToAlbum — unowned streamable album', () => {
  const album = tralbumToAlbum(parseTralbumHtml(load('album-unowned-streamable')));

  it('extracts album-level fields', () => {
    expect(album.artist).toBe('C418');
    expect(album.title).toBe('Minecraft - Volume Alpha');
    expect(album.tracks).toHaveLength(24);
    expect(album.artId).toBeTypeOf('number');
  });

  it('marks tracks with a file as streamable and exposes a stream URL', () => {
    const first = album.tracks[0]!;
    expect(first.title).toBe('Key');
    expect(first.streamable).toBe(true);
    expect(first.streamUrl).toMatch(/^https:\/\/t4\.bcbits\.com\/stream\//);
  });

  it('produces a working artwork URL', () => {
    expect(artUrl(album.artId!)).toMatch(/^https:\/\/f4\.bcbits\.com\/img\/a\d+_5\.jpg$/);
  });
});

describe('parseTralbumHtml + tralbumToAlbum — preorder album with not-streamable tracks', () => {
  const album = tralbumToAlbum(parseTralbumHtml(load('album-preorder-not-streamable')));

  it('marks unreleased preorder tracks (file: null) as not streamable', () => {
    const notStreamable = album.tracks.filter((t) => !t.streamable);
    expect(notStreamable.length).toBeGreaterThan(0);
    for (const t of notStreamable) expect(t.streamUrl).toBeUndefined();
  });

  it('still parses the one released track as streamable', () => {
    const streamable = album.tracks.find((t) => t.streamable);
    expect(streamable).toBeDefined();
    expect(streamable!.streamUrl).toMatch(/^https:\/\/t4\.bcbits\.com\/stream\//);
  });
});

describe('parseTralbumHtml — owned album (synthetic: is_purchased + lossless format)', () => {
  it('parses without error and preserves the mp3-128 stream url', () => {
    const tralbum = parseTralbumHtml(load('album-owned-synthetic'));
    expect(tralbum.is_purchased).toBe(true);
    const album = tralbumToAlbum(tralbum);
    expect(album.tracks[0]!.streamUrl).toMatch(/mp3-128/);
  });

  it('omits streamingLimit for an owned album even if play_cap_data is present', () => {
    const album = tralbumToAlbum(parseTralbumHtml(load('album-owned-synthetic')));
    expect(album.streamingLimit).toBeUndefined();
  });
});

describe('parseTralbumHtml + tralbumToAlbum — unowned release with a per-track streaming limit', () => {
  const tralbum = parseTralbumHtml(load('album-streaming-capped'));

  it('parses play_cap_data', () => {
    expect(tralbum.play_cap_data).toEqual({ streaming_limits_enabled: true, streaming_limit: 3 });
    // null (not false) is what an anonymous, unauthenticated fetch sees —
    // verified live: is_purchased only becomes explicit `false` once
    // authenticated as a non-owning fan.
    expect(tralbum.is_purchased).toBeNull();
  });

  it('surfaces the per-track limit on the mapped album since it is not purchased', () => {
    const album = tralbumToAlbum(tralbum);
    expect(album.streamingLimit).toBe(3);
  });
});

describe('parseTralbumHtml — schema drift', () => {
  it('throws SchemaDrift instead of silently returning wrong data when trackinfo is renamed', () => {
    expect(() => parseTralbumHtml(load('album-schema-drift'))).toThrow(SchemaDrift);
  });
});

describe('parseTralbumHtml — malformed input', () => {
  it('throws SchemaDrift when no data-tralbum script tag is present', () => {
    expect(() => parseTralbumHtml('<html><body>nothing here</body></html>')).toThrow(SchemaDrift);
  });
});
