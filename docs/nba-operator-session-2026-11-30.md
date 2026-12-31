# NBA Operator Session: November 30

## Existing Hosted Synthetic Request Audit: 19:56 UTC

The operator-session workflow had successfully activated an eight-hour `nba-research-only` session earlier on the same deployment. The existing synthetic chat run identified in the transcript is `8b47d1e2-c24f-4d55-94c9-6d3b4fe972a1`. It was not resubmitted.

Vercel invocation logs show one `/api/ai/chat` POST at `2026-11-30T17:44:56.887Z`, HTTP 200, 68.388s. Its research-health record at `17:46:05Z` reports one request, one game found of seven scheduled, one failed game, zero validated picks and zero regular result cards; health `status: SUCCESS` denotes a completed request, not a fully researched slate. No `/api/nba/research/rankings` invocation followed in the available log window.

The browser's `deepside.ai-finder.session.v1` state is idle with no `researchSessionId`; recent/search state was not retained. The local Preview Redis configuration endpoint fingerprint `73f43d969a088490fc69e06f4a4f44d0f01b343064af0f728d7fe7ade276c6d8` differs from the deployment-reported Preview Redis endpoint fingerprint `4619abafafd41d081990aa79f4f93e28d04aa55ca22ad3a12c06b4be935f054b`. Preview URL/token are redacted by `env pull`, so no Preview Redis scan was attempted with local credentials. No rankings read was fabricated and the existing chat run was not repeated.

A read-only plan POST through the authenticated site at `2026-11-30T20:10Z` confirmed the unchanged exact scope: WAS/CHA ESPN `401910061`, provider `162f2ba4faa79fcb40684730850ad756`, three approved player markets, one request, six expected credits. Preview reports daily spent `0`, pending credits `0`, provider remaining `19308` with a current observation. The request was blocked with `PAID_RESEARCH_DISABLED`, as configured on this already-deployed Preview. No `/odds` call occurred.

This deployment-scoped paid gate cannot be changed in the running deployment. The user prohibits additional deployments, and this acquired deployment was specifically built with automatic/full-slate paid acquisition disabled. Therefore the previously authorized live request cannot be executed on this deployment without violating the no-additional-deployment restriction. No request was dispatched. At `20:10:46Z`, the original expiration `23:43Z` remained in the future, but the live scope is not operationally executable under the current deployment gate.

Preview `/api/odds/cache/status?refreshPreflight=1` confirms automatic refresh disabled, daily spent 0, pending 0, monthly uncertain not exposed there, provider balance stale, and `allowed: false`. Local ledger similarly reports zero daily/pending and zero unknown claims, but it is a different endpoint and cannot establish the authoritative Preview shared-budget state. Latest zero-credit discovery at `19:49:50Z` returned `x-requests-last: 0`, exact WAS–CHA event identity, and public evidence verification; the resulting six-game plan is not the approved scope and was not dispatched. The original acquisition authorization remains unused.

## Authorized Recovery Attempt: Original Unavailable

The user authorized synchronization of only the local broker credential to the existing Preview value, if securely recoverable. No hosted secret change or deployment was authorized.

Recovery checks:

- Known project-local environment stores contained only the existing `.env.local` operator credential, already proven inconsistent with the deployed signer. No alternate retained operator value was found. The existing user support directory contains acquisition claims and research archives, not an operator credential store; those research files were not searched for secrets.
- The supported environment API withheld the sensitive Preview value.
- `vercel env pull --deployment` failed because the deployment is READY and that operation expected INITIALIZING. This was an export failure, not evidence about credential equality.
- `vercel env pull --environment preview` succeeded, but returned the sensitive redaction placeholder rather than the original credential. It was never used as a credential or treated as a mismatch.
- Exports were generated under private temporary directories with restrictive umask, parsed in process memory, and removed immediately. No value was printed or logged. Local and hosted credentials remain unchanged.

The original Preview value cannot be recovered through the available supported paths. Synchronization did not occur. No activation, paid request, deployment or bypass was attempted during recovery.

