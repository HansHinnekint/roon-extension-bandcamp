import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rbc-state-'));
  process.env.CONFIG_DIR = dir;
});

afterEach(() => {
  delete process.env.CONFIG_DIR;
  rmSync(dir, { recursive: true, force: true });
});

import { loadState, saveState, STATE_SCHEMA_VERSION } from '../../src/core/config.js';

describe('state persistence', () => {
  it('returns default state when no file exists', () => {
    const s = loadState();
    expect(s.schemaVersion).toBe(STATE_SCHEMA_VERSION);
    expect(s.queue.items).toEqual([]);
  });

  it('round-trips state through save/load', () => {
    const s = loadState();
    s.settings.defaultZoneId = 'zone-42';
    saveState(s);
    const reloaded = loadState();
    expect(reloaded.settings.defaultZoneId).toBe('zone-42');
  });

  it('resets to defaults on schemaVersion mismatch instead of crashing', () => {
    writeFileSync(
      join(dir, 'state.json'),
      JSON.stringify({ schemaVersion: 9999, junk: true }),
      'utf8',
    );
    const s = loadState();
    expect(s.schemaVersion).toBe(STATE_SCHEMA_VERSION);
  });

  it('resets to defaults on corrupt JSON instead of crashing', () => {
    writeFileSync(join(dir, 'state.json'), '{not json', 'utf8');
    expect(() => loadState()).not.toThrow();
  });
});
