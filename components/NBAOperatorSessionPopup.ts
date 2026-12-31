const LOOPBACK_ORIGIN = 'http://127.0.0.1:43128';
const TIMEOUT_MS = 15_000;

function waitForPopup(popup: Window, ready: boolean, afterListen?: () => void): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => finish(new Error('Local operator window did not respond.')), TIMEOUT_MS);
    function finish(error?: Error, value?: unknown) {
      window.clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      if (error) reject(error); else resolve(value);
    }
    function onMessage(event: MessageEvent) {
      if (event.origin !== LOOPBACK_ORIGIN || event.source !== popup || !event.data
        || typeof event.data !== 'object') return;
      if (event.data.type === 'deepside-operator-error') {
        finish(new Error('Local operator identity verification failed.'));
      } else if (ready && event.data.type === 'deepside-operator-ready') {
        finish();
      } else if (!ready && event.data.type === 'deepside-operator-grant') {
        const grant = event.data.grant;
        if (!grant || typeof grant !== 'object' || Array.isArray(grant)
          || Object.keys(grant).sort().join(',') !== 'payload,signature'
          || typeof grant.payload !== 'string' || grant.payload.length > 4096
          || typeof grant.signature !== 'string' || !/^[a-f0-9]{64}$/.test(grant.signature)) {
          finish(new Error('Local operator identity verification failed.'));
        } else finish(undefined, grant);
      }
    }
    window.addEventListener('message', onMessage);
    try { afterListen?.(); }
    catch { finish(new Error('Local operator window could not be contacted.')); }
  });
}

// Must be invoked directly by the click handler so popup blockers can recognize the gesture.
export async function activateNBAOperatorViaPopup() {
  const popup = window.open(`${LOOPBACK_ORIGIN}/popup`, '_blank', 'popup,width=440,height=240');
  if (!popup) throw new Error('Allow the local operator verification window and try again.');
  try {
    await waitForPopup(popup, true);
    const challengeResponse = await fetch('/api/nba/operator-session', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'challenge' }) });
    if (!challengeResponse.ok) throw new Error('Operator session is unavailable.');
    const challenge = await challengeResponse.json();
    const grant = await waitForPopup(popup, false, () => {
      popup.postMessage({ type: 'deepside-operator-challenge', challenge }, LOOPBACK_ORIGIN);
    });
    const response = await fetch('/api/nba/operator-session', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'activate', grant }) });
    if (!response.ok) throw new Error('Operator activation was rejected.');
  } finally {
    popup.close();
  }
}