### Minimum Preview-Only Rotation Plan: Approval Required

1. Generate one cryptographically random replacement operator signing value within a local secure process. Retain it only in that process or a dedicated mode-0600 Preview-broker credential file, not frontend code, logs, chat, source control or the shared local production credential configuration.
2. Update only the existing sensitive Preview-scoped `PAID_RESEARCH_OPERATOR_SECRET` entry. Leave the distinct Production-scoped entry and every production storage/protection setting untouched.
3. Use exactly the same new value for the local Preview broker. Test consistency through the signed server-bootstrap comparator; never print values or fingerprints of the credentials.
4. Create one additional private Preview deployment from the previously sanitized, build-verified application source, retaining Vercel Authentication, isolated Redis namespace, preview-only private Blob and disabled automatic/full-slate/recurring paid acquisition. A new deployment is necessary because the currently running deployment retains its old environment.
5. Verify the browser-bound activation, session persistence/revocation, denied unauthorized access, and actual hosted synthetic no-spend Finder-to-Blob-to-Redis-to-publication-to-session-to-rankings workflow before any live dispatch.
6. Only if the original WAS–CHA authorization is still within its unchanged window and every refreshed evidence/shared-budget/signed-scope gate passes, execute its one request with maximum six-credit application reservation and zero retries. Do not expand scope or force model qualification.

No step in this rotation plan has been executed. It requires explicit approval for both the Preview-only credential rotation and one additional Preview deployment. The original acquisition authorization remains unused, not duplicated or extended.

## Exact Hosted Diagnosis: 17:33 UTC

The user authorized secure comparison of the existing local and Preview operator signing credentials, but no credential or deployment change.

- Preview variable metadata confirms a distinct sensitive Preview-only `PAID_RESEARCH_OPERATOR_SECRET`; the supported environment API withheld its value. No mismatch was inferred from that redaction.
- A fresh bootstrap emitted by the deployed server was checked cryptographically in the local, origin-restricted broker process using the existing local operator credential. `validShape=true`, `browserChallengeMatches=true`, `notExpired=true`, but `localCredentialMatchesServerSignature=false`. No credential, bootstrap nonce or signature was printed or logged. Tests independently confirmed the comparator accepts a matching fixture key and rejects a different fixture key.
- Bootstrap cookie delivery is verified via supported `Network.getCookies` metadata: exact deployment host, root path, HttpOnly, Secure and SameSite=Strict. Cookie values were not returned in diagnostic output.
- A final real browser activation diagnostic confirmed challenge HTTP 200, broker HTTP 200, exact grant/payload key sets, pinned subject and username, matching deployment origin and challenge, valid hex signature shape, unexpired 120000ms grant window; hosted activation remained HTTP 403.
- Deployed configuration prerequisites pass, as demonstrated by challenge creation (which requires Preview mode, enabled session flag, pinned identity configuration, operator credential presence and configured durable KV).
- First failing activation condition: HMAC signature verification with the deployed signing credential. The browser grant is signed using the local credential, which does not verify the deployed server's bootstrap signature over the identical domain-separated input format. The existing credentials are inconsistent. The server verifies the grant signature before payload/bootstrap checks and before Redis activation.
- There is no Redis challenge registration in this design: the challenge is in a signed host-only bootstrap cookie. Redis grant-nonce consumption and session creation happen atomically only after signature and browser binding succeed. This rejection does not reach that Redis operation, so no Redis health or one-use-state success is claimed.

Minimal remediation without hosted changes or deployment: supply the existing Preview signing credential to the local broker's process environment, securely and without model-visible output. Updating the local credential requires user approval under the current no-credential-changes instruction; it does not require changing the hosted credential, production secrets or code. The Preview variable is sensitive/non-retrievable through the attempted API, so a securely retained original value is needed. If none exists, rotation of Preview-only credentials and a redeployment would require separate approval; neither has been performed.

