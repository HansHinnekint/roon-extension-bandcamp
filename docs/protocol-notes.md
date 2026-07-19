# Protocol notes

Reverse-engineering findings for the two undocumented halves of this project.
Everything here was observed empirically — dates matter, behavior can drift.

## Open item: Bandcamp Playlists (noted 2026-07-19, not yet implemented)

Bandcamp has a "Playlists" feature (beta, launched May 2025): fans can
create personal mixtapes from tracks they've purchased, and optionally make
them public via a shareable link. Relevant constraints (from Bandcamp's own
docs, not yet verified against a real playlist page):
- Only purchased tracks can be added to a playlist.
- Public playlists still require the viewer to be logged in to listen.
- Non-streaming/private/deleted tracks are hidden even from the owner's view
  of a public playlist.
- Web creation/editing was "coming soon" as of the beta announcement — the
  app was primary. URL pattern and embedded JSON structure for a playlist
  page have not yet been captured/verified.

Scope decision: this is out of scope for Phase 2 (Bandcamp module: session,
collection, tralbum). It belongs in **Phase 3's browse hierarchy** as a
third root item alongside `My Collection` / `Wishlist` (e.g. `My Playlists`),
each entry linking to an album/track list resolved the same way collection
items are. Needs a real fixture capture (with the user's own cookie, if they
have playlists) before implementation — do not guess the JSON shape.

Correction (2026-07-19): while capturing a real collection fixture, the
`sequence`/`item_cache` keys prefixed `"p"` (e.g. `p686316484`) turned out to
be **package** purchases (physical merch bundles, `item_type: "package"`),
NOT playlists — Bandcamp Playlists is a genuinely separate, still-unverified
feature. Don't confuse the two when implementing.

## Fan collection & wishlist (verified 2026-07-19, real account: hansh669)

- `GET https://bandcamp.com/{username}` embeds `<div id="pagedata"
  data-blob="...">` (HTML-entity-encoded JSON). Top-level keys of interest:
  `fan_data.{fan_id,username}`, `collection_data`, `wishlist_data`,
  `item_cache.{collection,wishlist}`.
- `collection_data`/`wishlist_data`: `{ item_count, batch_size (20
  observed), last_token, sequence: string[] }`. `sequence` holds only the
  first `batch_size` items even when `item_count` is much larger — the page
  embed is always just page 1.
- `item_cache.collection[key]` (key = entries from `sequence`, e.g.
  `a2806626149`) is a rich object: `item_id`, `item_type` ("album" |
  "package"), `tralbum_id`/`tralbum_type` ("a"|"t"), `item_title`,
  `item_url`, `item_art_id`, `band_name`, `num_streamable_tracks`,
  `is_preorder`, `purchased` (date string), and a `player_data` sub-object
  that already embeds a **playable stream_url for the featured track** —
  meaning a collection listing can offer instant playback of one track
  without a second fetch to the album page.
- `last_token` format observed: `"<unix_ts>:<item_id>:<type>::"` — treat as
  fully opaque, never parse; just round-trip it to the next request.
- Pagination: `POST https://bandcamp.com/api/fancollection/1/collection_items`
  (wishlist variant: `.../wishlist_items`) with JSON body `{ fan_id,
  older_than_token, count }`. Response: `{ items: [...], more_available:
  bool, last_token, tracklists, item_lookup, purchase_infos, collectors }`.
  `items[]` entries are a superset of the `item_cache` shape (same fields
  plus `genre_id`, `merch_*`, `licensed_item`, etc.) — schema validates only
  the fields we consume.
- Anonymous (no cookie) access works for a public collection; a private one
  would need the identity cookie — untested live (would require the user's
  own cookie, which we deliberately never handle ourselves — see
  src/bandcamp/session.ts).

## Search (verified 2026-07-19)

- `POST https://bandcamp.com/api/bcsearch_public_api/1/autocomplete_elastic`
  with `{ search_text, search_filter, full_page: false, fan_id: null }`.
  `search_filter: "a"` scopes to albums. Response: `{ auto: { results: [...
  ] }, tag, genre }`; each result has `type` ("a" observed; "t"/"b" expected
  but unverified), `id`, `art_id`, `name`, `band_id`, `band_name`,
  `item_url_path` (the direct album/track URL — feeds straight into the
  tralbum resolver).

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

## Skip/interrupt latency (investigated 2026-07-19)

The relay is one long-lived HTTP connection per zone (Roon fetches `/stream`
once and keeps reading). Roon buffers ahead of actual playback on that
connection — bytes it has already received but not yet played. A skip
(Next/Previous) that just changes the queue position and interrupts the
in-flight write still has to wait for Roon to drain whatever it already
buffered before it reaches the newly-arriving bytes on the SAME connection.

Findings, in order:
1. **Prefetch-before-skip is real and necessary.** The manual skip path
   (`api.control`) originally mutated `queue` directly, bypassing
   `BandcampPlaybackSource`'s prefetch/caching — so the ~11 MB track
   download happened inside the relay's hot path after already interrupting
   playback. Fixed via `BandcampPlaybackSource.skipToNext/skipToPrevious`,
   which await the fetch before signaling the relay. This turned an
   unbounded, silence-during-download delay into a small deterministic one
   (~1s on this network for a full track fetch).
2. **`BURST_BYTES` sets a floor on skip latency.** The relay sends an
   initial unpaced burst (needed for Roon to accept the stream at all — see
   the top of this file) — every byte of that burst is buffer Roon has to
   drain before an interrupt takes effect. Reduced from 192_000 (~12s) to
   32_000 (~2s). Live measurement: perceived skip delay went from ~12s to
   ~7s — a real improvement, but NOT proportional to the burst change,
   meaning Roon likely maintains some additional read-ahead buffer of its
   own beyond what we control by tuning burst size. A verified floor exists;
   its exact size is not yet characterized.
3. **Tried and reverted: forcing a fresh connection on skip.** Hypothesis:
   have `api.control('next')` re-call `transport.playStation()` so Roon
   opens a brand-new connection with zero backlog, sidestepping (2)
   entirely. Live result: Roon opened new connections but did NOT
   necessarily drop the original one; the relay's driver-assignment
   (first-connection-stays-driver-until-it-dies) treated the new
   connections as disposable one-shot followers. Roon appears to switch its
   actual playback to whichever connection it just freshly requested, so
   once that follower connection sent one packet and ended, audio cut out
   entirely (~3s after skip). **Reverted** — this needs a proper "newest
   connection evicts and replaces the current driver, explicitly ending the
   old socket" redesign before it's safe to retry, not a quick add-on.

Current state (end of Phase 3): skip works correctly and audibly, bounded
to roughly ~7s of latency on this network. This is a known, documented
limitation, not a bug — closing the gap further requires the driver-
eviction redesign in (3), left as a candidate for Phase 4.
