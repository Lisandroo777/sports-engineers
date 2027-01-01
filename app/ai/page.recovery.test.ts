import { afterEach, expect, it, vi } from 'vitest';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { DEEPSIDE2_RETAINED_HISTORICAL_RESULT } from '../../lib/nba/deepside2/retainedHistoricalResult';

const hooks = vi.hoisted(() => ({
  effects: [] as Array<() => void | (() => void)>,
  setters: [] as Array<ReturnType<typeof vi.fn>>,
  overrides: new Map<number, unknown>(),
}));

vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useState(initial: unknown) {
    const setter = vi.fn();
    const index = hooks.setters.length;
    hooks.setters.push(setter);
    return [hooks.overrides.has(index) ? hooks.overrides.get(index) : initial, setter];
  },
  useEffect(effect: () => void | (() => void)) { hooks.effects.push(effect); },
  useRef(value: unknown) { return { current: value }; },
}));

import AIPage, { scopedNBAResearch } from './page';

afterEach(() => {
  vi.useRealTimers();
  hooks.effects.length = 0;
  hooks.setters.length = 0;
  hooks.overrides.clear();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('opens a verified saved pricing snapshot and labels expired prices separately from current rankings', async () => {
  const jobId = 'a'.repeat(64), snapshotJobId = 'b'.repeat(64), resultHash = 'c'.repeat(64), receiptHash = 'd'.repeat(64);
  const capturedAt = '2026-12-26T20:01:00Z', tipoff = '2026-12-27T00:00:00Z';
  const receipts = [{ gameId: '123', receiptHash }];
  const price = {
    marketId: 'h2h', selection: 'HOME', team: 'HOME', line: null, americanOdds: 100,
    sportsbook: 'Example book', sportsbookKey: 'example', quoteTimestamp: '2026-12-26T20:00:00Z',
    observedAt: capturedAt, providerTipoff: tipoff, expiresAt: '2026-12-26T20:05:00Z',
    receiptHash, projection: 5, uncertainty: 10, sampleSize: 10, winProbability: 0.6,
    lossProbability: 0.4, pushProbability: 0, expectedValuePercent: 20,
    modelVersion: 'NBA_GAME_LINES_V1', modelRevisionBinding: 'UNVERIFIED',
    sourceStatus: 'VERIFIED_AT_CAPTURE', validationStatus: 'UNVALIDATED',
  };
  const research = {
    schema: 'deepside2-live-nba-research/1', status: 'PARTIAL', targetDate: '2026-12-26',
    capturedAt, sourceCaptureCount: 1, scheduleFailureCode: null, gameCount: 1,
    games: [{ gameId: '123', matchup: 'AAA @ BBB', tipoff, status: 'RESEARCHED', contextFailureCode: null,
      teamFailures: [], playerCount: 0, playerMarkets: [], sources: [], gameModel: null, gamePricedResearch: [price] }],
    rankedPlays: [], limitations: [], marketCoverage: Array.from({ length: 15 }, (_, index) => ({
      id: String(index), status: 'NO_DATA', researchedCandidates: 0, modelValidation: 'UNVALIDATED',
      quoteAcquisition: 'NOT_AUTHORIZED', ranking: 'DISABLED', publication: 'DISABLED',
    })),
  };
  const job = { jobId, mode: 'LIVE_RESEARCH', status: 'COMPLETED', phase: 'COMPLETE', revision: 1,
    targetDate: research.targetDate, liveResearch: research };
  const item = { snapshotJobId, status: 'COMPLETED', resultHash, receipts };
  function find(node: ReactNode, matches: (element: ReactElement<{ children?: ReactNode }>) => boolean): ReactElement<{ children?: ReactNode }> | null {
    if (!isValidElement<{ children?: ReactNode }>(node)) return null;
    if (matches(node)) return node;
    for (const child of Children.toArray(node.props.children)) {
      const found = find(child, matches);
      if (found) return found;
    }
    return null;
  }
  hooks.overrides.set(1, jobId);
  hooks.overrides.set(2, job);
  const archive = find(AIPage(), element => typeof element.type === 'function' && element.type.name === 'SavedResearchArchive');
  expect(archive).not.toBeNull();
  const Archive = archive!.type as (props: { jobId: string; targetDate: string }) => ReactNode;

  hooks.setters.length = 0;
  hooks.effects.length = 0;
  hooks.overrides.clear();
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({
    jobId, pricingSnapshots: { items: [item], nextOffset: null },
  })).mockResolvedValueOnce(Response.json({ jobId, pricingSnapshot: {
    snapshotJobId, resultHash, receipts, capturedAt, ranking: 'DISABLED', liveResearch: research,
  } }));
  vi.stubGlobal('fetch', fetch);
  const initialView = Archive({ jobId, targetDate: research.targetDate }) as ReactElement<{
    onToggle: (event: { target: { open: boolean }; currentTarget: { open: boolean } }) => void;
  }>;
  const details = { open: true };
  initialView.props.onToggle({ target: { open: true }, currentTarget: details });
  expect(fetch).not.toHaveBeenCalled();
  initialView.props.onToggle({ target: details, currentTarget: details });
  await vi.waitFor(() => expect(hooks.setters[0]).toHaveBeenCalledOnce());
  const updateItems = hooks.setters[0].mock.calls[0][0] as (previous: typeof item[]) => typeof item[];
  expect(updateItems([])).toEqual([item]);
  expect(fetch).toHaveBeenCalledWith(expect.stringContaining('pricingSnapshotsOffset=0'), expect.any(Object));

  hooks.setters.length = 0;
  hooks.effects.length = 0;
  hooks.overrides.set(0, [item]);
  hooks.overrides.set(2, true);
  const archiveView = Archive({ jobId, targetDate: research.targetDate });
  const button = find(archiveView, element => element.type === 'button') as ReactElement<{ onClick: () => void }>;
  button.props.onClick();
  await vi.waitFor(() => expect(hooks.setters[5]).toHaveBeenCalledWith(research));
  expect(fetch).toHaveBeenCalledWith(expect.stringContaining(`pricingSnapshotJobId=${snapshotJobId}`), expect.any(Object));

  hooks.setters.length = 0;
  hooks.effects.length = 0;
  fetch.mockResolvedValueOnce(Response.json({ jobId, pricingSnapshot: {
    snapshotJobId, resultHash: 'e'.repeat(64), receipts, capturedAt, ranking: 'DISABLED', liveResearch: research,
  } }));
  const invalidView = Archive({ jobId, targetDate: research.targetDate });
  const invalidButton = find(invalidView, element => element.type === 'button') as ReactElement<{ onClick: () => void }>;
  invalidButton.props.onClick();
  await vi.waitFor(() => expect(hooks.setters[4]).toHaveBeenCalledWith('The saved pricing snapshot could not be verified.'));
  expect(hooks.setters[5]).not.toHaveBeenCalled();

  hooks.setters.length = 0;
  hooks.effects.length = 0;
  hooks.overrides.set(5, research);
  hooks.overrides.set(6, Date.parse('2026-12-26T20:06:00Z'));
  const renderedArchive = Archive({ jobId, targetDate: research.targetDate });
  const prices = find(renderedArchive, element => typeof element.type === 'function' && element.type.name === 'ArchivedResearchPrices');
  expect(prices).not.toBeNull();
  const Prices = prices!.type as (props: { children?: ReactNode }) => ReactNode;
  const priceView = Prices(prices!.props);
  const label = find(priceView, element => element.type === 'p'
    && Children.toArray(element.props.children).some(child => typeof child === 'string' && child.includes('Expired — verified at capture')));
  expect(label).not.toBeNull();
});

it.each(['PENDING', 'FAILED', 'UNAVAILABLE'] as const)(
  'keeps the last priced research while a price refresh is %s', async pricingRefresh => {
    vi.useFakeTimers();
    const jobId = 'c'.repeat(64);
    const liveResearch = {
      schema: 'deepside2-live-nba-research/1', status: 'PARTIAL', targetDate: '2026-12-22',
      capturedAt: '2026-12-22T10:00:00Z', sourceCaptureCount: 1, scheduleFailureCode: null,
      gameCount: 0, games: [], rankedPlays: [], limitations: [],
      marketCoverage: Array.from({ length: 15 }, (_, index) => ({
        id: String(index), status: 'NO_DATA', researchedCandidates: 0,
        modelValidation: 'UNVALIDATED', quoteAcquisition: 'NOT_AUTHORIZED',
        ranking: 'DISABLED', publication: 'DISABLED',
      })),
    };
    const job = { jobId, mode: 'LIVE_RESEARCH', status: 'COMPLETED', phase: 'COMPLETE',
      revision: 1, targetDate: '2026-12-22', liveResearch };
    const earlierResearch = { ...liveResearch, capturedAt: '2026-12-22T10:01:00Z' };
    hooks.overrides.set(1, jobId);
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(job)))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ...job, pricingRefresh }))));

    AIPage();
    const cleanup = hooks.effects[2]();
    try {
      await vi.advanceTimersByTimeAsync(15_000);
      expect(hooks.setters[2]).toHaveBeenCalledTimes(2);
      const update = hooks.setters[2].mock.calls[1][0] as (previous: typeof job | null) => typeof job;
      expect(update({ ...job, liveResearch: earlierResearch })).toMatchObject({
        pricingRefresh, liveResearch: earlierResearch,
      });
      expect(update(null)).toMatchObject({ pricingRefresh, liveResearch });
      expect(update({ ...job, jobId: 'd'.repeat(64), liveResearch: earlierResearch }))
        .toMatchObject({ pricingRefresh, liveResearch });
    } finally {
      if (typeof cleanup === 'function') cleanup();
    }
  },
);

