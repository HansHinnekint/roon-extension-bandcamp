import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';

/**
 * Mutable state & secrets live in config/ (gitignored).
 * state.json carries a schemaVersion; on mismatch we reset state rather
 * than crash (queue loss acceptable). The Roon pairing token is stored
 * separately by the SDK (config/roonstate.json) and is preserved.
 */

export const STATE_SCHEMA_VERSION = 1;

const StateSchema = z.object({
  schemaVersion: z.number(),
  bandcamp: z
    .object({
      identityCookie: z.string().optional(),
      username: z.string().optional(),
    })
    .default({}),
  settings: z
    .object({
      defaultZoneId: z.string().optional(),
      allowUnownedPreviews: z.boolean().default(true),
      logLevel: z.string().default('info'),
    })
    .default({ allowUnownedPreviews: true, logLevel: 'info' }),
  queue: z
    .object({
      items: z.array(z.unknown()).default([]),
      position: z.number().default(0),
    })
    .default({ items: [], position: 0 }),
});

export type AppState = z.infer<typeof StateSchema>;

export function configDir(): string {
  return process.env.CONFIG_DIR ?? join(process.cwd(), 'config');
}

function stateFile(): string {
  return join(configDir(), 'state.json');
}

export function defaultState(): AppState {
  return StateSchema.parse({ schemaVersion: STATE_SCHEMA_VERSION });
}

export function loadState(): AppState {
  const file = stateFile();
  if (!existsSync(file)) return defaultState();
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    if (raw.schemaVersion !== STATE_SCHEMA_VERSION) return defaultState();
    return StateSchema.parse(raw);
  } catch {
    return defaultState();
  }
}

export function saveState(state: AppState): void {
  const file = stateFile();
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(state, null, 2), 'utf8');
}
