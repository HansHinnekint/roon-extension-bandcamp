# Protocol notes

Reverse-engineering findings for the two undocumented halves of this project.
Everything here was observed empirically — dates matter, behavior can drift.

## Roon API (via node-roon-api SDK source)

*(Phase 1a findings go here: which transport call plays a URL, which metadata
fields it accepts, end-of-track event semantics, pairing token storage.)*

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
