import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { evaluateHistoricalNBA, type Evidence, type HistoricalEvaluationInput } from './historicalValidation.ts';

export function evaluateLocalHistoricalFile(inputPath: string | undefined, root: string) {
  const blocked = (code: string, path: string) => ({ status: 'BLOCKED', publishable: false,
    independentReviewRequired: true, metrics: null, failures: [{ code, path }] });
  if (!inputPath) return blocked('NORMALIZED_HISTORICAL_DATASET_MISSING', 'No input file supplied');
  let input: HistoricalEvaluationInput;
  let rootPath: string;
  const sources: Evidence[] = [];
  try {
    rootPath = realpathSync(root);
    input = JSON.parse(readFileSync(resolve(rootPath, inputPath), 'utf8'));
    sources.push(input.registration.modelSource, input.registration.policySource);
    for (const contract of input.contracts) sources.push(contract.source, contract.identitySource, contract.rulesSource);
    for (const prediction of input.predictions) {
      sources.push(prediction.source);
      for (const observation of prediction.observations) sources.push(observation.source);
    }
    for (const outcome of input.outcomes) sources.push(outcome.source);
  } catch {
    return blocked('MISSING_OR_INVALID_INPUT', inputPath);
  }
  for (const source of sources) {
    try {
      if (!source || typeof source.path !== 'string' || isAbsolute(source.path) || !/^[a-f0-9]{64}$/.test(source.sha256)) {
        return blocked('INVALID_SOURCE_REFERENCE', source?.path ?? 'missing');
      }
      const sourcePath = realpathSync(resolve(rootPath, source.path));
      const local = relative(rootPath, sourcePath);
      if (local.startsWith('..') || isAbsolute(local)) return blocked('SOURCE_OUTSIDE_ROOT', source.path);
      const hash = createHash('sha256').update(readFileSync(sourcePath)).digest('hex');
      if (hash !== source.sha256) return blocked('SOURCE_HASH_MISMATCH', source.path);
    } catch {
      return blocked('SOURCE_NOT_READABLE', source?.path ?? 'missing');
    }
  }
  try {
    const report = evaluateHistoricalNBA(input);
    return { ...report, provenanceVerification: 'All declared source SHA-256 hashes verified against local bytes. Semantic mappings and untouched-holdout claims still require independent audit.' };
  } catch {
    return blocked('INVALID_DATASET_SCHEMA', inputPath);
  }
}