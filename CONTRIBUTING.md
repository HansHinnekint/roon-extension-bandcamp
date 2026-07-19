# Contributing to Roon Extension: Bandcamp

Thanks for your interest in contributing! This guide will help you get started.

## Development Setup

```bash
git clone https://github.com/hhinnekint/roon-extension-bandcamp.git
cd roon-extension-bandcamp
npm install
npm run dev
```

## Before You Start

- This extension reverse-engineers Bandcamp (they have no public API)
- Changes to how Bandcamp works can break the extension
- All Bandcamp responses are validated with Zod schemas; breaking changes must be caught by tests

## Making Changes

### Code Style

- TypeScript with strict mode (`tsconfig.json`)
- ESLint rules in `.eslintrc.cjs`
- Format: 2 spaces, no semicolons at EOL
- No `any` types without explicit `// eslint-disable-next-line @typescript-eslint/no-explicit-any`

### Testing Your Changes

```bash
# Unit tests (no network, no Roon)
npm test

# Contract tests (hit live bandcamp.com, requires BANDCAMP_LIVE=1)
npm run test:contract

# Integration tests (require a live Roon Core, ROON_CORE_PRESENT=1)
npm run test:integration

# Linting
npm run lint

# Build
npm run build
```

### Guidelines

1. **Keep secrets out of code**
   - Never hardcode IPs, tokens, or credentials
   - Use environment variables
   - Test data goes in `test/fixtures/`

2. **Schema validation for Bandcamp responses**
   - All HTML scraping and API responses must be validated with Zod
   - If Bandcamp's HTML/API changes, the Zod schema will fail
   - Add a new test fixture if you change a schema

3. **Handle errors gracefully**
   - Bandcamp can be unreliable (rate limits, site changes)
   - Prefer explicit error types over `any`
   - Log errors with context (username, URL, response snippet)

4. **Document protocol findings**
   - Reverse-engineering is fragile
   - Update `docs/protocol-notes.md` when you discover something about Roon or Bandcamp
   - Note the date your findings were verified

## Submitting a Pull Request

1. **Fork** the repo
2. **Branch** from `main` (or suggest creating a `develop` branch)
3. **Commit** with clear messages (what + why, not just what)
4. **Test** — run `npm test` and `npm run lint`
5. **Push** and open a PR with a description

### PR Description

Include:
- **What** — the feature or fix
- **Why** — the motivation or problem it solves
- **How** — implementation approach
- **Testing** — how you tested it (include test output if contract/integration tests were run)

Example:

```
**What:** Fix collection loading for users with 1000+ albums

**Why:** The pagination logic was fetching all items in one request, causing
timeouts on slow connections.

**How:** Batch fetch in groups of 50 with 100ms delays between requests.
Added a progress indicator in the UI.

**Testing:**
- Tested with fixture of 2000 items (10s load time → 2s)
- Unit tests pass
- Manual test with live Bandcamp account (hansh669 has 1200+ items)
```

## Reporting Issues

Found a bug? Please open an issue with:

1. **What happened** — the symptom
2. **What you expected** — the desired behavior
3. **Steps to reproduce** — how to trigger it
4. **Environment** — Node version, OS, Roon version

Example:

```
**Issue:** Collection fails to load after login

**Expected:** Collection items appear within 30 seconds

**Steps to reproduce:**
1. Enter username in Settings
2. Paste identity cookie
3. Click Collection tab
4. Wait 60+ seconds; no items appear

**Environment:**
- Node v20.10.0
- macOS Sonoma
- Roon 2.70
- Firefox (identity cookie source)
```

## Architecture Questions?

See `docs/protocol-notes.md` for:
- How the Roon API works (undocumented)
- Where Bandcamp's stream URLs come from
- Why queuing is done in the extension, not Roon
- Known breakage points

## Help Needed

Areas where contributors are especially welcome:

- **UI improvements** — responsive design, dark mode, album art display
- **Performance** — caching, background fetching, pagination
- **Endpoint discovery** — detecting when Bandcamp changes (add to contract tests)
- **Error messages** — better diagnostics and recovery guidance
- **Documentation** — typos, clarity, examples

## Questions?

- Open an issue and ask
- Check `docs/protocol-notes.md` first
- Look at recent PRs for patterns

Thanks for contributing! 🎵
