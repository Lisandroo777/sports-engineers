import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export const NBA_PREVIEW_BRIDGE_BRANCHES = Object.freeze({
  website: 'deepside-nba-website-bridge-20261228',
  coordinator: 'deepside-nba-coordinator-isolated-20261228',
});

const websiteOrigin = 'https://deepside-nba-web-20261227.vercel.app';
const coordinatorOrigin = 'https://deepside-nba-coordinator-20261227.vercel.app';
const isolatedNamespace = 'deepside:odds:coordinator:v1:';
const endpointFingerprint = '4619abafafd41d081990aa79f4f93e28d04aa55ca22ad3a12c06b4be935f054b';

export const NBA_PREVIEW_BRIDGE_CONFIG = Object.freeze({
  website: Object.freeze({
    DEEPSIDE2_COORDINATOR_BRIDGE_ENABLED: 'true',
    DEEPSIDE2_COORDINATOR_BRIDGE_URL: `${coordinatorOrigin}/api/nba/research/coordinator-bridge`,
    DEEPSIDE2_COORDINATOR_BRIDGE_ORIGIN_SHA256: createHash('sha256').update(coordinatorOrigin).digest('hex'),
    DEEPSIDE2_COORDINATOR_WEBSITE_ORIGIN: websiteOrigin,
    DEEPSIDE2_COORDINATOR_RUNTIME: 'false',
    DEEPSIDE2_HOSTED_COORDINATOR_ENABLED: 'false',
    DEEPSIDE2_ACQUISITION_LEDGER: 'isolated-v1',
    DEEPSIDE_SHARED_ACQUISITION_LEDGER_NAMESPACE: isolatedNamespace,
    DEEPSIDE_SHARED_ACQUISITION_LEDGER_ENDPOINT_SHA256: endpointFingerprint,
    NBA_V1_HOSTED_SLATE_WORKER_ENABLED: 'false',
    NBA_FULL_SLATE_PAID_RESEARCH: 'false',
    NBA_ODDS_AUTO_REFRESH: 'false',
    ODDS_AUTO_REFRESH: 'false',
    ODDS_ALLOW_PAID_REFRESH: 'false',
    NBA_PROSPECTIVE_COLLECTION_ENABLED: 'false',
  }),
  coordinator: Object.freeze({
    DEEPSIDE2_COORDINATOR_BRIDGE_ENABLED: 'false',
    DEEPSIDE2_COORDINATOR_WEBSITE_ORIGIN: websiteOrigin,
    DEEPSIDE2_COORDINATOR_RUNTIME: 'true',
    DEEPSIDE2_HOSTED_COORDINATOR_ENABLED: 'true',
    DEEPSIDE2_ACQUISITION_LEDGER: 'isolated-v1',
    DEEPSIDE_SHARED_ACQUISITION_LEDGER_NAMESPACE: isolatedNamespace,
    DEEPSIDE_SHARED_ACQUISITION_LEDGER_ENDPOINT_SHA256: endpointFingerprint,
    NBA_V1_HOSTED_SLATE_WORKER_ENABLED: 'true',
    NBA_V1_DURABLE_WORKER_SEARCH: 'true',
    NBA_V1_FINDER_WORKER_HANDOFF: 'true',
    NBA_FULL_SLATE_PAID_RESEARCH: 'true',
    NBA_ODDS_AUTO_REFRESH: 'false',
    ODDS_AUTO_REFRESH: 'false',
    ODDS_ALLOW_PAID_REFRESH: 'false',
    NBA_PROSPECTIVE_COLLECTION_ENABLED: 'false',
  }),
});

const deploymentSecrets = {
  website: ['DEEPSIDE2_COORDINATOR_BRIDGE_SECRET', 'DEEPSIDE2_COORDINATOR_PROTECTION_BYPASS',
    'PAID_RESEARCH_OPERATOR_SECRET', 'KV_REST_API_URL', 'KV_REST_API_TOKEN'],
  coordinator: ['DEEPSIDE2_COORDINATOR_BRIDGE_SECRET', 'DEEPSIDE2_COORDINATOR_PROTECTION_BYPASS',
    'THE_ODDS_API_KEY', 'PAID_RESEARCH_OPERATOR_SECRET', 'KV_REST_API_URL', 'KV_REST_API_TOKEN'],
};

