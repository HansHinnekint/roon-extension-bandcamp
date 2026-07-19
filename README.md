# roon-extension-bandcamp

A [Roon](https://roon.app) extension that lets you browse and play your
[Bandcamp](https://bandcamp.com) collection — and arbitrary public Bandcamp
releases — on any Roon zone, with proper now-playing metadata.

> Status: **pre-alpha, under construction.** See `roon-bandcamp-extension-plan.md`
> for the implementation plan and `docs/protocol-notes.md` for reverse-engineering
> findings.

## How it works

The extension does **not** stream audio itself. It resolves a direct HTTPS
stream URL from Bandcamp (mp3-128 for previews) and asks Roon Core to play
that URL on the target zone. Roon Core does the fetching, decoding and RAAT
distribution — so DSP, zone grouping and volume all behave normally.

## Known limitations

- **Queue:** Roon's public API cannot insert URLs into a zone's native queue.
  The extension keeps its own queue and auto-advances by watching transport
  events. The Roon queue screen will only ever show the current track.
- **Play limits:** Bandcamp limits how often unowned tracks can be previewed,
  and artists can disable streaming entirely. The extension surfaces these
  states ("open in browser to purchase") — it does not and will not work
  around them.
- **Search:** Bandcamp content does not appear in Roon's unified search; use
  the extension's browse menu.
- Single Bandcamp account only.

## Setup

*(To be completed in Phase 5: cookie retrieval walkthrough, systemd service
install, OpenObserve log shipping.)*

## Development

```
npm install
npm test               # unit tests (no network, no Roon Core)
npm run test:contract  # live Bandcamp canary, needs BANDCAMP_LIVE=1
npm run test:integration  # needs a live Roon Core, ROON_CORE_PRESENT=1
npm run build && npm start
```

Secrets (Bandcamp cookie, Roon pairing token) live in `config/` which is
gitignored. Never commit them.
