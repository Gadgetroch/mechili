/** What the node scripts take of the game (scripts/sim-in-node.mjs bundles this). */

// FIRST: the browser stand-ins must exist before any other module evaluates
import './aiThinkShims';

export * from './battleBatch';
export { boardFromJson, boardToJson } from './battleRun';
export * as lab from './aiLab';
export { DEFAULT_SETTINGS } from './settings';
export { BASE_TYPES } from './units';
