export const LEGACY_ACQUISITION_NAMESPACE = 'deepside:odds:auto:v2:';
export const ISOLATED_ACQUISITION_NAMESPACE = 'deepside:odds:coordinator:v1:';
export const LEGACY_ACQUISITION_RETIRED_IDENTITY = 'deepside-legacy-retired-v1';

export type AcquisitionNamespace = typeof LEGACY_ACQUISITION_NAMESPACE | typeof ISOLATED_ACQUISITION_NAMESPACE;

export function acquisitionNamespace(): AcquisitionNamespace {
  const configured = process.env.DEEPSIDE2_ACQUISITION_LEDGER;
  if (!configured) return LEGACY_ACQUISITION_NAMESPACE;
  if (configured === 'isolated-v1') return ISOLATED_ACQUISITION_NAMESPACE;
  throw new Error('Invalid acquisition ledger selection.');
}
