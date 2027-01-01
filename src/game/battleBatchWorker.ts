/** One worker of a batch (battleBatch): gets the board, then a variation at a time. */

// FIRST: the browser stand-ins must exist before any other module evaluates
import './aiThinkShims';
import { batchFighter, type BatchAnswer, type BatchMessage, type BattleFailure } from './battleBatch';
import type { BattleOutcome } from './battleRun';
import { BASE_TYPES } from './units';

const answer = (a: BatchAnswer) => (self as unknown as Worker).postMessage(a);
let fight: ReturnType<typeof batchFighter> | null = null;

self.onmessage = ({ data }: MessageEvent<BatchMessage>) => {
    if ('board' in data) {
        fight = batchFighter(data.board, BASE_TYPES);
        answer({ ready: true });
        return;
    }
    let result: BattleOutcome | BattleFailure;
    try {
        result = fight!(data.variation);
    } catch (err) {
        result = { error: err instanceof Error ? err.message : String(err) };
    }
    answer({ index: data.index, result });
};
