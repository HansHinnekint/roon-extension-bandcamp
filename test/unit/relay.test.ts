import { describe, it, expect } from 'vitest';
import { get } from 'node:http';
import { stripId3, icyMetaBlock, AudioRelay, type RelayTrackSource } from '../../src/roon/relay.js';
import { createLogger } from '../../src/core/logger.js';

describe('stripId3', () => {
  it('removes a leading ID3v2 tag', () => {
    const tagBody = Buffer.from('fake tag payload');
    const size = tagBody.length;
    const header = Buffer.from([
      0x49, 0x44, 0x33, 0x03, 0x00, 0x00,
      (size >> 21) & 0x7f, (size >> 14) & 0x7f, (size >> 7) & 0x7f, size & 0x7f,
    ]);
    const audio = Buffer.from([0xff, 0xfb, 0x90, 0x00]); // fake frame header
    const input = Buffer.concat([header, tagBody, audio]);
    expect(stripId3(input)).toEqual(audio);
  });

  it('removes a trailing ID3v1 "TAG" block', () => {
    const audio = Buffer.from([0xff, 0xfb, 0x90, 0x00]);
    const tag = Buffer.concat([Buffer.from('TAG'), Buffer.alloc(125)]);
    expect(stripId3(Buffer.concat([audio, tag]))).toEqual(audio);
  });

  it('passes through audio with no ID3 tags at all', () => {
    const audio = Buffer.from([0xff, 0xfb, 0x90, 0x00, 0x01, 0x02]);
    expect(stripId3(audio)).toEqual(audio);
  });
});

describe('icyMetaBlock', () => {
  it('produces a 16-byte-aligned block with the StreamTitle', () => {
    const block = icyMetaBlock('Artist - Title');
    expect(block.length % 16).toBe(1); // 1 length byte + N*16
    const lenByte = block[0]!;
    const text = block.toString('utf8', 1, 1 + lenByte * 16);
    expect(text).toContain("StreamTitle='Artist - Title';");
  });

  it('strips single quotes from the title to avoid breaking the ICY format', () => {
    const block = icyMetaBlock("Artist's Song");
    const text = block.toString('utf8', 1);
    expect(text).not.toContain("Artist's Song");
  });

  it('encodes non-ASCII titles as UTF-8, sized in bytes not characters', () => {
    // Regression test: "Frédéric" showed up garbled in Roon's display.
    // Root cause was writing with 'latin1' (1 byte per JS UTF-16 code
    // unit) while sizing the block from `text.length` (character count) —
    // both wrong for multi-byte UTF-8 characters like 'é' (2 bytes each).
    const title = 'Frédéric & Olivier';
    const block = icyMetaBlock(title);
    const lenByte = block[0]!;
    const expectedText = `StreamTitle='${title}';`;
    const expectedBytes = Buffer.byteLength(expectedText, 'utf8');

    // the block must be large enough to hold every UTF-8 byte, not just
    // every character
    expect(lenByte * 16).toBeGreaterThanOrEqual(expectedBytes);
    const text = block.toString('utf8', 1, 1 + expectedBytes);
    expect(text).toBe(expectedText);
  });
});

