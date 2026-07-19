# Roon Bandcamp Extension — Implementation Plan (Claude Code Handoff)

## 0. Guidance for Claude Code

**Model:** Use `claude-fable-5` (or Opus) for Phase 0–1 (protocol exploration, architecture decisions, reverse-engineering the Bandcamp page structure) — these involve ambiguity and undocumented behavior. Switch to `claude-sonnet-4-6` for the bulk implementation phases once interfaces are pinned down; it is faster and cheaper for well-specified work.

**Working style:**
- Work phase by phase. Each phase ends with its validation gate passing before moving on. Do not skip gates.
- The Roon API is **undocumented beyond the SDK source**. When behavior is unclear, read the source of `node-roon-api` and its service packages directly (`node_modules/node-roon-api*/lib.js`) rather than guessing. The RoonLabs GitHub org and community forum threads are the only real references.
- Bandcamp has **no public API**. All Bandcamp interaction is scraping + private endpoints observed from the web player. Expect this to be the fragile half of the codebase — isolate it behind one module with contract tests so breakage is detected and localized.
- Never commit cookies, session tokens, or the Roon pairing token. These live in gitignored config/state files.
- A live Roon Core is required for integration testing (see §7). Unit tests must not require one.

**Suggested CLAUDE.md content for the repo** (create in Phase 0):

```
- TypeScript, Node 20+, ESM. Strict mode on.
- All Bandcamp access goes through src/bandcamp/ — no fetch() to *.bandcamp.com anywhere else.
- All Roon access goes through src/roon/ — extension code never touches the websocket directly.
- Run `npm test` (Vitest) before declaring any task done. Integration tests (`npm run test:integration`) require env ROON_CORE_PRESENT=1 and are skipped otherwise.
- Secrets/state: config/state.json (gitignored). Never log tokens or cookies; the logger redacts fields named cookie|token|session.
- Structured JSON logging via pino to stdout (journald under systemd → shipped to OpenObserve).
```

---

## 1. Goal and non-goals

**Goal:** A Roon extension (Node.js/TypeScript) that lets the user browse and play their Bandcamp collection — and arbitrary public Bandcamp releases — on any Roon zone/endpoint, with correct now-playing metadata and graceful handling of Bandcamp play limits.

**Non-goals (v1):**
- No integration into Roon's unified search or main library tabs (not possible via public API).
- No editable Roon-native queue for Bandcamp content (API limitation; we implement an internal queue with auto-advance).
- No downloading of purchased files, no circumvention of play limits or of artist-disabled streaming. When Bandcamp declines to stream, the extension surfaces that state — it does not work around it.
- No multi-user support; single Bandcamp account.

## 2. Architecture

```
┌────────────────────────────────────────────────────┐
│  roon-extension-bandcamp (Node 20, one container)  │
│                                                    │
│  src/roon/        pairing, browse service,         │
│                   transport control, internal queue│
│  src/bandcamp/    session/auth, collection fetch,  │
│                   page scrape → stream URL,        │
│                   search, play-limit detection     │
│  src/core/        queue state machine, metadata    │
│                   mapping, config, logging         │
│  src/http/        (optional) tiny health endpoint  │
└────────────┬───────────────────────┬───────────────┘
             │ websocket (SDK)       │ HTTPS
       Roon Core (LAN)         bandcamp.com
```

Key dependencies:
- `node-roon-api`, `node-roon-api-browse` (provide the custom browse menu), `node-roon-api-transport` (zone control, play-from-URL), `node-roon-api-settings` (in-Roon settings page), `node-roon-api-status` (extension status line in Roon UI).
- `cheerio` for HTML parsing, `pino` for logging, `zod` for validating scraped structures, `vitest` for tests.

**Critical design decision — how audio reaches Roon:** the extension does not push audio itself. It resolves a direct HTTPS stream URL (mp3-128 for unowned previews; owned items may expose higher quality) and instructs Roon Core to play that URL on the target zone via the transport service. Roon Core does the fetching, decoding, and RAAT distribution to endpoints. DSP, grouping, and volume all work normally as a consequence.

