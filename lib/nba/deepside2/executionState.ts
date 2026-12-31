import { kvEval, kvEvalReadOnly } from '../../storage/kv';
import { Deepside2ExecutionStateStore } from './executionStateCore';

export * from './executionStateCore';

/** Production construction has no filesystem or success-shaped fallback. */
export function createDeepside2ExecutionStateStore(): Deepside2ExecutionStateStore {
  return new Deepside2ExecutionStateStore({ execute: kvEval, executeReadOnly: kvEvalReadOnly });
}
