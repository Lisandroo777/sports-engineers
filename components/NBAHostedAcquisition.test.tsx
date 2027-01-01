import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({
  index: 0,
  values: [] as unknown[],
  setters: [] as ReturnType<typeof vi.fn>[],
  prepare: vi.fn(),
  refresh: vi.fn(),
  authorize: vi.fn(),
  acknowledge: vi.fn(),
}));

vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useState(initial: unknown) {
    const index = fixture.index++;
    return [index in fixture.values ? fixture.values[index] : initial, fixture.setters[index] ??= vi.fn()];
  },
  useEffect() {},
}));

vi.mock('../lib/nba/hostedAcquisitionClient', () => ({
  acknowledgeFailedHostedAcquisition: fixture.acknowledge,
  authorizeAndQueueHostedNBAPricing: fixture.authorize,
  NBA_HOSTED_REVIEW_WINDOW_MS: 60 * 60_000,
  prepareHostedNBAPricing: fixture.prepare,
  refreshHostedNBAPricingForReview: fixture.refresh,
}));

import { NBAHostedAcquisition, resolveNBAHostedGameSelection } from './NBAHostedAcquisition';

const plan = { executionId: '12345678-1234-4234-8234-123456789abc', date: '2026-12-29', estimatedCredits: 30, estimatedRequests: 1,
  regions: ['us', 'us2'], games: [{ gameId: '401910211', refreshMarkets: ['player_points'] }] };
const props = { date: plan.date, games: [{ gameId: '401910211', matchup: 'Chicago at Atlanta', tipoff: '00:00' }] };
const scheduleSnapshot = () => ({ date: plan.date, fetchedAt: Date.now(), statuses: { '401910211': 'SCHEDULED' as const },
  games: [{ id: '401910211', gameTime: '2026-12-29T23:00:00Z', completed: false, homeScore: null, awayScore: null,
    homeTeam: { id: 1, name: 'Hawks', displayName: 'Atlanta Hawks', abbreviation: 'ATL', logoUrl: null },
    awayTeam: { id: 4, name: 'Bulls', displayName: 'Chicago Bulls', abbreviation: 'CHI', logoUrl: null } }] });
type ElementProps = { children?: ReactNode; onClick?: () => void; value?: string; disabled?: boolean };

function findButton(node: ReactNode, label: string): ReactElement<ElementProps> | null {
  if (!isValidElement<ElementProps>(node)) return null;
  if (node.type === 'button' && Children.toArray(node.props.children).includes(label)) return node;
  for (const child of Children.toArray(node.props.children)) {
    const found = findButton(child, label);
    if (found) return found;
  }
  return null;
}

function findElement(node: ReactNode, type: string): ReactElement<ElementProps> | null {
  if (!isValidElement<ElementProps>(node)) return null;
  if (node.type === type) return node;
  for (const child of Children.toArray(node.props.children)) {
    const found = findElement(child, type);
    if (found) return found;
  }
  return null;
}

function hasText(node: ReactNode, text: string): boolean {
  if (Array.isArray(node)) return node.some(child => hasText(child, text));
  if (typeof node === 'string') return node.includes(text);
  if (!isValidElement<ElementProps>(node)) return false;
  return Children.toArray(node.props.children).some(child => hasText(child, text));
}

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-29T18:00:00Z'));
  fixture.index = 0;
  fixture.setters = [];
  fixture.values = ['401910211', plan, Date.now() + 60_000, null, null, '', '', '', null, false, true,
    scheduleSnapshot(), null, 0, Date.now()];
  fixture.prepare.mockReset();
  fixture.refresh.mockReset();
  fixture.authorize.mockReset().mockResolvedValue(undefined);
  fixture.acknowledge.mockReset();
});

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('keeps the updated plan visible and does not authorize when scope changes', async () => {
  const updated = { ...plan, estimatedCredits: 20 };
  fixture.refresh.mockResolvedValue({ plan: updated, changed: true });
  const button = findButton(NBAHostedAcquisition(props), 'Review exact request and approve with passkey');
  expect(button?.props.onClick).toBeDefined();
  button!.props.onClick!();
  await vi.waitFor(() => expect(fixture.setters[7]).toHaveBeenCalledWith(
    'The request changed. Review the updated scope and approve again. No quote request was made.'));
  expect(fixture.setters[1]).toHaveBeenCalledWith(updated);
  expect(fixture.authorize).not.toHaveBeenCalled();
});

