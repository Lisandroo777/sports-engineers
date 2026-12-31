import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { promisify } from 'node:util';
import typescript from 'typescript';

const loadModule = createRequire(import.meta.url);
loadModule.extensions['.ts'] = (module, filename) => {
  const source = readFileSync(filename, 'utf8');
  module._compile(typescript.transpileModule(source, { compilerOptions: {
    module: typescript.ModuleKind.CommonJS, target: typescript.ScriptTarget.ES2022,
  } }).outputText, filename);
};

globalThis.fetch = () => { throw new Error('NETWORK_FORBIDDEN'); };

async function main() {
  const [mode, cli, socket, directory, runId, manifestHash, revisionHash] = process.argv.slice(2);
  const { V1HostedCoordinator } = loadModule('./v1HostedCoordinator.ts');
  const { V1HostedRegistry } = loadModule('./v1HostedRegistry.ts');
  const { createNBAV1PrivateArchive } = await import('./v1PrivateArchive.mjs');
  const execute = async (script, keys, args) => {
    const { stdout } = await promisify(execFile)(cli, ['-s', socket, '--json', 'EVAL', script,
      String(keys.length), ...keys, ...args.map(String)], { timeout: 5000 });
    return JSON.parse(stdout);
  };
  const blob = {
    async save(bytes) {
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      try { await writeFile(join(directory, sha256), bytes, { flag: 'wx' }); } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
      return { sha256, size: bytes.byteLength };
    },
    load: sha256 => readFile(join(directory, sha256)),
  };
  const unused = async () => { throw new Error('UNEXPECTED_CALLBACK'); };
  const coordinator = new V1HostedCoordinator({ registry: new V1HostedRegistry({ execute }),
    archive: createNBAV1PrivateArchive({ blob }), capture: unused, finder: unused,
    fresh: unused, publish: unused, grade: unused });
  const result = mode === 'publish' ? await coordinator.publishPrepared(runId, manifestHash)
    : mode === 'commit' ? await coordinator.commitOutcome(runId, manifestHash, null, revisionHash)
      : (() => { throw new Error('INVALID_MODE'); })();
  process.stdout.write(JSON.stringify(result));
}

main().catch(error => { console.error(error); process.exitCode = 1; });