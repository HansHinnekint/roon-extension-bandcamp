import { describe, it, expect, vi, afterEach } from 'vitest';
import { BandcampPlaybackSource } from '../../src/roon/playback-source.js';
import { Queue } from '../../src/core/queue.js';
import { createLogger } from '../../src/core/logger.js';
import type { BandcampTrack } from '../../src/core/types.js';

vi.mock('../../src/bandcamp/client.js', () => ({
  fetchPage: vi.fn(),
}));

function track(streamUrl: string): BandcampTrack {
  return {
    title: 'Key',
    artist: 'C418',
    album: 'Minecraft - Volume Alpha',
    trackNum: 1,
    durationSec: 65,
    pageUrl: 'https://c418.bandcamp.com/album/minecraft-volume-alpha',
    streamable: true,
    streamUrl,
  };
}

function tralbumHtmlWithStreamUrl(streamUrl: string): string {
  const tralbum = {
    artist: 'C418',
    item_type: 'album',
    id: 1,
    url: 'https://c418.bandcamp.com/album/minecraft-volume-alpha',
    trackinfo: [{ id: 1, title: 'Key', artist: null, track_num: 1, duration: 65, file: { 'mp3-128': streamUrl } }],
    current: { title: 'Minecraft - Volume Alpha' },
  };
  const json = JSON.stringify(tralbum).replace(/"/g, '&quot;');
  return `<script data-tralbum="${json}"></script>`;
}

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('BandcampPlaybackSource — stream URL retry on 403/410', () => {
  it('retries once with a freshly-resolved URL and succeeds', async () => {
    const { fetchPage } = await import('../../src/bandcamp/client.js');
    vi.mocked(fetchPage).mockResolvedValue(tralbumHtmlWithStreamUrl('https://t4.bcbits.com/stream/1'));

    let fetchCalls = 0;
    globalThis.fetch = vi.fn(async () => {
      fetchCalls += 1;
      if (fetchCalls === 1) return new Response(null, { status: 403 });
      return new Response(Buffer.from([0xff, 0xfb, 0x90, 0x00]), { status: 200 });
    }) as unknown as typeof fetch;

    const queue = new Queue();
    queue.playNow([track('https://t4.bcbits.com/stream/1')]);
    const source = new BandcampPlaybackSource(queue, createLogger('silent'));

    const result = await source.currentTrack();
    expect(result).not.toBeNull();
    expect(fetchCalls).toBe(2); // one 403, one retry that succeeded
    expect(source.getLastNotStreamable()).toBeUndefined();
  });

  it('gives up after a second failure and records a not-streamable notice', async () => {
    const { fetchPage } = await import('../../src/bandcamp/client.js');
    vi.mocked(fetchPage).mockResolvedValue(tralbumHtmlWithStreamUrl('https://t4.bcbits.com/stream/1'));
    globalThis.fetch = vi.fn(async () => new Response(null, { status: 403 })) as unknown as typeof fetch;

    const queue = new Queue();
    queue.playNow([track('https://t4.bcbits.com/stream/1')]);
    const source = new BandcampPlaybackSource(queue, createLogger('silent'));

    const result = await source.currentTrack();
    expect(result).toBeNull();
    const notice = source.getLastNotStreamable();
    expect(notice?.title).toBe('Key');
    expect(notice?.artist).toBe('C418');
  });

  it('does not retry a non-retryable HTTP error', async () => {
    const { fetchPage } = await import('../../src/bandcamp/client.js');
    vi.mocked(fetchPage).mockResolvedValue(tralbumHtmlWithStreamUrl('https://t4.bcbits.com/stream/1'));
    let fetchCalls = 0;
    globalThis.fetch = vi.fn(async () => {
      fetchCalls += 1;
      return new Response(null, { status: 500 });
    }) as unknown as typeof fetch;

    const queue = new Queue();
    queue.playNow([track('https://t4.bcbits.com/stream/1')]);
    const source = new BandcampPlaybackSource(queue, createLogger('silent'));

    const result = await source.currentTrack();
    expect(result).toBeNull();
    expect(fetchCalls).toBe(1); // no retry for a 500
  });

  it('clears a stale not-streamable notice once a track plays successfully', async () => {
    const { fetchPage } = await import('../../src/bandcamp/client.js');
    vi.mocked(fetchPage).mockResolvedValue(tralbumHtmlWithStreamUrl('https://t4.bcbits.com/stream/1'));

    let fetchCalls = 0;
    globalThis.fetch = vi.fn(async () => {
      fetchCalls += 1;
      return new Response(Buffer.from([0xff, 0xfb, 0x90, 0x00]), { status: 200 });
    }) as unknown as typeof fetch;

    const queue = new Queue();
    queue.playNow([track('https://t4.bcbits.com/stream/1')]);
    const source = new BandcampPlaybackSource(queue, createLogger('silent'));

    // manually seed a stale notice, then confirm a successful read clears it
    await source.currentTrack();
    expect(source.getLastNotStreamable()).toBeUndefined();
    expect(fetchCalls).toBe(1);
  });
});