it('restores a valid Preview recovery link and saves it for later reloads', () => {
  const jobId = 'a'.repeat(64);
  const storage = { getItem: vi.fn(), setItem: vi.fn() };
  const history = { state: null, replaceState: vi.fn() };
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('window', {
    location: { hash: `#research=${jobId}`, pathname: '/ai', search: '' },
    history,
  });

  AIPage();
  hooks.effects[0]();

  expect(hooks.setters[1]).toHaveBeenCalledWith(jobId);
  expect(storage.setItem).toHaveBeenCalledWith('deepside2.nba.research.job', jobId);
  expect(history.replaceState).toHaveBeenCalledWith(null, '', '/ai');
});

it('ignores malformed recovery links and restores the existing saved session', () => {
  const jobId = 'b'.repeat(64);
  const storage = { getItem: vi.fn(() => jobId), setItem: vi.fn() };
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('window', {
    location: { hash: '#research=invalid', pathname: '/ai', search: '' },
    history: { state: null, replaceState: vi.fn() },
  });

  AIPage();
  hooks.effects[0]();

  expect(hooks.setters[1]).toHaveBeenCalledWith(jobId);
  expect(storage.setItem).not.toHaveBeenCalled();
});

it('restores and persists the retained NBA result when this browser has no saved job', () => {
  const storage = { getItem: vi.fn(() => null), setItem: vi.fn() };
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('window', { location: { hash: '', pathname: '/ai', search: '' } });

  AIPage();
  hooks.effects[0]();

  expect(hooks.setters[1]).toHaveBeenCalledWith(DEEPSIDE2_RETAINED_HISTORICAL_RESULT.jobId);
  expect(storage.setItem).toHaveBeenCalledWith('deepside2.nba.research.job', JSON.stringify({
    version: 1,
    jobId: DEEPSIDE2_RETAINED_HISTORICAL_RESULT.jobId,
    query: DEEPSIDE2_RETAINED_HISTORICAL_RESULT.query,
    targetDate: DEEPSIDE2_RETAINED_HISTORICAL_RESULT.targetDate,
  }));
});

