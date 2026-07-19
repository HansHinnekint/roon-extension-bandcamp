import { createServer, type Server, type IncomingMessage } from 'node:http';
import type { Logger } from '../core/logger.js';

/**
 * Icecast-style HTTP audio relay — the mechanism that gets Bandcamp audio
 * into Roon. Roon has no play-arbitrary-URL API (see docs/protocol-notes.md);
 * instead the user registers this relay's URL once as a Live Radio station,
 * and the extension triggers/controls playback via the browse API.
 *
 * Every requirement below was discovered empirically against a live Roon
 * Core (2.70) and is load-bearing — see docs/protocol-notes.md before
 * changing any of it:
 *   1. No chunked transfer-encoding (write a raw HTTP/1.0 response to the
 *      socket, bypass Node's chunking ServerResponse).
 *   2. Instant first audio byte (source must hand back pre-buffered audio).
 *   3. Raw MPEG frames only — Bandcamp mp3s carry a ~100+ kB ID3v2 tag
 *      (embedded artwork) and sometimes a trailing ID3v1 block; both must
 *      be stripped (see stripId3 below).
 *   4. Realtime pacing after an initial burst, or Roon's analyzer rejects
 *      the stream.
 */

const BYTES_PER_SEC = 16_000; // mp3-128
// How far ahead of realtime Roon is allowed to buffer at track start. Every
// byte sent during the burst is bytes Roon has already received-and-queued
// before it has actually played them — so this is also the MINIMUM latency
// of any mid-track skip/interrupt (Roon must drain its existing buffer
// before it reaches newly-arriving bytes on the same connection). Keep this
// as small as the "Roon accepts the stream" requirement allows; verify live
// after any change — see docs/protocol-notes.md.
const BURST_BYTES = 32_000; // ~2 s
const METAINT = 16_000;
// Audio must be written in small slices regardless of ICY negotiation, or
// pacing never engages: a non-ICY connection has no METAINT to bound slice
// size, so a whole multi-minute track would go out as one socket.write(),
// triggering a single capped sleep and calling advance() almost instantly
// (observed live 2026-07-19 — Roon's non-ICY probe connection can become
// the driver and immediately race the queue two tracks ahead).
const PACING_CHUNK_BYTES = 16_000;

/**
 * Strip a leading ID3v2 tag and trailing ID3v1 block ("TAG", 128 B) from an
 * mp3 buffer, leaving only MPEG frames. Bandcamp mp3-128 files embed cover
 * art in ID3v2, which is large enough (~100+ kB) that Roon's stream
 * analyzer never finds a valid frame header and gives up.
 */
export function stripId3(buf: Buffer): Buffer {
  let start = 0;
  if (buf.length > 10 && buf.toString('latin1', 0, 3) === 'ID3') {
    const size =
      ((buf[6]! & 0x7f) << 21) | ((buf[7]! & 0x7f) << 14) | ((buf[8]! & 0x7f) << 7) | (buf[9]! & 0x7f);
    start = 10 + size;
  }
  let end = buf.length;
  if (end - start > 128 && buf.toString('latin1', end - 128, end - 125) === 'TAG') end -= 128;
  return buf.subarray(start, end);
}

