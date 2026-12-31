/**
 * Process one bounded queue step. Approved execution jobs take priority so
 * their short-lived authorization is not delayed by preparation work.
 *
 * A failed execution step propagates; preparation must not mask or bypass it.
 */
export async function runV1SlateWorkerTick<TExecution, TPreparation>(
  executionStep: () => Promise<TExecution | null>,
  preparationStep: () => Promise<TPreparation | null>,
): Promise<TExecution | TPreparation | null> {
  return await executionStep() ?? await preparationStep();
}