it('authorizes only the freshly prepared plan after an unchanged review', async () => {
  const refreshed = { ...plan };
  fixture.refresh.mockResolvedValue({ plan: refreshed, changed: false });
  const button = findButton(NBAHostedAcquisition(props), 'Review exact request and approve with passkey');
  button!.props.onClick!();
  await vi.waitFor(() => expect(fixture.authorize).toHaveBeenCalledWith(refreshed, expect.any(Function), expect.any(Function)));
  expect(fixture.refresh).toHaveBeenCalledWith(plan, fixture.values[2]);
});

it('does not authorize if refresh fails', async () => {
  fixture.refresh.mockRejectedValue(new Error('Fresh evidence unavailable. No quote request was made.'));
  const button = findButton(NBAHostedAcquisition(props), 'Review exact request and approve with passkey');
  button!.props.onClick!();
  await vi.waitFor(() => expect(fixture.setters[7]).toHaveBeenCalledWith('Fresh evidence unavailable. No quote request was made.'));
  expect(fixture.authorize).not.toHaveBeenCalled();
});

it('sets a one-hour review deadline after free preparation', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
  fixture.values[1] = null;
  fixture.values[2] = null;
  fixture.prepare.mockResolvedValue(plan);
  const button = findButton(NBAHostedAcquisition(props), 'Prepare free request');
  button!.props.onClick!();
  await vi.waitFor(() => expect(fixture.setters[2]).toHaveBeenCalledWith(4_600_000));
  expect(fixture.authorize).not.toHaveBeenCalled();
});

it('uses the date schedule without completed research and keeps it visible during a failed job', () => {
  fixture.values[3] = '7f183d4d-be11-4c17-948d-130482038565';
  fixture.values[5] = 'FAILED';
  const page = NBAHostedAcquisition({ date: props.date });
  const selector = findElement(page, 'select');
  expect(selector).not.toBeNull();
  expect(selector?.props.value).toBe('401910211');
  expect(Children.toArray(selector?.props.children)).toHaveLength(2);
  expect(findButton(page, 'Prepare free request')?.props.disabled).toBe(true);
});

it('does not substitute another scheduled game for an explicit missing game ID', () => {
  expect(resolveNBAHostedGameSelection(['401910211', '401910212'], '', false)).toBe('401910211');
  expect(resolveNBAHostedGameSelection(['401910211', '401910212'], '401910212', true)).toBe('401910212');
  expect(resolveNBAHostedGameSelection(['401910211', '401910212'], 'nba-1', true)).toBe('');
  expect(resolveNBAHostedGameSelection(['401910211', '401910212'], '', true)).toBe('');
});

it('shows a retry action when current schedule refresh is unavailable', () => {
  fixture.values[11] = null;
  fixture.values[12] = { date: props.date, message: 'The current NBA schedule could not be refreshed. Retry before preparing a request.' };
  const page = NBAHostedAcquisition({ date: props.date });
  expect(findElement(page, 'select')).not.toBeNull();
  expect(findButton(page, 'Retry schedule')?.props.disabled).toBe(false);
  expect(hasText(page, 'The current NBA schedule could not be refreshed. Retry before preparing a request.')).toBe(true);
});