/** Build an ICY metadata block (16-byte-aligned) carrying a StreamTitle. */
export function icyMetaBlock(title: string): Buffer {
  const text = `StreamTitle='${title.replace(/'/g, ' ')}';`;
  const len = Math.ceil(text.length / 16);
  const buf = Buffer.alloc(1 + len * 16);
  buf[0] = len;
  buf.write(text, 1, 'latin1');
  return buf;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** One playable unit of audio the relay can stream. */
export interface RelayTrack {
  title: string;
  artist: string;
  /** Raw MPEG audio — the source is responsible for ID3 stripping via stripId3. */
  audio: Buffer;
}

/**
 * Supplies the relay with tracks on demand. Implementations own "what's
 * current" (typically backed by src/core/queue.ts) — the relay only asks
 * for the current track and requests advancement.
 */
export interface RelayTrackSource {
  /** Resolve the currently-selected track's audio, or null if unavailable (skip it). */
  currentTrack(): Promise<RelayTrack | null>;
  /** Move to the next track. Returns false at end-of-queue (relay ends the connection). */
  advance(): boolean;
}

export interface AudioRelayOptions {
  /** Only needed when using start() to run standalone (e.g. tests) — the
   *  production server mounts handleRequest() on a shared port instead. */
  port?: number;
  stationName: string;
  source: RelayTrackSource;
  logger: Logger;
}

export class AudioRelay {
  private server: Server | undefined;
  private readonly port: number | undefined;
  private readonly stationName: string;
  private readonly source: RelayTrackSource;
  private readonly logger: Logger;
  /**
   * Roon opens two connections per station-select (observed live, 2026-07-19):
   * one that probes with Icy-MetaData and one without. If every connection's
   * loop called source.advance() independently, the shared queue position
   * would jump forward extra steps within seconds of starting playback —
   * exactly the "must not double-fire" failure mode the plan calls out.
   * Only one connection at a time (the "driver") is allowed to advance the
   * queue; any other concurrent connection is a read-only "follower" that
   * streams whatever is current once and then ends.
   */
  private driverSocket: import('node:net').Socket | undefined;
  /**
   * Set when something external (skip/previous/stop) has already changed
   * the queue position. Checked inside the audio-writing loop so a skip
   * takes effect immediately instead of after the current track's pacing
   * finishes (which can be many minutes away) — without this, "skip" would
   * silently do nothing audible until the in-flight track happened to end.
   */
  private skipRequested = false;

  constructor(opts: AudioRelayOptions) {
    this.port = opts.port;
    this.stationName = opts.stationName;
    this.source = opts.source;
    this.logger = opts.logger;
  }

  /**
   * Call after externally changing the queue position (skip/previous/stop)
   * so the driver connection abandons whatever it's currently streaming and
   * picks up the new current track right away.
   */
  requestSkip(): void {
    this.skipRequested = true;
  }

  /** Run as a standalone server on its own port (used by tests / spikes). */
  start(): Promise<void> {
    if (this.port === undefined) throw new Error('AudioRelay.start() requires a port');
    return new Promise((resolve) => {
      this.server = createServer((req, res) => this.handleRequest(req, res));
      this.server.listen(this.port, '0.0.0.0', () => resolve());
    });
  }

  stop(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!this.server) return resolve();
      this.server.close((err) => (err ? reject(err) : resolve()));
    });
  }

  /**
   * Handle one HTTP request as a radio-stream connection. Public so this
   * relay can be mounted on a shared server (see src/web/server.ts) instead
   * of always owning its own port via start().
   */
  handleRequest(req: IncomingMessage, res: import('node:http').ServerResponse): void {
    this.logger.info(
      { method: req.method, url: req.url, ua: req.headers['user-agent'] },
      'relay request',
    );
    const socket = req.socket;
    res.detachSocket?.(socket);
    const wantsIcy = req.headers['icy-metadata'] === '1';
    socket.write(
      'HTTP/1.0 200 OK\r\n' +
        'Content-Type: audio/mpeg\r\n' +
        `icy-name: ${this.stationName}\r\n` +
        'icy-br: 128\r\n' +
        (wantsIcy ? `icy-metaint: ${METAINT}\r\n` : '') +
        'Cache-Control: no-cache, no-store\r\n' +
        'Connection: close\r\n' +
        '\r\n',
    );

    let alive = true;
    socket.on('close', () => (alive = false));
    socket.on('error', () => (alive = false));

    const isDriver = this.driverSocket === undefined;
    if (isDriver) this.driverSocket = socket;
    this.logger.info({ isDriver }, 'relay: connection role assigned');

    void this.streamLoop(socket, wantsIcy, () => alive, isDriver).finally(() => {
      if (this.driverSocket === socket) this.driverSocket = undefined;
    });
  }

  private async streamLoop(
    socket: import('node:net').Socket,
    wantsIcy: boolean,
    isAlive: () => boolean,
    isDriver: boolean,
  ): Promise<void> {
    let sinceMeta = 0;
    let pendingTitle: string | null = null;
    let sentBytes = 0;
    const startedAt = Date.now();

    const writeRaw = (buf: Buffer): Promise<void> =>
      new Promise((resolve) => {
        if (!isAlive()) return resolve();
        if (socket.write(buf)) resolve();
        else socket.once('drain', () => resolve());
      });

    const writeAudio = async (chunk: Buffer): Promise<void> => {
      let off = 0;
      while (off < chunk.length && isAlive() && !this.skipRequested) {
        const room = wantsIcy ? Math.min(METAINT - sinceMeta, PACING_CHUNK_BYTES) : PACING_CHUNK_BYTES;
        const slice = chunk.subarray(off, off + Math.min(room, chunk.length - off));
        off += slice.length;
        sinceMeta += slice.length;
        await writeRaw(slice);
        if (wantsIcy && sinceMeta === METAINT) {
          await writeRaw(pendingTitle ? icyMetaBlock(pendingTitle) : Buffer.from([0]));
          pendingTitle = null;
          sinceMeta = 0;
        }
        sentBytes += slice.length;
        if (sentBytes > BURST_BYTES) {
          const aheadMs =
            ((sentBytes - BURST_BYTES) / BYTES_PER_SEC) * 1000 - (Date.now() - startedAt);
          if (aheadMs > 100) await sleep(Math.min(aheadMs, 1000));
        }
      }
    };

    try {
      if (isDriver) {
        for (;;) {
          if (!isAlive()) break;
          const track = await this.source.currentTrack();
          if (!track) {
            if (!this.source.advance()) break;
            continue;
          }
          pendingTitle = `${track.artist} - ${track.title}`;
          this.logger.info({ title: track.title, artist: track.artist }, 'relay: streaming track');
          await writeAudio(track.audio);
          // The client may have disconnected mid-track (e.g. Roon's brief
          // probe connection, which can win the driver race and vanish
          // before any audio actually plays — observed live 2026-07-19).
          // Only advance the shared queue once a track has genuinely
          // finished playing to a still-live connection; otherwise leave
          // the position untouched so the next real listener resumes on
          // the SAME track instead of silently skipping it.
          if (!isAlive()) break;
          if (this.skipRequested) {
            // Position was already changed externally (skip/previous/stop) —
            // don't also call advance() ourselves, just pick up whatever is
            // current now.
            this.skipRequested = false;
            continue;
          }
          if (!this.source.advance()) break;
        }
      } else {
        // Follower: mirror whatever is current, once, without ever advancing
        // the shared queue — see the driverSocket doc comment above.
        const track = await this.source.currentTrack();
        if (track) {
          pendingTitle = `${track.artist} - ${track.title}`;
          await writeAudio(track.audio);
        }
      }
    } catch (err) {
      this.logger.warn({ err }, 'relay: connection ended with error');
    } finally {
      socket.end();
    }
  }
}
