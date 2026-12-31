const usable = value => typeof value === 'string' && value.length >= 32
  && !/\[(SENSITIVE|REDACTED)\]/i.test(value);

const operatorSecretUsable = usable(process.env.PAID_RESEARCH_OPERATOR_SECRET);
const automationBypassSecretUsable = usable(process.env.VERCEL_AUTOMATION_BYPASS_SECRET);
console.log(JSON.stringify({
  observedAt: new Date().toISOString(),
  operatorSecretUsable,
  automationBypassSecretUsable,
  oddsKeyPresent: Boolean(process.env.THE_ODDS_API_KEY?.trim()),
  privateDeploymentAttested: process.env.PAID_RESEARCH_PRIVATE_DEPLOYMENT === 'true',
  legitimateRouteCredentialAvailable: operatorSecretUsable || automationBypassSecretUsable,
  paidRequests: 0,
}, null, 2));