it('explains when the schedule is present but no game is officially eligible', () => {
  const snapshot = scheduleSnapshot();
  fixture.values[11] = { ...snapshot, statuses: { '401910211': 'UNKNOWN' } };
  const page = NBAHostedAcquisition({ date: props.date });
  expect(findElement(page, 'select')?.props.disabled).toBe(true);
  expect(hasText(page, 'No games are officially scheduled and unstarted for this date.')).toBe(true);
});

it('prepares only the full-research mode supported by the bound coordinator', async () => {
  fixture.values[1] = null;
  fixture.values[2] = null;
  const page = NBAHostedAcquisition(props);
  expect(hasText(page, 'Prospective collection')).toBe(false);
  fixture.prepare.mockResolvedValue(plan);
  findButton(page, 'Prepare free request')!.props.onClick!();
  await vi.waitFor(() => expect(fixture.prepare).toHaveBeenCalledWith(props.date, plan.games[0].gameId,
    expect.any(String), expect.any(Function)));
  expect(fixture.authorize).not.toHaveBeenCalled();
});

it('offers settlement acknowledgement only for the retained incomplete-worker failure', () => {
  fixture.values[3] = '5bf0d2af-82d7-45c7-8014-eef76f06dd2e';
  fixture.values[5] = 'FAILED';
  fixture.values[6] = 'V1_SLATE_WORKER_INCOMPLETE';
  expect(findButton(NBAHostedAcquisition(props), 'Verify settlement and unlock selector')).not.toBeNull();

  fixture.index = 0;
  fixture.values[6] = 'OTHER_FAILURE';
  expect(findButton(NBAHostedAcquisition(props), 'Verify settlement and unlock selector')).toBeNull();
});

it('clears only the matching browser lock after a verified Orlando settlement', async () => {
  const executionId = '7f183d4d-be11-4c17-948d-130482038565';
  const pendingKey = 'deepside2.nba.hosted-acquisition';
  const values = new Map([[pendingKey, executionId]]);
  const storage = { getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => { values.set(key, value); }),
    removeItem: vi.fn((key: string) => { values.delete(key); }) };
  vi.stubGlobal('localStorage', storage);
  fixture.values[3] = executionId;
  fixture.values[5] = 'FAILED';
  fixture.values[6] = 'V1_SLATE_WORKER_INCOMPLETE';
  fixture.acknowledge.mockResolvedValue({ date: '2026-12-29', gameId: '401910212',
    runId: 'f546822d-0dae-4500-a618-7a6d6917f608', researchSessionId: null });
  findButton(NBAHostedAcquisition(props), 'Verify settlement and unlock selector')!.props.onClick!();
  await vi.waitFor(() => expect(storage.removeItem).toHaveBeenCalledWith(pendingKey));
  expect(fixture.acknowledge).toHaveBeenCalledWith(executionId);
  expect(storage.setItem).toHaveBeenCalledWith(`${pendingKey}.ack.${executionId}`, expect.any(String));
  expect(fixture.authorize).not.toHaveBeenCalled();
});

it('keeps browser tracking when settlement acknowledgement fails', async () => {
  const executionId = '7f183d4d-be11-4c17-948d-130482038565';
  const storage = { getItem: vi.fn(() => executionId), setItem: vi.fn(), removeItem: vi.fn() };
  vi.stubGlobal('localStorage', storage);
  fixture.values[3] = executionId;
  fixture.values[5] = 'FAILED';
  fixture.values[6] = 'V1_SLATE_WORKER_INCOMPLETE';
  fixture.acknowledge.mockRejectedValue(new Error('The failed acquisition could not be verified. Tracking remains in place.'));
  findButton(NBAHostedAcquisition(props), 'Verify settlement and unlock selector')!.props.onClick!();
  await vi.waitFor(() => expect(fixture.setters[7]).toHaveBeenCalledWith(
    'The failed acquisition could not be verified. Tracking remains in place.'));
  expect(storage.removeItem).not.toHaveBeenCalled();
  expect(storage.setItem).not.toHaveBeenCalled();
  expect(fixture.authorize).not.toHaveBeenCalled();
});