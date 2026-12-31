import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { get, put } from '@vercel/blob';
import { getNBASchedule } from '../schedule';
import { prepareNBAStrictPublicEvidence } from '../../finder/nbaPreparedPublicEvidence';
import { createNBAV1PrivateStreamingArchive } from './v1PrivateArchive.mjs';
import { createNBAV1PrivateBlob } from './v1PrivateBlob.mjs';
import { createV1ReceiptBlobAdapter } from './v1ReceiptBlobAdapter';
import { createV1SingleGameResearchBundle } from './v1SingleGameResearchBundle';
import { V1DurableStreamingPublication,
  type V1StreamingPublicationArchive } from './v1DurablePublication';
import { V1HostedRegistry, type V1RegistryRedis } from './v1HostedRegistry';
import { V1CaptureCheckpoint } from './v1CaptureCheckpoint';
import { V1ArchivedBatchCheckpoint } from './v1ArchivedBatchCheckpoint';
import { V1RunLease } from './v1RunLease';
import { approveV1WebsiteArtifacts } from './v1WebsiteResearch';
import { requirePreparedAcquisitionReadiness, V1PublicResearchNotReadyError } from './v1PreparedAcquisitionReadiness';
import type { V1HostedStreamingArchive } from './v1HostedStreamingCoordinator';
import type { V1SingleGamePlan } from './v1SingleGameReceipt';
import { kvEval, kvGetJson, kvSetJson } from '../../storage/kv';

const digest = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const MAX_RUNS = 2;
const root = join(process.cwd(), '.cache', 'nba-v1-synthetic-website');
const executeFile = promisify(execFile);

async function syntheticStage<Result>(stage: string, operation: () => Result | Promise<Result>): Promise<Result> {
  try { return await operation(); }
  catch (error) {
    const name = error instanceof Error && ['Error', 'TypeError', 'RangeError', 'SyntaxError', 'AbortError', 'TimeoutError'].includes(error.name)
      ? error.name : 'UnknownError';
    const code = error && typeof error === 'object' && 'code' in error
      && typeof error.code === 'string' && ['ENOENT', 'EACCES', 'EROFS', 'ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED'].includes(error.code) ? error.code
      : error instanceof TypeError && error.message === 'fetch failed' ? 'FETCH_FAILED' : 'UNCLASSIFIED';
    console.error('[synthetic-v1-diagnostic]', JSON.stringify({ stage, name, code }));
    throw error;
  }
}

type FixtureRun = { planKey: string; receiptKey: string; evidence: Map<string, Uint8Array> };
type SyntheticService = ReturnType<typeof createBundle>;

function isolatedRedis(): V1RegistryRedis {
  return { execute: async (script, keys, args) => {
    const socket = process.env.NBA_V1_SYNTHETIC_REDIS_SOCKET;
    const cli = process.env.NBA_V1_SYNTHETIC_REDIS_CLI;
    if (!socket?.startsWith('/private/tmp/nba-v1-website-redis/')
      || cli !== '/private/tmp/deepside-redis-build/redis-7.2.11/src/redis-cli') throw new Error('SYNTHETIC_ISOLATED_REDIS_REQUIRED');
    const { stdout } = await executeFile(cli, ['-s', socket, '--json', 'EVAL', script, String(keys.length), ...keys, ...args.map(String)],
      { timeout: 5000, maxBuffer: 1_000_000 });
    return JSON.parse(stdout);
  } };
}