describe('AudioRelay', () => {
  it('streams a track over HTTP without chunked encoding and advances via the source', async () => {
    const audio = Buffer.alloc(48_000, 0xaa); // > BURST_BYTES but small enough for a fast test
    let advanceCalls = 0;
    const source: RelayTrackSource = {
      currentTrack: async () => ({ title: 'Key', artist: 'C418', audio }),
      advance: () => {
        advanceCalls += 1;
        return false; // end after one track
      },
    };
    const relay = new AudioRelay({
      port: 0,
      stationName: 'Bandcamp',
      source,
      logger: createLogger('silent'),
    });
    // port 0 asks the OS for a free port; read it back after start()
    await relay.start();
    const address = (relay as unknown as { server: { address: () => { port: number } } }).server.address();
    const port = address.port;

    const received = await new Promise<{ status: number; headers: import('node:http').IncomingHttpHeaders; body: Buffer }>(
      (resolve, reject) => {
        get({ host: '127.0.0.1', port, path: '/stream' }, (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) }));
          res.on('error', reject);
        }).on('error', reject);
      },
    );

    expect(received.status).toBe(200);
    expect(received.headers['content-type']).toBe('audio/mpeg');
    expect(received.headers['transfer-encoding']).toBeUndefined();
    expect(received.body.length).toBeGreaterThan(0);
    expect(advanceCalls).toBe(1);

    await relay.stop();
  });

  it('ends the connection cleanly when the source has no current track and cannot advance', async () => {
    const source: RelayTrackSource = {
      currentTrack: async () => null,
      advance: () => false,
    };
    const relay = new AudioRelay({ port: 0, stationName: 'Bandcamp', source, logger: createLogger('silent') });
    await relay.start();
    const port = (relay as unknown as { server: { address: () => { port: number } } }).server.address().port;

    const received = await new Promise<Buffer>((resolve, reject) => {
      get({ host: '127.0.0.1', port, path: '/stream' }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks)));
        res.on('error', reject);
      }).on('error', reject);
    });

    expect(received.length).toBe(0);
    await relay.stop();
  });

  it('does not advance the queue when the driver connection disconnects mid-track', async () => {
    // Regression test: Roon can open a brief probe connection that wins the
    // driver race and vanishes before any audio is delivered. The old code
    // called source.advance() unconditionally after writeAudio returned —
    // even when it returned early because the client disconnected — silently
    // skipping a track that was never actually played to a real listener.
    const audio = Buffer.alloc(300_000, 0xdd);
    let advanceCalls = 0;
    const source: RelayTrackSource = {
      currentTrack: async () => ({ title: 'Key', artist: 'C418', audio }),
      advance: () => {
        advanceCalls += 1;
        return false;
      },
    };
    const relay = new AudioRelay({ port: 0, stationName: 'Bandcamp', source, logger: createLogger('silent') });
    await relay.start();
    const port = (relay as unknown as { server: { address: () => { port: number } } }).server.address().port;

    await new Promise<void>((resolve) => {
      const req = get({ host: '127.0.0.1', port, path: '/stream' }, (res) => {
        let received = 0;
        res.on('data', (c: Buffer) => {
          received += c.length;
          if (received > 50_000) req.destroy(); // simulate the client vanishing mid-track
        });
        res.on('close', () => resolve());
        res.on('error', () => resolve());
      });
      req.on('error', () => resolve());
    });

    // give the server a beat to notice the socket closed
    await new Promise((r) => setTimeout(r, 200));
    expect(advanceCalls).toBe(0);

    await relay.stop();
  });

  it('paces a non-ICY connection too, instead of writing the whole track in one unpaced burst', async () => {
    // Regression test: pacing used to chunk audio by METAINT, which only
    // exists for ICY connections. A non-ICY connection had no bound on
    // slice size, so a whole multi-minute track went out as one
    // socket.write() with a single capped 1s sleep — collapsing real
    // playback time to ~nothing and calling advance() almost instantly.
    const audio = Buffer.alloc(48_000, 0xcc); // just past BURST_BYTES (32_000)
    let advanceCalls = 0;
    const source: RelayTrackSource = {
      currentTrack: async () => ({ title: 'Key', artist: 'C418', audio }),
      advance: () => {
        advanceCalls += 1;
        return false;
      },
    };
    const relay = new AudioRelay({ port: 0, stationName: 'Bandcamp', source, logger: createLogger('silent') });
    await relay.start();
    const port = (relay as unknown as { server: { address: () => { port: number } } }).server.address().port;

    const startedAt = Date.now();
    await new Promise<void>((resolve, reject) => {
      // deliberately NOT sending Icy-MetaData — this is the connection that
      // exposed the bug live
      get({ host: '127.0.0.1', port, path: '/stream' }, (res) => {
        res.on('data', () => {});
        res.on('end', () => resolve());
        res.on('error', reject);
      }).on('error', reject);
    });
    const elapsedMs = Date.now() - startedAt;

    // the bug produced ~10-50ms; correct pacing takes at least one full
    // capped 1s sleep once past the burst threshold
    expect(elapsedMs).toBeGreaterThan(500);
    expect(advanceCalls).toBe(1);

    await relay.stop();
  });

  it('advances the queue only once when two connections race (Roon opens two per station-select)', async () => {
    // Large enough to cross BURST_BYTES and force a real pacing `sleep`,
    // so the driver's loop is genuinely still mid-track (not already
    // finished and self-released) when the second connection arrives —
    // matching real playback, where a track takes real time to stream.
    const audio = Buffer.alloc(48_000, 0xbb);
    let advanceCalls = 0;
    let currentTrackCalls = 0;
    const source: RelayTrackSource = {
      currentTrack: async () => {
        currentTrackCalls += 1;
        return { title: 'Key', artist: 'C418', audio };
      },
      advance: () => {
        advanceCalls += 1;
        return false; // end after one track so both connections terminate promptly
      },
    };
    const relay = new AudioRelay({ port: 0, stationName: 'Bandcamp', source, logger: createLogger('silent') });
    await relay.start();
    const port = (relay as unknown as { server: { address: () => { port: number } } }).server.address().port;

    const fetchOnce = () =>
      new Promise<Buffer>((resolve, reject) => {
        get({ host: '127.0.0.1', port, path: '/stream' }, (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => resolve(Buffer.concat(chunks)));
          res.on('error', reject);
        }).on('error', reject);
      });

    // Roon opens both connections back-to-back, not sequentially.
    const [a, b] = await Promise.all([fetchOnce(), fetchOnce()]);

    expect(advanceCalls).toBe(1); // exactly one connection was the driver
    expect(currentTrackCalls).toBe(2); // both connections still got to read the current track
    expect(a.length).toBeGreaterThan(0);
    expect(b.length).toBeGreaterThan(0);

    await relay.stop();
  });

  it('makes the ICY-metadata connection the driver even though the plain connection connects first', async () => {
    // Regression test: Roon's two per-station-select connections are not a
    // coin-flip — live testing showed the plain (non-ICY) one always
    // connects first, ~1-5ms before the Icy-MetaData one. The old
    // first-to-connect-wins logic therefore made the driver (the connection
    // that continuously streams and advances the queue — the one Roon
    // actually plays) the WRONG one every time: audio played fine, but
    // titles never reached Roon, because metadata is only injected on a
    // connection that asked for it, and that connection was always the
    // disposable one-shot follower instead.
    //
    // Two tracks, so driver vs. follower is unambiguous from behavior alone
    // (not just headers): a one-shot follower streams whatever is current
    // ONCE and never advances; only the driver loops and reaches track two.
    const track1 = Buffer.alloc(48_000, 0xbb);
    const track2 = Buffer.alloc(20_000, 0xcc);
    let position = 0;
    let advanceCalls = 0;
    const source: RelayTrackSource = {
      currentTrack: async () => (position === 0 ? { title: 'First', artist: 'A', audio: track1 } : { title: 'Second', artist: 'A', audio: track2 }),
      advance: () => {
        advanceCalls += 1;
        position += 1;
        return position < 2;
      },
    };
    const relay = new AudioRelay({ port: 0, stationName: 'Bandcamp', source, logger: createLogger('silent') });
    await relay.start();
    const port = (relay as unknown as { server: { address: () => { port: number } } }).server.address().port;

    const fetchOnce = (icy: boolean) =>
      new Promise<{ headers: import('node:http').IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
        get(
          { host: '127.0.0.1', port, path: '/stream', headers: icy ? { 'Icy-MetaData': '1' } : {} },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () => resolve({ headers: res.headers, body: Buffer.concat(chunks) }));
            res.on('error', reject);
          },
        ).on('error', reject);
      });

    // plain connection first, ICY one shortly after — matches the observed
    // live ordering exactly (not simultaneous, like the existing two-
    // connections-race test above, which doesn't care which one wins).
    const plainPromise = fetchOnce(false);
    await new Promise((r) => setTimeout(r, 5));
    const icyPromise = fetchOnce(true);
    const [plain, icy] = await Promise.all([plainPromise, icyPromise]);

    expect(icy.headers['icy-metaint']).toBeDefined();
    expect(plain.headers['icy-metaint']).toBeUndefined();
    expect(advanceCalls).toBe(2); // the driver looped through both tracks

    // The follower streamed whatever was current once and stopped — its
    // body is bounded by a single track's worth of audio, plus at most a
    // couple of stray ICY-negotiation bytes; nowhere near both tracks combined.
    expect(plain.body.length).toBeLessThan(track1.length + track2.length);
    // The driver made it all the way through both tracks (its body is at
    // least as long as both tracks combined; ICY metadata blocks add a few
    // extra bytes on top, so strictly greater, not just equal).
    expect(icy.body.length).toBeGreaterThan(track1.length + track2.length);

    await relay.stop();
  });

  it('requestSkip() interrupts the current track immediately instead of waiting for it to finish', async () => {
    // Without requestSkip(), a driver mid-track only checks isAlive() —
    // a skip (Next button) would have no audible effect until the current
    // track's realtime pacing happened to finish naturally, which for a
    // full-length track can be many minutes away.
    const bigAudio = Buffer.alloc(300_000, 0xee); // several real seconds of pacing if not interrupted
    const smallAudio = Buffer.alloc(20_000, 0xff);
    let position = 0;
    const source: RelayTrackSource = {
      currentTrack: async () =>
        position === 0
          ? { title: 'First', artist: 'A', audio: bigAudio }
          : { title: 'Second', artist: 'A', audio: smallAudio },
      advance: () => {
        position += 1;
        return position < 2;
      },
    };
    const relay = new AudioRelay({ port: 0, stationName: 'Bandcamp', source, logger: createLogger('silent') });
    await relay.start();
    const port = (relay as unknown as { server: { address: () => { port: number } } }).server.address().port;

    let sawSecondTrackAfterMs: number | undefined;
    const startedAt = Date.now();
    const donePromise = new Promise<void>((resolve, reject) => {
      get({ host: '127.0.0.1', port, path: '/stream' }, (res) => {
        res.on('data', (c: Buffer) => {
          if (sawSecondTrackAfterMs === undefined && c.includes(0xff)) {
            sawSecondTrackAfterMs = Date.now() - startedAt;
          }
        });
        res.on('end', () => resolve());
        res.on('error', reject);
      }).on('error', reject);
    });

    await new Promise((r) => setTimeout(r, 150));
    // simulate what api.control('next') does: change the position directly,
    // then tell the relay to stop waiting on the current buffer
    position = 1;
    relay.requestSkip();

    await donePromise;
    expect(sawSecondTrackAfterMs).toBeDefined();
    // bounded by at most one in-flight pacing sleep (capped at 1s) — natural
    // completion of the 300kB first track would instead take several seconds
    expect(sawSecondTrackAfterMs!).toBeLessThan(1500);

    await relay.stop();
  });
});