**Queue workaround (known API gap):** Roon's public API cannot insert URLs into a zone's native queue. The extension keeps its own ordered queue in memory (persisted to state.json). It subscribes to zone transport events; when the playing track reaches end-of-track (or the user presses next via the extension menu), it issues play for the next resolved URL. Document this limitation prominently in the README.

## 3. Bandcamp integration details (src/bandcamp/)

1. **Session:** user pastes their browser `identity` cookie into the extension's settings page in Roon (simplest reliable auth; full username/password login is fragile and involves handling credentials — avoid). Validate the cookie by fetching the user's collection page. Store encrypted-at-rest is overkill for a LAN service, but keep it out of logs and git.
2. **Collection:** fetch `https://bandcamp.com/{username}` collection grid; the page embeds a `data-blob` JSON with collection items and a `collection_items` API (`POST /api/fancollection/1/collection_items`) for pagination. Parse with zod schemas; fail loudly on schema drift.
3. **Stream URL resolution:** fetch the album/track page; extract the `data-tralbum` attribute JSON (`TralbumData`); each track has `file: { "mp3-128": "https://t4.bcbits.com/..." }`. URLs are signed and expire (~hours) — resolve lazily at play time, never cache beyond the session, re-resolve on 403/410.
4. **Search / arbitrary URLs:** support (a) pasting a Bandcamp URL into a settings field or browse-menu input, (b) Bandcamp's autocomplete endpoint (`/api/bcsearch_public_api/1/autocomplete_elastic`) for basic search.
5. **Play-limit & disabled-streaming detection:** treat a missing/empty `file` object, or an HTTP error on the stream URL, as "not streamable"; map to a distinct error type so the Roon UI can show "Preview limit reached or streaming disabled — open in browser to purchase" instead of failing silently.
6. **Rate limiting & politeness:** single concurrent request to bandcamp.com, small delay between paginated collection fetches, realistic User-Agent, and an on-disk cache (TTL ≥ 1 h) for page metadata (not for signed stream URLs).

## 4. Roon integration details (src/roon/)

1. **Pairing:** standard `RoonApi` init with `extension_id: "com.<yourname>.bandcamp"`, display name "Bandcamp", persisted token via the SDK's config mechanism (redirect its file into `config/`).
2. **Browse hierarchy** (via `node-roon-api-browse` as a *provided* service):
   - Root: `My Collection` / `Wishlist` / `Search` / `Open URL` / `Settings hint`
   - Collection → paginated album list (artwork thumbnails via Bandcamp art IDs) → track list → actions: `Play Now`, `Queue (extension queue)`, `Play Album`.
3. **Transport:** target-zone selection, play/pause/next mapped to extension queue, end-of-track detection via `zones_seek_changed` / `zones_changed` subscriptions (watch `now_playing.seek_position` vs `length`; treat `state: "stopped"` after our track as advance trigger — verify exact semantics against SDK source in Phase 1).
4. **Now playing metadata:** pass title/artist/album and artwork URL when initiating playback (verify which metadata fields the URL-play path actually supports in Phase 1 — this is one of the murkier parts of the API; the fallback is that Roon shows the raw stream with minimal tags).
5. **Status service:** show "Connected — 312 items in collection" / error states in Roon's extension list.
6. **Settings service:** Bandcamp cookie field, default zone, preview-play behavior (allow/deny unowned), log level.

## 5. Repository layout

