import fs from "node:fs";
import crypto from "node:crypto";
const plan=JSON.parse(fs.readFileSync("/private/tmp/nba-authorized-2026-11-28-M7U91v/plan.json","utf8"));
const bundle=JSON.parse(fs.readFileSync("/private/tmp/nba-authorized-2026-11-28-M7U91v/pre-acquisition/baselines.json","utf8"));
const sha=value=>crypto.createHash("sha256").update(value).digest("hex");
if(bundle.planSha256!==plan.planSha256||bundle.scopeSha256!==plan.approvalScope.scopeSha256)throw new Error("NBA_BASELINE_SCOPE_MISMATCH");
if(bundle.replayOnly!==true||bundle.readiness!=="REPLAY_ONLY_NOT_READY_FOR_LIVE_ACQUISITION")throw new Error("NBA_BASELINE_FRESHNESS_MISMATCH");
if(bundle.baselineCount!==bundle.baselines.length||bundle.baselineCount<1)throw new Error("NBA_BASELINE_COUNT_MISMATCH");
const keys=new Set();let missingProjection=0;
for(const row of bundle.baselines){const key=JSON.stringify([row.playerId,row.gameId,row.market]);if(keys.has(key))throw new Error("NBA_BASELINE_DUPLICATE");keys.add(key);if(typeof row.evidenceTimestamp!=="string"||!Number.isFinite(Date.parse(row.evidenceTimestamp)))throw new Error("NBA_BASELINE_EVIDENCE_TIME_MISSING");if(row.replayProjection==null)missingProjection+=1}
const bytes=Buffer.from(JSON.stringify(bundle.baselines));if(bundle.baselinesSha256!==sha(bytes))throw new Error("NBA_BASELINE_HASH_MISMATCH");
console.log(JSON.stringify({status:"PASS",baselineCount:bundle.baselineCount,uniqueKeys:keys.size,missingProjection,providerRequests:0,replayOnly:true,liveAcquisitionReady:false},null,2));