it('parses only valid, explicitly scoped NBA schedule requests', () => {
  expect(scopedNBAResearch('?sport=NBA&date=2026-12-31&gameId=401909877'))
    .toEqual({ date: '2026-12-31', gameId: '401909877', gameSelectionRequested: true });
  expect(scopedNBAResearch('?sport=nba&date=2026-12-31'))
    .toEqual({ date: '2026-12-31', gameId: null, gameSelectionRequested: false });
  expect(scopedNBAResearch('?sport=nba&date=2026-12-31&gameId=not%20an%20id'))
    .toEqual({ date: '2026-12-31', gameId: null, gameSelectionRequested: true });
  expect(scopedNBAResearch('?sport=nba&date=2026-02-30&gameId=401909877')).toBeNull();
  expect(scopedNBAResearch('?sport=mlb&date=2026-12-31&gameId=401909877')).toBeNull();
});

it('honors the requested slate and game over the retained historical form defaults', () => {
  const storage = {
    getItem: vi.fn(() => JSON.stringify({
      version: 1,
      jobId: DEEPSIDE2_RETAINED_HISTORICAL_RESULT.jobId,
      query: DEEPSIDE2_RETAINED_HISTORICAL_RESULT.query,
      targetDate: DEEPSIDE2_RETAINED_HISTORICAL_RESULT.targetDate,
    })),
    setItem: vi.fn(),
  };
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('window', { location: {
    hash: '', pathname: '/ai', search: '?sport=nba&date=2026-12-31&gameId=401909877',
  } });

  AIPage();
  hooks.effects[0]();

  expect(hooks.setters[1]).toHaveBeenCalledWith(DEEPSIDE2_RETAINED_HISTORICAL_RESULT.jobId);
  expect(hooks.setters[0]).toHaveBeenCalledWith('Best NBA plays today');
  expect(hooks.setters[13]).toHaveBeenCalledWith('2026-12-31');
  expect(hooks.setters[16]).toHaveBeenCalledWith('401909877');
  expect(hooks.setters[17]).toHaveBeenCalledWith(true);
});

