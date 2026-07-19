# Protocol notes

Reverse-engineering findings for the two undocumented halves of this project.
Everything here was observed empirically — dates matter, behavior can drift.

## Roon API (via node-roon-api SDK source + live Core 2.70 build 1671)

### Connection & pairing (verified 2026-07-19)

- Direct connect works: `ws_connect({ host, port: 9330 })` (9330 & 9332 open on
  the Core; 9100/9101 closed). SOOD multicast discovery did not work across
  this network — prefer configurable host with discovery fallback.
- First registration makes the extension appear in Roon Settings → Extensions;
  pairing completes only after the user clicks Enable there. The Core then
  issues a token which the SDK persists via `set_persisted_state` (we redirect
  it to `config/roonstate.json`). Subsequent connects pair automatically.
- The SDK's default config store is `config.json` in **cwd** — always override
  `get/set_persisted_state`.

### Playing arbitrary URLs — THE key finding

**There is no play-URL API.** Verified exhaustively:

- `RoonApiTransport` (com.roonlabs.transport:2) has zone control only
  (control/seek/volume/group/…, `play_from_here` needs an existing queue item).
- The full `browse` hierarchy tree contains no URL input anywhere
  (only Library > Search has an `input_prompt`).
- `internet_radio` hierarchy lists saved stations as `hint=action` items;
  no add-station action is exposed via the API.
- Selecting a station item with `zone_or_output_id` set **plays it** on that
  zone (returns action=list of the station list; zone goes loading→playing).
  Without a zone id it returns `action=message, is_error=true,
  "Zone is not configured"`.

**Working architecture (gate passed):** the extension runs an Icecast-style
HTTP relay; the user adds its URL once as a My Live Radio station; the
extension triggers playback of that station via the browse API and streams
whatever track is current through the relay.

### Relay stream requirements (all discovered the hard way, Roon 2.70)

Roon fetches the station URL with `User-Agent: Roon/207001671`, usually two
connections (one with `Icy-MetaData: 1`, one without). It rejects the stream
("Playback was interrupted because a track failed to load") unless ALL hold:

1. **No chunked transfer-encoding.** Node's `http` ServerResponse chunks
   HTTP/1.1 by default → write a raw `HTTP/1.0 200 OK` + headers directly to
   the socket (Icecast emulation).
2. **Instant first audio byte.** Resolving Bandcamp pages after the client
   connects (1–3 s) → Roon gives up. Buffer tracks before/while serving.
3. **Raw MPEG frames only.** Bandcamp mp3-128 files start with a ~116 kB
   ID3v2 tag (embedded art) and may end with ID3v1 ("TAG", 128 B) — strip
   both or Roon never leaves `loading`.
4. **Realtime pacing.** Send an initial burst (~192 kB ≈ 12 s), then pace at
   the stream bitrate (16 kB/s for mp3-128). (Unpaced full-speed dumps also
   coincided with failures; pacing matches real station behavior.)

### Now-playing metadata via ICY

- Send `icy-metaint: 16000` + `icy-name` and inject
  `StreamTitle='Artist - Title';` blocks at the metaint boundary.
- Roon displays: line1 = station name (icy-name), line2 = title,
  line3 = artist — it splits StreamTitle on " - ". Confirmed live:
  `StreamTitle='C418 - Key'` → two_line/three_line showed Key / C418.
- Artwork: not supplied via ICY; zone `now_playing.image_key` stays the
  station image. (Investigate `image_key` options later; v1 accepts this.)

### Zone events

- `subscribe_zones` delivers `zones_changed` with `state`
  (loading/playing/paused/stopped) and `now_playing`; `zones_seek_changed`
  carries seek_position updates. With the relay architecture the extension
  controls track boundaries itself, so end-of-track detection via seek/length
  is NOT needed for auto-advance (major simplification vs. the original plan).

## Bandcamp private endpoints & page structure

### Album/track page → stream URLs (verified 2026-07-19)

- Every album/track page carries `<script data-tralbum="...">` with an
  HTML-encoded JSON blob (historically `TralbumData`). Extract the attribute,
  HTML-decode, JSON.parse. Parser: `src/bandcamp/tralbum.ts`.
- Relevant fields:
  - top-level: `artist`, `item_type` ("album"|"track"), `id`, `art_id`, `url`,
    `is_purchased`, `hasAudio`, `play_cap_data`, `trackinfo[]`,
    `current.title`, `current.art_id`.
  - per track (`trackinfo[]`): `id`/`track_id`, `title`, `artist` (null →
    inherit album artist), `track_num`, `duration` (float seconds),
    `streaming` (1/0), `is_capped`, `play_count`,
    `file: { "mp3-128": "https://t4.bcbits.com/stream/…" }`.
- **Not streamable** ⇢ `file` is null/absent, or `streaming: 0`, or
  `is_capped: true`.
- Stream URLs are signed with `ts` + `t` + `token` query params. Observed
  `ts` ≈ **now + 24 h** → treat lifetime as up-to-24h, but resolve lazily at
  play time anyway and re-resolve on 403/410.
- Verified: `GET` on a fresh stream URL → `200`, `content-type: audio/mpeg`,
  full content-length (no range required). Anonymous access (no cookie)
  works for streamable public tracks.
- Artwork: `https://f4.bcbits.com/img/a<art_id>_<size>.jpg`, size 3 ≈ 100px,
  5 ≈ 700px, 10 ≈ 1200px.
