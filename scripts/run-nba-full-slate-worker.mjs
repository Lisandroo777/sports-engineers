import { existsSync, readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';

if (process.env.DEEPSIDE_LOCAL_NBA_WORKER !== 'true' || process.env.VERCEL) {
  throw new Error('V1_SLATE_WORKER_LOCAL_ACTIVATION_REQUIRED');
}

const typescript = createRequire(import.meta.url)('typescript');
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '../../presentation' && context.parentURL?.endsWith('/lib/nba/prediction/gameLines/presentationBridge.ts')) {
      return { url: new URL('../lib/nba/presentation/index.ts', import.meta.url).href, shortCircuit: true };
    }
    if (specifier.startsWith('.') && context.parentURL) {
      const base = new URL(specifier, context.parentURL);
      for (const candidate of [new URL(`${specifier}.ts`, context.parentURL), new URL('index.ts', base)]) {
        if (existsSync(candidate)) return { url: candidate.href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith('.ts')) return {
      format: 'module', shortCircuit: true,
      source: typescript.transpileModule(readFileSync(new URL(url), 'utf8'), {
        compilerOptions: { module: typescript.ModuleKind.ESNext, target: typescript.ScriptTarget.ES2022 },
      }).outputText,
    };
    return nextLoad(url, context);
  },
});

const { runV1FullSlateWorkerStep } = await import('../lib/nba/prediction/v1FullSlateWorker.ts');
const { runV1FullSlatePreparationWorkerStep } = await import('../lib/nba/prediction/v1FullSlatePreparationWorker.ts');
const { runV1SlateWorkerTick } = await import('../lib/nba/prediction/v1WorkerTick.ts');
let stopping = false;
let ready = false;
process.on('SIGINT', () => { stopping = true; });
process.on('SIGTERM', () => { stopping = true; });
while (!stopping) {
  try {
    await runV1SlateWorkerTick(runV1FullSlateWorkerStep, runV1FullSlatePreparationWorkerStep);
  } catch (error) {
    const code = error instanceof Error && /^[A-Z0-9_:]{1,100}$/.test(error.message)
      ? error.message : 'UNCLASSIFIED';
    console.error('[nba-slate-worker] step failed', code);
  }
  if (!ready) { console.log('NBA_LOCAL_WORKER_READY'); ready = true; }
  await new Promise(resolve => setTimeout(resolve, 1000));
}
