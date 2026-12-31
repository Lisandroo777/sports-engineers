import { createHash } from 'node:crypto';

const ESPN_GAME_ID = '401910133';
const PROVIDER_EVENT_ID = 'a62f407f6e1208dcff81d624346911e9';
const HOME = 'Charlotte Hornets';
const AWAY = 'Oklahoma City Thunder';
const ESPN_START = '2026-12-19T00:00Z';
const PROVIDER_START = '2026-12-19T00:10:00Z';
const SOURCE_URL = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event=401910133';
const MAX_BYTES = 2_000_000;
// Capture-time plausibility policy, not the execution cutoff or a game-duration assertion.
const MIN_OBSERVATION_DELAY_MS = 60 * 60_000;
const MAX_OBSERVATION_DELAY_MS = 24 * 60 * 60_000;
function invalid(): never { throw new Error('DEEPSIDE2_FINAL_STATUS_INVALID'); }

function utcTime(value: unknown): number {
  if (typeof value !== 'string'
    || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{3})?)?Z$/.test(value)) return NaN;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return NaN;
  const canonicalInput = value.length === 17 ? value.slice(0, -1) + ':00.000Z'
    : value.length === 20 ? value.slice(0, -1) + '.000Z' : value;
  return new Date(parsed).toISOString() === canonicalInput ? parsed : NaN;
}

type Summary = {
  header?: { id?: unknown; competitions?: Array<{
    id?: unknown; date?: unknown; status?: { type?: {
      id?: unknown; name?: unknown; state?: unknown; completed?: unknown; description?: unknown;
    } };
    competitors?: Array<{ id?: unknown; homeAway?: unknown; team?: { id?: unknown; displayName?: unknown } }>;
  }> };
};

/**
 * Both the expected digest and observation time must be independently trusted inputs.
 * The digest checks retained bytes only: neither the capture time nor source is
 * cryptographically authenticated. This does not verify settlement or predictions.
 * No storage, network, publication, or execution policy is involved.
 */
export function verifyDeepSide2FinalStatus(input: {
  capturedBytes: Uint8Array;
  trustedExpectedSha256: string;
  trustedObservedAt: string;
  providerEvent: { id: string; homeTeam: string; awayTeam: string; commenceTime: string };
}) {
  const { capturedBytes, trustedExpectedSha256, trustedObservedAt, providerEvent } = input;
  if (!(capturedBytes instanceof Uint8Array) || capturedBytes.byteLength < 1 || capturedBytes.byteLength > MAX_BYTES
    || typeof trustedExpectedSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(trustedExpectedSha256)
    || !providerEvent || providerEvent.id !== PROVIDER_EVENT_ID || providerEvent.homeTeam !== HOME
    || providerEvent.awayTeam !== AWAY || providerEvent.commenceTime !== PROVIDER_START) invalid();
  // Hash and parse the same private copy, even if the caller supplied shared memory.
  const bytes = Buffer.from(capturedBytes);
  if (createHash('sha256').update(bytes).digest('hex') !== trustedExpectedSha256) invalid();

  const observed = utcTime(trustedObservedAt);
  const providerStart = utcTime(PROVIDER_START);
  const now = Date.now();
  if (!Number.isFinite(observed) || !Number.isSafeInteger(now) || observed > now
    || observed - providerStart < MIN_OBSERVATION_DELAY_MS
    || observed - providerStart > MAX_OBSERVATION_DELAY_MS) invalid();

  let summary: Summary;
  try { summary = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as Summary; }
  catch { return invalid(); }
  const competitions = summary?.header?.competitions;
  if (summary?.header?.id !== ESPN_GAME_ID || !Array.isArray(competitions) || competitions.length !== 1) invalid();
  const competition = competitions[0];
  if (!competition || competition.id !== ESPN_GAME_ID || utcTime(competition.date) !== utcTime(ESPN_START)
    || providerStart - utcTime(competition.date) !== 10 * 60_000
    || !Array.isArray(competition.competitors) || competition.competitors.length !== 2) invalid();
  const home = competition.competitors.filter(item => item?.homeAway === 'home');
  const away = competition.competitors.filter(item => item?.homeAway === 'away');
  if (home.length !== 1 || away.length !== 1
    || home[0].id !== '30' || home[0].team?.id !== '30' || home[0].team?.displayName !== HOME
    || away[0].id !== '25' || away[0].team?.id !== '25' || away[0].team?.displayName !== AWAY) invalid();
  const status = competition.status?.type;
  if (!status || status.id !== '3' || status.name !== 'STATUS_FINAL' || status.state !== 'post'
    || status.completed !== true || status.description !== 'Final') invalid();

  return {
    kind: 'PUBLIC_FINAL_OBSERVATION' as const,
    espnGameId: ESPN_GAME_ID,
    providerEvent: { id: PROVIDER_EVENT_ID, homeTeam: HOME, awayTeam: AWAY, commenceTime: PROVIDER_START },
    espnScheduledStart: ESPN_START, providerStartOffsetMinutes: 10,
    publicStatus: { name: 'STATUS_FINAL' as const, state: 'post' as const, completed: true as const },
    provenance: { expectedSourceUrl: SOURCE_URL, observedAt: trustedObservedAt, sha256: trustedExpectedSha256,
      bytesDigestVerified: true as const, sourceAuthenticityVerified: false as const,
      captureCryptographicallyAuthenticated: false as const, observationTimeAuthenticated: false as const },
    settlementAuthority: false as const, predictionsValidated: false as const,
  };
}