const deploymentBindings = {
  website: {
    NBA_OPERATOR_SESSIONS_ENABLED: 'true',
    NBA_OPERATOR_VERCEL_USERNAME: 'lisandroo777',
    NBA_OPERATOR_VERCEL_USER_ID: 'F8cWoMql0tqKB80Bpx4ua5Aa',
  },
  coordinator: {
    NBA_OPERATOR_SESSIONS_ENABLED: 'true',
    NBA_OPERATOR_VERCEL_USERNAME: 'lisandroo777',
    NBA_OPERATOR_VERCEL_USER_ID: 'F8cWoMql0tqKB80Bpx4ua5Aa',
  },
};

export function inferBridgeDeploymentRole(env) {
  if (env.NBA_PREVIEW_DEPLOYMENT_CONFIG_ROLE === 'website'
    || env.NBA_PREVIEW_DEPLOYMENT_CONFIG_ROLE === 'coordinator') return env.NBA_PREVIEW_DEPLOYMENT_CONFIG_ROLE;
  return Object.entries(NBA_PREVIEW_BRIDGE_BRANCHES).find(([, branch]) => env.VERCEL_GIT_COMMIT_REF === branch)?.[0] ?? null;
}

export function validatePreviewBridgeDeploymentConfig(role, env) {
  if (!(role in NBA_PREVIEW_BRIDGE_CONFIG)) throw new Error('NBA_PREVIEW_CONFIG_ROLE_INVALID');
  if (env.VERCEL !== '1' || env.VERCEL_ENV !== 'preview') throw new Error('NBA_PREVIEW_CONFIG_TARGET_INVALID');
  const expectedBranch = NBA_PREVIEW_BRIDGE_BRANCHES[role];
  if (env.VERCEL_GIT_COMMIT_REF && env.VERCEL_GIT_COMMIT_REF !== expectedBranch) {
    throw new Error('NBA_PREVIEW_CONFIG_BRANCH_INVALID');
  }
  for (const [key, value] of Object.entries(NBA_PREVIEW_BRIDGE_CONFIG[role])) {
    if (env[key] !== value) throw new Error(`NBA_PREVIEW_CONFIG_VALUE_INVALID:${key}`);
  }
  for (const [key, value] of Object.entries(deploymentBindings[role])) {
    if (env[key] !== value) throw new Error(`NBA_PREVIEW_CONFIG_VALUE_INVALID:${key}`);
  }
  for (const key of deploymentSecrets[role]) {
    if (typeof env[key] !== 'string' || env[key].length < 16 || /\s|\[(?:SENSITIVE|REDACTED)\]/i.test(env[key])) {
      throw new Error('NBA_PREVIEW_CONFIG_SECRET_BINDING_MISSING');
    }
  }
  if (role === 'website' && (env.THE_ODDS_API_KEY?.trim() || env.ODDS_API_KEY?.trim())) {
    throw new Error('NBA_PREVIEW_WEBSITE_PROVIDER_KEY_FORBIDDEN');
  }
  return { role, branch: expectedBranch, checkedVariables: Object.keys(NBA_PREVIEW_BRIDGE_CONFIG[role]).length,
    secretBindingsPresent: true, providerKeyPresent: role === 'coordinator' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const requestedRole = process.argv[2] === '--role' ? process.argv[3] : null;
  if (requestedRole) {
    console.log(JSON.stringify({ status: 'NBA_PREVIEW_CONFIG_VALID', ...validatePreviewBridgeDeploymentConfig(requestedRole, process.env) }));
  } else if (process.env.VERCEL === '1' && process.env.VERCEL_ENV === 'preview') {
    const role = inferBridgeDeploymentRole(process.env);
    if (role) console.log(JSON.stringify({ status: 'NBA_PREVIEW_CONFIG_VALID', ...validatePreviewBridgeDeploymentConfig(role, process.env) }));
    else if (process.env.NBA_PREVIEW_DEPLOYMENT_CONFIG_ROLE || process.env.DEEPSIDE2_COORDINATOR_BRIDGE_ENABLED === 'true'
      || process.env.DEEPSIDE2_COORDINATOR_RUNTIME === 'true') throw new Error('NBA_PREVIEW_CONFIG_ROLE_UNRECOGNIZED');
    else console.log(JSON.stringify({ status: 'NBA_PREVIEW_CONFIG_NOT_APPLICABLE' }));
  } else {
    console.log(JSON.stringify({ status: 'NBA_PREVIEW_CONFIG_NOT_APPLICABLE' }));
  }
}