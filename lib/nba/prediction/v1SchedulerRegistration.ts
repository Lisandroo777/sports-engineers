export function requireV1SchedulerRegistration(
  store: { manifest: (hash: string) => { registration: { windowStart: string } } },
  manifestHash: string,
  now: Date,
): void {
  if (!/^[a-f0-9]{64}$/.test(manifestHash) || !Number.isFinite(now.getTime())) {
    throw new Error('V1_SCHEDULER_REGISTRATION_INVALID');
  }
  const manifest = store.manifest(manifestHash);
  const start = Date.parse(manifest.registration.windowStart);
  if (!Number.isFinite(start) || now.getTime() < start) throw new Error('V1_SCHEDULER_WINDOW_NOT_OPEN');
}