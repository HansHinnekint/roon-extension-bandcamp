/**
 * Composition root. Phases 1+ wire the Roon services and Bandcamp
 * client together here. For now it only proves the build runs.
 */
import { logger } from './core/logger.js';
import { loadState } from './core/config.js';

const state = loadState();
logger.info({ schemaVersion: state.schemaVersion }, 'roon-extension-bandcamp starting');