```
roon-extension-bandcamp/
├── CLAUDE.md
├── README.md                 # incl. queue limitation + legal note on play limits
├── package.json / tsconfig.json / vitest.config.ts
├── deploy/
│   ├── roon-bandcamp.service # systemd unit (hardened, resource-capped)
│   └── deploy.sh             # build → rsync → npm ci → restart; rollback support
├── config/                   # gitignored: state.json, roon token
├── src/
│   ├── index.ts              # composition root
│   ├── roon/  (pairing.ts, browse.ts, transport.ts, status.ts, settings.ts)
│   ├── bandcamp/ (session.ts, collection.ts, tralbum.ts, search.ts, errors.ts)
│   └── core/  (queue.ts, config.ts, logger.ts, types.ts)
├── test/
│   ├── unit/                 # scraper + queue + mapping tests, fixture-based
│   ├── fixtures/             # saved HTML/JSON samples (sanitized)
│   └── integration/          # requires live Roon Core + real cookie (env-gated)
└── scripts/ (fetch-fixture.ts, smoke.ts)
```

## 6. Implementation phases

**Phase 0 — Scaffold (S):** repo, TypeScript strict, lint, vitest, pino logger with redaction, systemd unit + deploy script skeletons, CLAUDE.md. *Gate:* `npm test` green on empty suite, `npm run build` produces a runnable `dist/`.

**Phase 1 — Spike both unknowns (M, do first, throwaway code allowed):**
(a) Minimal extension pairs with the Core and plays one hardcoded public MP3 URL to a zone; confirm which transport call plays a URL and which metadata it accepts.
(b) Node script: given a Bandcamp album URL, print resolved stream URLs for all tracks.
*Gate:* audio audibly plays on a real Roon endpoint from a Bandcamp-hosted URL. **This gate de-risks the whole project — do not build further until it passes.** Record findings in `docs/protocol-notes.md`.

**Phase 2 — Bandcamp module (M):** session validation, collection fetch with pagination, tralbum parsing with zod, error taxonomy (NotStreamable, SessionExpired, SchemaDrift, RateLimited), fixture capture script. *Gate:* unit tests over ≥3 real captured fixtures (owned album, unowned streamable, streaming-disabled) all pass.

**Phase 3 — Browse + playback (L):** browse hierarchy, zone targeting, play now/album, internal queue with auto-advance, artwork. *Gate:* manual script — browse collection in Roon remote, play an album end-to-end, tracks advance automatically, skip works.

**Phase 4 — Resilience & UX (M):** stream-URL re-resolution on expiry, play-limit messaging in UI, status line, settings page, state persistence across restarts, reconnect on Core restart. *Gate:* kill/restart both the extension and the Core mid-playback; extension recovers pairing and queue without manual steps.

**Phase 5 — Packaging & deploy (S):** systemd unit file, deploy/rollback script, journald→OpenObserve log shipping, README. *Gate:* fresh deployment on the Roon server host via `deploy.sh` alone reaches "Connected" status in Roon and survives a host reboot (unit enabled, starts after Roon Server).

## 7. Testing & validation strategy

**Unit (no network, no Core):**
- tralbum/collection parsers against saved fixtures; zod schema-drift tests (a deliberately mutated fixture must produce `SchemaDrift`, not a crash).
- Queue state machine: enqueue/advance/skip/end-of-queue, persistence round-trip.
- Metadata mapping and logger redaction (assert a cookie value never appears in serialized log output).

**Contract tests (network, no Core; run manually/weekly, env-gated `BANDCAMP_LIVE=1`):**
- Live fetch of one known public album → parses, stream URL returns HTTP 200 audio/mpeg. This is the canary for Bandcamp page-structure changes.

**Integration (live Roon Core, env-gated `ROON_CORE_PRESENT=1`):**
- Pairing handshake completes and token persists.
- `scripts/smoke.ts`: resolve URL → play on named test zone → assert zone transport state becomes `playing` within 10 s → stop.
- Auto-advance: play a 2-track queue with short tracks (use a name-your-price EP), assert second track starts.

**Manual acceptance checklist (Roon remote on phone/desktop):**
- Extension visible & authorizable under Settings → Extensions.
- Collection browsable with artwork; album plays to a grouped zone; DSP/volume behave normally.
- Unowned track plays; after exceeding its play limit the UI shows the purchase message rather than silence.
- Streaming-disabled track shows the not-streamable message.
- Reboot of extension container mid-album: playback of current track continues (Core owns the stream), queue resumes on next.

