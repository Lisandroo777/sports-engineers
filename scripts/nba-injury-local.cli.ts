import { readFile, mkdir, writeFile, realpath, open, unlink } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { collectLocal, sha256, type LocalInput } from './nba-injury-local';

const workspace = fileURLToPath(new URL('../', import.meta.url));
const auditRoot = join(workspace, '.local-nba-injury-audit');

export async function runLocalCollection(configPath: string) {
  const configBytes = await readFile(configPath);
  if (configBytes.length > 500_000) throw new Error('Config exceeds local bound.');
  const config = JSON.parse(configBytes.toString('utf8')) as { evidenceFile?: string; schedulePlanFile?: string; indexUrls: string[]; pdfUrls: string[]; grants: LocalInput['grants'] };
  if ((!config.evidenceFile && !config.schedulePlanFile) || !Array.isArray(config.indexUrls) || !Array.isArray(config.pdfUrls) || !Array.isArray(config.grants)) throw new Error('Explicit local evidence or saved schedule plan, URL lists and grants required.');
  if (!config.evidenceFile) {
    const planPath = resolve(dirname(resolve(configPath)), config.schedulePlanFile!);
    const bytes = await readFile(planPath);
    if (bytes.length > 2_000_000) throw new Error('Saved plan exceeds local bound.');
    const plan = JSON.parse(bytes.toString('utf8')) as { observedAt: string; games: Array<{ slateDate: string; gameId: string; matchup: string; scheduledTipoffUTC: string }> };
    if (plan.games.length !== 2 || new Set(plan.games.map(game => game.gameId)).size !== 2 || plan.games.some(game => game.slateDate !== '2026-11-02')) throw new Error('Saved plan must identify exactly two November 2 games.');
    const receipt = { schemaVersion: 1, mode: 'LOCAL_ONLY_BLOCKED', observedAt: new Date().toISOString(), storageWrites: 0, productionWrites: 0, paidRequests: 0, networkRequests: 0, clearance: false,
      configSha256: sha256(configBytes), scheduleEvidence: { path: planPath, sha256: sha256(bytes), observedAt: plan.observedAt }, targets: plan.games,
      fetchedAt: null, publishedAt: null, artifacts: [], unresolved: [
        'No dated team/player identity evidence file supplied; saved plan names do not prove ESPN team IDs or roster membership.',
        'No reliable discovered official index/PDF URL evidence supplied. No guessed URLs requested.',
        'No current reviewed permission/robots grant established; public access alone is insufficient.',
        ...plan.games.map(game => `Game ${game.gameId} (${game.matchup}, ${game.scheduledTipoffUTC}): official injury rows, team submission coverage, dated player identity and current availability unresolved; no clearance.`),
      ] };
    await mkdir(auditRoot, { recursive: true, mode: 0o700 });
    if (await realpath(auditRoot) !== auditRoot) throw new Error('Audit root must not be a symlink.');
    const directory = join(auditRoot, randomUUID());
    await mkdir(directory, { mode: 0o700 });
    await writeFile(join(directory, 'receipt.json'), JSON.stringify(receipt, null, 2), { flag: 'wx', mode: 0o600 });
    return { ...receipt, localAuditDirectory: directory, localAuditFiles: 1 };
  }
  const evidencePath = resolve(dirname(resolve(configPath)), config.evidenceFile);
  const evidenceBytes = await readFile(evidencePath);
  if (evidenceBytes.length > 2_000_000) throw new Error('Evidence exceeds local bound.');
  const evidence = JSON.parse(evidenceBytes.toString('utf8')) as Pick<LocalInput, 'targets' | 'identities' | 'teams'>;
  await mkdir(auditRoot, { recursive: true, mode: 0o700 });
  if (await realpath(auditRoot) !== auditRoot) throw new Error('Audit root must not be a symlink.');
  const lockPath = join(auditRoot, 'collection.lock');
  const lock = await open(lockPath, 'wx', 0o600);
  try {
  const statePath = join(auditRoot, 'request-state.json');
  let state: Record<string, number> = {};
  try { state = JSON.parse(await readFile(statePath, 'utf8')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  async function saveState() {
    const handle = await open(statePath, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600);
    try { await handle.writeFile(JSON.stringify(state)); } finally { await handle.close(); }
  }
  const result = await collectLocal({ targets: evidence.targets, identities: evidence.identities, teams: evidence.teams, indexUrls: config.indexUrls, pdfUrls: config.pdfUrls, grants: config.grants }, {
    fetcher: async (request, init) => {
      const url = String(request);
      const at = Date.now();
      if (state[url] != null && (!Number.isFinite(state[url]) || at < state[url])) throw new Error('Local durable interval/backoff active; no request.');
      state[url] = at + 120_000;
      await saveState();
      const response = await fetch(request, init);
      if ([429, 503].includes(response.status)) {
        const retry = response.headers.get('retry-after');
        const delay = retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : retry && Number.isFinite(Date.parse(retry)) ? Math.max(0, Date.parse(retry) - at) : 300_000;
        state[url] = Math.max(state[url], at + Math.min(delay, 86_400_000));
        await saveState();
      }
      return response;
    },
  });
  const directory = join(auditRoot, randomUUID());
  await mkdir(directory, { mode: 0o700 });
  const artifacts = [];
  const savedFiles = new Set<string>();
  for (const artifact of result.artifacts) {
    const { bytes, ...metadata } = artifact;
    const file = `${artifact.sha256}.${artifact.contentType.includes('application/pdf') ? 'pdf' : 'html'}`;
    if (!savedFiles.has(file)) await writeFile(join(directory, file), bytes, { flag: 'wx', mode: 0o600 });
    savedFiles.add(file);
    artifacts.push({ ...metadata, file });
  }
  const receipt = { ...result, artifacts, configSha256: sha256(configBytes), evidence: { path: evidencePath, sha256: sha256(evidenceBytes) }, localAuditDirectory: directory, localAuditFiles: savedFiles.size + 1 };
  await writeFile(join(directory, 'receipt.json'), JSON.stringify(receipt, null, 2), { flag: 'wx', mode: 0o600 });
  return receipt;
  } finally { await lock.close(); await unlink(lockPath); }
}