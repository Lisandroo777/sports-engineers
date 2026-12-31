import base from './release-next-base';
export default { ...base, distDir: '.next', env: { ...base.env, ...{"ODDS_AUTO_REFRESH":"false","NBA_ODDS_AUTO_REFRESH":"false","ODDS_ALLOW_PAID_REFRESH":"false","NBA_PROSPECTIVE_COLLECTION_ENABLED":"false","PAID_RESEARCH_PRIVATE_DEPLOYMENT":"false","NBA_FULL_SLATE_PAID_RESEARCH":"false","NBA_V1_HOSTED_SYNTHETIC_PROOF":"false"} } };