**Validation of the fragile assumptions (explicit):**
- Signed-URL lifetime: measure, note in protocol-notes, ensure re-resolution path covered by a test with a forced 410.
- End-of-track detection accuracy: log seek/length deltas across 20 track transitions; auto-advance must not double-fire or clip >1 s.

## 8. Deployment

Target: **native systemd service on the same Linux machine that runs the Roon Server**. Same-host deployment sidesteps multicast discovery concerns entirely (the SDK finds the Core on localhost) and adds no container layer.

- **Prerequisite check first:** confirm what the Roon host actually is. If it's a stock Linux distro running Roon Server, proceed. If it's Roon's own appliance OS (ROCK/Nucleus), you cannot install software on it — fall back to any other always-on Linux box on the LAN, same instructions.
- **Runtime:** Node 20 LTS via distro package or nvm-installed under the service user. Dedicated non-root user `roon-bandcamp` with home `/opt/roon-extension-bandcamp`.
- **Layout:** app in `/opt/roon-extension-bandcamp/app` (built `dist/` + production `node_modules`), mutable state in `/opt/roon-extension-bandcamp/config` (pairing token, state.json, Bandcamp cookie; mode 700).
- **Unit file** (`/etc/systemd/system/roon-bandcamp.service`):
  - `After=network-online.target roonserver.service` and `Wants=roonserver.service` if the Core runs as `roonserver.service` on this host (verify the actual unit name; adjust or drop the dependency if Roon was installed via the official easy-installer script, which names it `roonserver`).
  - `Restart=on-failure`, `RestartSec=5`, `User=roon-bandcamp`.
  - Hardening: `NoNewPrivileges=yes`, `ProtectSystem=strict`, `ReadWritePaths=/opt/roon-extension-bandcamp/config`, `PrivateTmp=yes`.
- **Logging:** pino JSON to stdout → journald. Ship to OpenObserve either via the existing host log shipper or a small journald→HTTP forwarder (e.g. vector with a journald source), stream `roon_bandcamp`. Alert on `SchemaDrift` and `SessionExpired` events — these are the two things that will eventually break in normal operation.
- **Deploy/upgrade script** (`scripts/deploy.sh`): build on dev machine or in CI → rsync `dist/` + `package.json` → `npm ci --omit=dev` on target → `systemctl restart roon-bandcamp`. Keep the previous release in `/opt/roon-extension-bandcamp/releases/<version>` with a `current` symlink for one-command rollback.
- **Resource safety on a shared audio host:** the extension is idle-light, but set `MemoryMax=256M` and `CPUQuota=25%` in the unit so a bug can never starve the Roon Server process on the same machine.
- State versioning: `state.json` carries a `schemaVersion` field; on mismatch after rollback, reset state rather than crash (queue loss is acceptable; pairing token is stored separately and preserved).

## 9. Risks & mitigations

| Risk | Likelihood | Mitigation |
|---|---|---|
| Bandcamp changes page/JSON structure | High (eventually) | zod validation, fixtures, live canary test, isolated module, OpenObserve alert |
| Roon API can't attach metadata to URL playback | Medium | Verified in Phase 1 spike; fallback = minimal tags, documented |
| End-of-track detection unreliable → gaps/double-advance | Medium | Phase 1/7 measurement, debounce, tolerance window |
| Signed URLs expire mid-queue | Certain | Lazy resolution at play time + re-resolve on error |
| Cookie session expires | Certain (weeks/months) | Detect 401-pattern, status line + alert, re-paste in settings |
| Play limits misread as bugs | Medium | Distinct error type + explicit UI message |

## 10. Definition of done (v1)

All phase gates passed; unit suite green in CI (build + unit tests); manual acceptance checklist fully checked on the production Roon Core; running as an enabled systemd service on the Roon server host, surviving reboot and starting after Roon Server; README documents setup (cookie retrieval walkthrough, service install), the queue limitation, and the play-limit behavior.