it('keeps an explicit saved worker-session URL instead of restoring the retained default', () => {
  const storage = { getItem: vi.fn(() => null), setItem: vi.fn() };
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('window', { location: {
    hash: '', pathname: '/ai',
    search: '?sport=nba&date=2026-12-08&researchSessionId=12345678-1234-4234-8234-123456789abc',
  } });

  AIPage();
  hooks.effects[0]();

  expect(hooks.setters[1]).not.toHaveBeenCalledWith(DEEPSIDE2_RETAINED_HISTORICAL_RESULT.jobId);
  expect(storage.setItem).not.toHaveBeenCalled();
});

it('guards linked-session restoration when browser globals are unavailable', () => {
  AIPage();

  expect(() => hooks.effects[1]()).not.toThrow();
});

it('falls back from a missing saved job to the retained result without starting research', async () => {
  const staleJobId = 'e'.repeat(64);
  const storage = {
    getItem: vi.fn(() => JSON.stringify({ version: 1, jobId: staleJobId, query: 'Old research' })),
    setItem: vi.fn(),
  };
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('window', { location: { hash: '', pathname: '/ai', search: '' } });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
    error: 'Research session not found.', code: 'JOB_NOT_FOUND',
  }), { status: 404, headers: { 'Content-Type': 'application/json' } })));
  hooks.overrides.set(1, staleJobId);

  AIPage();
  const cleanup = hooks.effects[2]();
  await vi.waitFor(() => expect(hooks.setters[1]).toHaveBeenLastCalledWith(
    DEEPSIDE2_RETAINED_HISTORICAL_RESULT.jobId,
  ));

  expect(storage.setItem).toHaveBeenCalledWith('deepside2.nba.research.job', JSON.stringify({
    version: 1,
    jobId: DEEPSIDE2_RETAINED_HISTORICAL_RESULT.jobId,
    query: DEEPSIDE2_RETAINED_HISTORICAL_RESULT.query,
    targetDate: DEEPSIDE2_RETAINED_HISTORICAL_RESULT.targetDate,
  }));
  expect(fetch).toHaveBeenCalledTimes(1);
  if (typeof cleanup === 'function') cleanup();
});

it.skipIf(!process.env.DEEPSIDE2_PREVIEW_INTEGRATION_JOB_ID)(
  'accepts the genuine retained result through the page polling and validation path',
  async () => {
    vi.stubEnv('VERCEL', '1');
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('DEEPSIDE2_LIVE_RESEARCH_ENABLED', 'true');
    const jobId = process.env.DEEPSIDE2_PREVIEW_INTEGRATION_JOB_ID!;
    const { readDeepside2HistoricalSearch } = await import('../../lib/nba/deepside2Website');
    const job = await readDeepside2HistoricalSearch(jobId);
    if (!job?.liveResearch) throw new Error('TEST_PREVIEW_RESULT_MISSING');
    hooks.overrides.set(1, jobId);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(job), {
      headers: { 'Content-Type': 'application/json' },
    })));

    AIPage();
    const cleanup = hooks.effects[1]();
    try {
      await vi.waitFor(() => expect(hooks.setters[2]).toHaveBeenCalled(), { timeout: 30_000 });
      const received = hooks.setters[2].mock.calls[0][0] as typeof job;
      expect(received.liveResearch?.gameCount).toBeGreaterThan(0);
      expect(received.liveResearch?.sourceCaptureCount).toBeGreaterThan(0);
      expect(hooks.setters[7]).toHaveBeenLastCalledWith('');
    } finally {
      if (typeof cleanup === 'function') cleanup();
    }
  },
  120_000,
);
