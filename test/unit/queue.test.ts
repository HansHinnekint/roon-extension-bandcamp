import { describe, it, expect } from 'vitest';
import { Queue } from '../../src/core/queue.js';
import type { BandcampTrack } from '../../src/core/types.js';

function track(n: number): BandcampTrack {
  return {
    title: `Track ${n}`,
    artist: 'Artist',
    album: 'Album',
    trackNum: n,
    durationSec: 120,
    pageUrl: 'https://example.bandcamp.com/album/x',
    streamable: true,
    streamUrl: `https://t4.bcbits.com/stream/${n}`,
  };
}

describe('Queue — empty state', () => {
  it('starts empty with no current item', () => {
    const q = new Queue();
    expect(q.isEmpty()).toBe(true);
    expect(q.current()).toBeUndefined();
    expect(q.hasNext()).toBe(false);
    expect(q.hasPrevious()).toBe(false);
  });
});

describe('Queue — playNow', () => {
  it('replaces the queue and starts at track 0, stripping the ephemeral stream URL', () => {
    const q = new Queue();
    q.playNow([track(1), track(2), track(3)]);
    expect(q.length).toBe(3);
    const current = q.current();
    expect(current?.track.title).toBe('Track 1');
    expect((current?.track as { streamUrl?: string }).streamUrl).toBeUndefined();
  });
});

describe('Queue — advance / previous / end-of-queue', () => {
  it('advances through tracks and stops (does not loop) at the end', () => {
    const q = new Queue();
    q.playNow([track(1), track(2)]);

    expect(q.current()?.track.title).toBe('Track 1');
    expect(q.hasNext()).toBe(true);

    q.advance();
    expect(q.current()?.track.title).toBe('Track 2');
    expect(q.hasNext()).toBe(false);

    const past = q.advance();
    expect(past).toBeUndefined();
    expect(q.current()).toBeUndefined();

    // does not double-advance past the parked end position
    const stillPast = q.advance();
    expect(stillPast).toBeUndefined();
  });

  it('moves to previous and clamps at the first item', () => {
    const q = new Queue();
    q.playNow([track(1), track(2), track(3)]);
    q.advance();
    q.advance();
    expect(q.current()?.track.title).toBe('Track 3');

    q.previous();
    expect(q.current()?.track.title).toBe('Track 2');

    q.previous();
    q.previous();
    q.previous();
    expect(q.current()?.track.title).toBe('Track 1');
    expect(q.hasPrevious()).toBe(false);
  });
});

describe('Queue — enqueue', () => {
  it('appends without disturbing the current position', () => {
    const q = new Queue();
    q.playNow([track(1), track(2)]);
    q.advance();
    expect(q.current()?.track.title).toBe('Track 2');

    q.enqueue([track(3)]);
    expect(q.length).toBe(3);
    expect(q.current()?.track.title).toBe('Track 2');
    expect(q.hasNext()).toBe(true);

    q.advance();
    expect(q.current()?.track.title).toBe('Track 3');
  });
});

describe('Queue — skipTo', () => {
  it('jumps directly to an index', () => {
    const q = new Queue();
    q.playNow([track(1), track(2), track(3)]);
    q.skipTo(2);
    expect(q.current()?.track.title).toBe('Track 3');
  });

  it('throws RangeError for an out-of-bounds index', () => {
    const q = new Queue();
    q.playNow([track(1)]);
    expect(() => q.skipTo(5)).toThrow(RangeError);
    expect(() => q.skipTo(-1)).toThrow(RangeError);
  });
});

describe('Queue — persistence round-trip', () => {
  it('serializes to state and restores identically via fromState', () => {
    const q = new Queue();
    q.playNow([track(1), track(2)]);
    q.advance();
    const state = q.toState();

    const restored = Queue.fromState(state);
    expect(restored.current()?.track.title).toBe('Track 2');
    expect(restored.length).toBe(2);
    expect(restored.toState()).toEqual(state);
  });
});

describe('Queue — clear', () => {
  it('empties the queue and resets position', () => {
    const q = new Queue();
    q.playNow([track(1), track(2)]);
    q.clear();
    expect(q.isEmpty()).toBe(true);
    expect(q.current()).toBeUndefined();
  });
});
