export function inspectAcquisitionInventorySafety(stores) {
  const problems = new Set(['DEPLOYED_SHARED_LEDGER_BINDING_NOT_INDEPENDENTLY_VERIFIED']);
  const outstanding = [];
  const seen = new Set();
  for (const store of stores) {
    for (const record of store.records ?? []) {
      const identity = JSON.stringify([store.endpointSHA256, store.namespace, record.key]);
      if (seen.has(identity)) continue;
      seen.add(identity);
      if (record.key.startsWith('deepside:odds:auto:v2:reservation:')) {
        problems.add('OUTSTANDING_RESERVATIONS');
        outstanding.push({ endpointSHA256: store.endpointSHA256, namespace: store.namespace,
          key: record.key, reason: 'RESERVATION_PRESENT' });
      }
      for (const field of ['pending', 'unknown']) {
        const value = record.fields?.[field];
        if (value === undefined) continue;
        if (!Number.isSafeInteger(value) || value < 0) {
          problems.add('INVALID_CREDIT_COUNTER');
          outstanding.push({ endpointSHA256: store.endpointSHA256, namespace: store.namespace,
            key: record.key, field, reason: 'INVALID_COUNTER' });
        } else if (value !== 0) {
          problems.add('PENDING_OR_UNKNOWN_CREDITS');
          outstanding.push({ endpointSHA256: store.endpointSHA256, namespace: store.namespace,
            key: record.key, field, credits: value, reason: 'NONZERO_COUNTER' });
        }
      }
    }
  }
  return { reasons: [...problems].sort(), outstanding,
    deployedSharedLedgerBinding: 'NOT_INDEPENDENTLY_VERIFIED',
    comparisonEvidence: 'LOCAL_CLIENT_SCANS_OF_CONFIGURED_CONNECTIONS_NOT_DEPLOYED_RUNTIME_ATTESTATION' };
}