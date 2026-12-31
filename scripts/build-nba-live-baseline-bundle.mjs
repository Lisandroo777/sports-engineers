import fs from 'node:fs';
import crypto from 'node:crypto';

const planPath='/private/tmp/nba-authorized-2026-11-28-M7U91v/plan.json';
const source='reports/nba-v2/real-run-2026-11-28T06-42-14.720Z/real-finder-report.json';
const output='/private/tmp/nba-authorized-2026-11-28-M7U91v/pre-acquisition/baselines.json';
const plan=JSON.parse(fs.readFileSync(planPath,'utf8'));
const report=JSON.parse(fs.readFileSync(source,'utf8'));
const candidates=report.session?.candidates??[];
const games=new Map(plan.games.map(game=>[game.eventId,game]));
const baselines=new Map();
for(const candidate of candidates){
  const gameEntry=candidates.find(()=>true)?.candidateId?.split('|')[0];
  const eventId=candidate.candidateId.split('|')[0];
  const game=games.get(eventId);
  if(!game) throw new Error('NBA_BASELINE_GAME_NOT_BOUND');
  const key=JSON.stringify([candidate.playerId,candidate.player,game.gameId,candidate.market]);
  if(!baselines.has(key)) baselines.set(key,{playerId:candidate.playerId,player:candidate.player,team:candidate.team,
    opponent:candidate.opponent,gameId:game.gameId,eventId,scheduledStart:game.scheduledStart,
    market:candidate.market,modelVersion:candidate.nbaPrediction?.modelVersion??null,
    validationStatus:candidate.nbaPrediction?.validationStatus??null,
    replayProjection:candidate.projection??null,replayUncertainty:candidate.uncertainty??null,
    evidenceTimestamp:report.generatedAt,probabilityAvailable:candidate.nbaPrediction?.probabilities!=null,
    evAvailable:candidate.nbaPrediction?.expectedValuePercent!=null,quoteStatus:candidate.nbaPrediction?.quoteStatus??'UNAVAILABLE',
    readiness:'REPLAY_ONLY_NOT_FRESH'});
}
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const baselineRows=[...baselines.values()].sort((a,b)=>a.gameId.localeCompare(b.gameId)||a.player.localeCompare(b.player)||a.market.localeCompare(b.market));
const bytes=Buffer.from(JSON.stringify(baselineRows));
const bundle={schema:'deepside-nba-baseline-bundle/1',slateDate:plan.slateDate,generatedAt:new Date().toISOString(),replayOnly:true,
  sourceReportSha256:sha(fs.readFileSync(source)),planSha256:plan.planSha256,scopeSha256:plan.approvalScope.scopeSha256,
  baselinesSha256:sha(bytes),baselineCount:baselineRows.length,playerCount:new Set(baselineRows.map(row=>row.playerId)).size,
  marketCount:new Set(baselineRows.map(row=>row.market)).size,gameCount:new Set(baselineRows.map(row=>row.gameId)).size,
  readiness:'REPLAY_ONLY_NOT_READY_FOR_LIVE_ACQUISITION',baselines:baselineRows,
  blockers:['No fresh official injury refresh','No confirmed starting lineup','No fresh quote window','No independently recorded pregame model capture','No independent calibration approval']};
fs.writeFileSync(output,JSON.stringify(bundle,null,2)+'\n',{mode:0o600});
console.log(JSON.stringify({output,baselineCount:bundle.baselineCount,playerCount:bundle.playerCount,marketCount:bundle.marketCount,gameCount:bundle.gameCount,providerRequests:0,readiness:bundle.readiness},null,2));