function createBundle(runId: string, runs: Map<string, FixtureRun>) {
  const hosted = process.env.VERCEL_ENV === 'preview' && process.env.NBA_V1_HOSTED_SYNTHETIC_PROOF === 'true';
  const objectPath = (path: string) => {
    if (!/^nba-v1-preview\/objects\/[a-f0-9]{64}$/.test(path)) throw new Error('SYNTHETIC_ARCHIVE_PATH_INVALID');
    return join(root, 'objects', path.split('/').at(-1)!);
  };
  const storage = {
    write: (async (path: string, input: Uint8Array | AsyncIterable<Uint8Array>) => {
      const chunks: Buffer[] = [];
      if (input instanceof Uint8Array) chunks.push(Buffer.from(input));
      else for await (const chunk of input) chunks.push(Buffer.from(chunk));
      const bytes = Buffer.concat(chunks);
      if (bytes.length > 4 * 1024 * 1024 || !path.endsWith(digest(bytes))) throw new Error('SYNTHETIC_ARCHIVE_INVALID');
      await mkdir(join(root, 'objects'), { recursive: true, mode: 0o700 });
      await writeFile(objectPath(path), bytes, { flag: 'wx', mode: 0o600 });
    }) as unknown as typeof put,
    read: (async (path: string) => {
      try {
        const bytes = await readFile(objectPath(path));
        return { statusCode: 200, stream: new Blob([Uint8Array.from(bytes)]).stream() };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
    }) as unknown as typeof get,
  };
  const blob = hosted ? createNBAV1PrivateBlob() : createNBAV1PrivateBlob(storage);
  const bundleArchive = (hosted ? createNBAV1PrivateStreamingArchive() : createNBAV1PrivateStreamingArchive(storage)) as unknown as V1HostedStreamingArchive & V1StreamingPublicationArchive;
  const redis = hosted ? { execute: kvEval } : isolatedRedis();
  const publication = new V1DurableStreamingPublication({ redis, archive: bundleArchive, approveArtifacts: approveV1WebsiteArtifacts });
  const evidenceArchive = createV1ReceiptBlobAdapter(blob);
  const bundle = createV1SingleGameResearchBundle({
    onError: (stage, error) => {
      if (error instanceof V1PublicResearchNotReadyError) console.error('[synthetic-v1]', stage, error.message,
        JSON.stringify({ reason: error.reason, exclusionCounts: error.exclusionCounts }));
      else if (error instanceof Error && /^[A-Z0-9_:]+$/.test(error.message)) console.error('[synthetic-v1]', stage, error.message);
    },
    resolveRun: async id => {
      const row = hosted ? await kvGetJson<{ planKey: string; receiptKey: string }>(`nba:v1:synthetic-proof:${id}`) : runs.get(id);
      return row ? { planKey: row.planKey, receiptKey: row.receiptKey } : null;
    },
    evidenceArchive, bundleArchive, registry: new V1HostedRegistry(redis), checkpoint: new V1CaptureCheckpoint(redis),
    completedCheckpoint: new V1CaptureCheckpoint(redis, 'completed'),
    progressCheckpoint: new V1ArchivedBatchCheckpoint(evidenceArchive, redis.execute as typeof kvEval),
    syntheticRefreshProbe: hosted, publication,
  });
  return { bundle, evidenceArchive, leaseStore: new V1RunLease(redis) };
}

export class V1WebsiteSyntheticFixture {
  private readonly runs = new Map<string, FixtureRun>();
  private readonly services = new Map<string, SyntheticService>();

  async publish(runId: string, slateDate: string) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(runId)) throw new Error('V1_RUN_REFERENCE_INVALID');
    const service = await syntheticStage('fixture-setup', () => this.getService(runId, slateDate));
    let result = await syntheticStage('publication-read', () => service.bundle.readPublishedFinder(runId));
    if (result) return { ...result, synthetic: true };
    const lease = await service.leaseStore.acquire(runId, 120000);
    if (!lease) throw new Error('SYNTHETIC_RECOVERY_BUSY');
    let lost = false;
    let renewal = Promise.resolve();
    const timer = setInterval(() => { renewal = renewal.then(async () => {
      if (!lost && !await service.leaseStore.renew(runId, lease, 120000)) lost = true;
    }).catch(() => { lost = true; }); }, 30000);
    try {
      result = await syntheticStage('publication-resume', () => service.bundle.resumePublication(runId, lease));
      if (result) return { ...result, synthetic: true };
      const prepared = await syntheticStage('bundle-prepare', () => service.bundle.prepareCapture(runId, undefined, lease));
      if (prepared.status !== 'PREPARED') throw new Error(`SYNTHETIC_BUNDLE_${prepared.status}_${prepared.stage}`);
      if (lost) throw new Error('SYNTHETIC_LEASE_LOST');
      const publication = await syntheticStage('bundle-publish', () => service.bundle.publishPrepared(runId, prepared.manifestHash, lease));
      if (publication.status !== 'PUBLISHED') throw new Error(`SYNTHETIC_BUNDLE_${publication.status}_${publication.stage}`);
      result = await syntheticStage('publication-readback', () => service.bundle.readPublishedFinder(runId));
      if (!result || result.manifestHash !== publication.manifestHash) throw new Error('SYNTHETIC_PUBLICATION_READBACK_FAILED');
      return { ...result, synthetic: true };
    } finally {
      clearInterval(timer);
      await renewal;
      service.bundle.discardPrepared(runId, lease);
      await service.leaseStore.release(runId, lease).catch(() => false);
    }
  }

  async read(runId: string) {
    let service = this.services.get(runId);
    if (!service) {
      try {
        if (process.env.VERCEL_ENV === 'preview') {
          if (!await kvGetJson(`nba:v1:synthetic-proof:${runId}`)) return null;
        } else await readFile(join(root, `${runId}.json`));
      }
      catch { return null; }
      service = createBundle(runId, this.runs);
      this.services.set(runId, service);
    }
    const result = await service?.bundle.readPublishedFinder(runId);
    return result ? { ...result, synthetic: true } : null;
  }

  private async getService(runId: string, slateDate: string) {
    const existing = this.services.get(runId);
    if (existing) return existing;
    const hosted = process.env.VERCEL_ENV === 'preview' && process.env.NBA_V1_HOSTED_SYNTHETIC_PROOF === 'true';
    try {
      const stored = hosted ? await kvGetJson<{ planKey: string; receiptKey: string }>(`nba:v1:synthetic-proof:${runId}`)
        : JSON.parse(await readFile(join(root, `${runId}.json`), 'utf8')) as { planKey: string; receiptKey: string };
      if (!stored) throw Object.assign(new Error('NOT_FOUND'), { code: 'ENOENT' });
      if (!/^[a-f0-9]{64}$/.test(stored.planKey) || !/^[a-f0-9]{64}$/.test(stored.receiptKey)) throw new Error('SYNTHETIC_RUN_INVALID');
      this.runs.set(runId, { ...stored, evidence: new Map() });
      const service = createBundle(runId, this.runs);
      this.services.set(runId, service);
      return service;
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const now = Date.now();
    const schedule = (await syntheticStage('schedule-fetch', () => getNBASchedule(slateDate)))
      .filter(game => !game.completed && Date.parse(game.gameTime) > now);
    const game = schedule[0];
    if (!game) throw new Error('SYNTHETIC_FIXTURE_NO_FUTURE_GAME');
    const evidence = await syntheticStage('public-readiness-evidence', () =>
      prepareNBAStrictPublicEvidence(slateDate, {}, [game.id], true));
    const readiness = await syntheticStage('public-readiness', () =>
      requirePreparedAcquisitionReadiness(evidence, slateDate, game.id, ['player_points']));
    const players = readiness.eligible.slice(0, 2);
    if (!players.length) throw new Error('SYNTHETIC_FIXTURE_NO_ROSTER_PLAYERS');
    const quoteNow = Date.now();
    const eventId = digest(runId).slice(0, 32);
    const quoteUpdatedAt = new Date(quoteNow - 10_000).toISOString();
    const body = Buffer.from(JSON.stringify({ id: eventId, sport_key: 'basketball_nba', home_team: game.homeTeam.displayName,
      away_team: game.awayTeam.displayName, commence_time: game.gameTime,
      bookmakers: [{ key: 'synthetic-preview', title: 'Synthetic Preview Book', markets: [{ key: 'player_points',
        last_update: quoteUpdatedAt, outcomes: players.flatMap(player => [
          { name: 'Over', description: player.playerName, point: 20.5, price: -110 },
          { name: 'Under', description: player.playerName, point: 20.5, price: -110 },
        ]) }] }],
    }));
    const evaluatedAt = new Date(quoteNow - 2_000).toISOString();
    const unsigned = { slateDate, evaluatedAt, researchPolicy: 'PROVISIONAL_AVAILABILITY_V2', markets: ['player_points'], games: [{ gameId: game.id, eventId,
      home: game.homeTeam.displayName, away: game.awayTeam.displayName, scheduledStart: game.gameTime, providerStart: game.gameTime }] };
    const plan: V1SingleGamePlan = { ...unsigned, planSha256: digest(Buffer.from(JSON.stringify(unsigned))) };
    const planBytes = Buffer.from(JSON.stringify(plan));
    const envelope = Buffer.from(JSON.stringify({ version: 1, eventId, planHash: plan.planSha256,
      requestPath: `/v4/sports/basketball_nba/events/${eventId}/odds?regions=us,us2&markets=player_points&oddsFormat=american`,
      requestStartedAt: new Date(quoteNow - 1_000).toISOString(), bodyCompletedAt: new Date(quoteNow - 500).toISOString(),
      httpStatus: 200, bodySha256: digest(body), bodyBase64: body.toString('base64') }));
    const fixture: FixtureRun = { planKey: digest(planBytes), receiptKey: digest(envelope),
      evidence: new Map([[digest(planBytes), planBytes], [digest(envelope), envelope]]) };
    this.runs.set(runId, fixture);
    const service = createBundle(runId, this.runs);
    if (!await syntheticStage('plan-evidence-write', () => service.evidenceArchive.save(fixture.planKey, planBytes))
      || !await syntheticStage('receipt-evidence-write', () => service.evidenceArchive.save(fixture.receiptKey, envelope))) throw new Error('SYNTHETIC_EVIDENCE_WRITE_FAILED');
    if (hosted) await syntheticStage('run-marker-write', () => kvSetJson(`nba:v1:synthetic-proof:${runId}`,
      { planKey: fixture.planKey, receiptKey: fixture.receiptKey }));
    else await writeFile(join(root, `${runId}.json`), JSON.stringify({ planKey: fixture.planKey, receiptKey: fixture.receiptKey }),
      { flag: 'wx', mode: 0o600 });
    this.services.set(runId, service);
    while (this.services.size > MAX_RUNS) {
      const oldest = this.services.keys().next().value as string | undefined;
      if (!oldest) break;
      this.services.delete(oldest);
      this.runs.delete(oldest);
    }
    return service;
  }
}

export function syntheticWebsiteRunId(date: string) {
  const hash = digest(`deepside-synthetic-nba-v1:${date}`);
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

export function createV1WebsiteSyntheticFixture() { return new V1WebsiteSyntheticFixture(); }
