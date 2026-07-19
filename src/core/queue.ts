import type { BandcampTrack, QueueItem } from './types.js';

/**
 * The extension's own play queue (Roon's public API has no way to insert
 * URLs into a zone's native queue — see docs/protocol-notes.md and the
 * plan's known-limitation note). `position` points at the current item;
 * advancing past the last item empties `current()` rather than looping.
 */
export interface QueueState {
  items: QueueItem[];
  position: number;
}

function stripStreamUrl(track: BandcampTrack): QueueItem['track'] {
  const { streamUrl: _streamUrl, ...rest } = track;
  return rest;
}

export class Queue {
  private items: QueueItem[];
  private position: number;
  private readonly onChange: (() => void) | undefined;

  /**
   * `onChange` fires after every state-mutating call, so callers can persist
   * to config/state.json without having to remember to do it at each call
   * site (see src/index.ts) — state survives a restart or crash, not just
   * a clean shutdown.
   */
  constructor(state?: QueueState, onChange?: () => void) {
    this.items = state?.items ?? [];
    this.position = state?.position ?? 0;
    this.onChange = onChange;
  }

  static fromState(state: QueueState): Queue {
    return new Queue(state);
  }

  toState(): QueueState {
    return { items: this.items, position: this.position };
  }

  get length(): number {
    return this.items.length;
  }

  isEmpty(): boolean {
    return this.items.length === 0;
  }

  /** Replace the queue with these tracks and start at the first one. */
  playNow(tracks: BandcampTrack[]): void {
    this.items = tracks.map((track) => ({ track: stripStreamUrl(track) }));
    this.position = 0;
    this.onChange?.();
  }

  /** Append tracks to the end of the queue without disturbing playback. */
  enqueue(tracks: BandcampTrack[]): void {
    this.items.push(...tracks.map((track) => ({ track: stripStreamUrl(track) })));
    this.onChange?.();
  }

  current(): QueueItem | undefined {
    if (this.position < 0 || this.position >= this.items.length) return undefined;
    return this.items[this.position];
  }

  hasNext(): boolean {
    return this.position + 1 < this.items.length;
  }

  hasPrevious(): boolean {
    return this.position > 0;
  }

  /** Move to the next track. Returns it, or undefined at end-of-queue (no wrap). */
  advance(): QueueItem | undefined {
    if (!this.hasNext()) {
      this.position = this.items.length; // parked past the end: current() -> undefined
      this.onChange?.();
      return undefined;
    }
    this.position += 1;
    this.onChange?.();
    return this.current();
  }

  /** Move to the previous track. Clamped at the first item. */
  previous(): QueueItem | undefined {
    this.position = Math.max(0, this.position - 1);
    this.onChange?.();
    return this.current();
  }

  /** Jump directly to an index (e.g. user tapped a specific track). */
  skipTo(index: number): QueueItem | undefined {
    if (index < 0 || index >= this.items.length) {
      throw new RangeError(`skipTo(${index}) out of bounds for queue of length ${this.items.length}`);
    }
    this.position = index;
    this.onChange?.();
    return this.current();
  }

  clear(): void {
    this.items = [];
    this.position = 0;
    this.onChange?.();
  }
}
