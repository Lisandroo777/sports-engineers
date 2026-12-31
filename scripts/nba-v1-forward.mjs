import { register } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

register('./nba-v1-forward-loader.mjs', import.meta.url);
register(`data:text/javascript,${encodeURIComponent(`
  export function load(url, context, nextLoad) {
    return nextLoad(url, url.endsWith('.json')
      ? { ...context, importAttributes: { ...context.importAttributes, type: 'json' } } : context);
  }
`)}`, import.meta.url);
const { V1ForwardStore, readForwardJSON } = await import('../lib/nba/prediction/v1ForwardStore.ts');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

try {
  const modes = new Set(['--freeze', '--check', '--capture', '--settle', '--diagnostics']);
  const options = new Map();
  let mode;
  for (const argument of process.argv.slice(2)) {
    if (modes.has(argument)) {
      if (mode) throw new Error('Exactly one operation required');
      mode = argument;
    } else {
      const match = /^(--input|--store|--receipts-root)=(.+)$/.exec(argument);
      if (!match || options.has(match[1])) throw new Error(`Unknown/duplicate option: ${argument}`);
      options.set(match[1], match[2]);
    }
  }
  if (!mode || !options.has('--store')) throw new Error('Use --freeze|--check|--capture|--settle|--diagnostics --store=LOCAL_DIRECTORY [--input=RELATIVE_JSON] [--receipts-root=DIRECTORY]');
  if (mode === '--diagnostics' && options.has('--input')) throw new Error('Diagnostics accepts no caller observations');
  const receiptRoot = resolve(options.get('--receipts-root') ?? root);
  const store = new V1ForwardStore(resolve(options.get('--store')), receiptRoot);
  const input = mode === '--diagnostics' ? null : readForwardJSON(receiptRoot, options.get('--input'));
  const result = mode === '--freeze' ? store.freeze(input)
    : mode === '--check' ? { dryRun: true, writes: false, prediction: store.check(input) }
      : mode === '--capture' ? store.capture(input)
        : mode === '--settle' ? store.settle(input) : store.diagnostics();
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
} catch (error) {
  process.stderr.write(`V1_FORWARD_REJECTED: ${error.message}\n`);
  process.exitCode = 1;
}