Four broker tests and 47 session/route tests passed. No sportsbook request, credential change, deployment or bypass was made during this diagnosis. The local broker exited after its one-use diagnostic grant. Original acquisition authorization remains unused and subject to its unchanged 18:00–23:43 UTC window and all other prerequisites.

## Implemented

- Preview-only application sessions pinned to Vercel account ID `F8cWoMql0tqKB80Bpx4ua5Aa`, username `lisandroo777`.
- Browser-bound two-minute signed bootstrap and activation grants, exact-origin CSRF checks and atomic grant replay prevention.
- Random opaque host-only Secure, HttpOnly, SameSite=Strict cookie. Redis stores only the token hash and an eight-hour absolute-expiry record. DELETE revokes the record; failed deletion preserves the cookie so revocation can be retried.
- Original NBA chat/publication and rankings routes accept the research-only session. Paid authorization is unchanged and separately required. Research-only sessions do not authorize cross-sport session access or deletion.
- Original website has activation/status/revocation controls. A loopback-only one-shot local broker verifies the current Vercel CLI account before signing one browser-bound activation. The operator secret stays in the local server process and hosted server environment, not frontend code.

## Local Verification

63 session, route, original chat-to-actual-Finder/publication and saved-ranking tests passed. Three local broker tests passed, including concurrent requests allowing only one grant. Local integration includes expiry, revocation, tampering, foreign-origin rejection, grant replay rejection and publication mismatch failure. The exact sanitized source passed full Next production compilation, TypeScript and all 38 generated pages. Client scan checked 37 built artifacts with zero matches for locally available secret values. A targeted review found and prompted repairs for concurrent broker requests, failed-revocation credential retention and cross-sport session scope.

## Authorized Deployment

- Single authorized operator-session deployment: `dpl_FsL7wbBJKoYEJjWCUzmSzmhvVjbL`.
- URL: https://deepsidee-98amvvbh2-deepside.vercel.app/ai?sport=nba&date=2026-11-30
- State: READY. Vercel Authentication retained. No bypass created, production secrets changed, production deployment, subscription or recurring paid collection activated.
- Deployment-scoped session identity configuration is non-secret. Automatic/full-slate/recurring paid acquisition remains disabled.

## Hosted Verification Blocker

The authenticated user can open the new website and its operator control. Hosted challenge creation returns HTTP 200. The local broker verifies the pinned CLI account, signs one grant and exits. Hosted activation returns HTTP 403 with the sanitized rejection response; subsequent status is HTTP 401 and no operator session is issued.

Two distinct browser activation attempts reached the hosted rejection. The first local transport attempt failed before signing; this was not paid acquisition. Small server/client clock offset was observed, so the local broker now anchors the grant issue time to the server challenge start, preserving its original two-minute expiry; hosted rejection persists. The integration browser's cookie-metadata API is unsupported, so no cookie values or metadata were extracted.

The unresolved boundary is browser bootstrap delivery / activation signature validation, most likely a mismatch between the local broker credential and the existing Preview operator secret, but the generic hosted response does not establish that cause. Verify those credentials match through the operator's secure local environment; do not paste secret values into chat. Do not weaken the gate or redeploy without authorization.

Hosted Finder, Blob, Redis publication and saved rankings have not been verified through an activated operator session and are not claimed complete.

## Acquisition Remains Unused

WAS–CHA authorization remains exactly one event request, six-credit application reservation, zero retries, markets points/rebounds/assists, regions us/us2, game `401910061`, provider event `162f2ba4faa79fcb40684730850ad756`, window 18:00–23:43 UTC November 30. No sportsbook request or scheduler was armed.

Read-only shared ledger observation at approximately 17:17 UTC: zero daily spend, zero pending credits, zero monthly uncertain credits, no event/scope claim; monthly spend 374, provider remaining 5858 but stale. This is not a current dispatch authorization or a reservation. Fresh evidence, current shared balance, exact signed scope and verified hosted delivery still must pass before any dispatch.