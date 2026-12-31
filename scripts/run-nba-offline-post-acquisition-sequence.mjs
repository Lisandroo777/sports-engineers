import fs from 'node:fs';
import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';

const execution='/private/tmp/nba-authorized-2026-11-28-M7U91v/execution-638dbb85-c691-44e3-ad40-07f6f84b8cc1';
const baseline=JSON.parse(fs.readFileSync('/private/tmp/nba-authorized-2026-11-28-M7U91v/pre-acquisition/baselines.json','utf8'));
const timing={};
const mark=(name,start)=>timing[name]=Math.round(performance.now()-start);
const parseStart=performance.now();
const receiptFiles=fs.readdirSync(execution).filter(name=>name.endsWith('.provider-response.json')).sort();
const receipts=[];
for(const name of receiptFiles){const receipt=JSON.parse(fs.readFileSync(`${execution}/${name}`,'utf8'));const bytes=Buffer.from(receipt.bodyBase64,'base64');const sha=crypto.createHash('sha256').update(bytes).digest('hex');if(sha!==receipt.bodySha256)throw new Error('NBA_RECEIPT_HASH_MISMATCH');receipts.push({receipt,payload:JSON.parse(bytes.toString('utf8'))})}
mark('receiptParseAndHash',parseStart);
const baselineStart=performance.now();
const baselineKeys=new Set(baseline.baselines.map(row=>JSON.stringify([row.playerId,row.gameId,row.market])));mark('baselineLoadAndBind',baselineStart);
const computeStart=performance.now();
const replayMath=JSON.parse(fs.readFileSync("reports/nba-v2/real-replay-math-2026-11-28.json","utf8"));
const replayByKey=new Map(replayMath.rows.map(row=>[JSON.stringify([row.player,row.market,row.line,row.side,row.sportsbook]),row]));
const cards=[];let probabilityRows=0;let evRows=0;let qualified=0;
for(const row of replayMath.rows){if(row.probabilities!=null)probabilityRows+=1;if(row.evPercent!=null)evRows+=1;if(row.recommendationEligible===true)qualified+=1;if(row.quoteStatus==="STALE")continue;cards.push({candidateId:row.candidateId,player:row.player,market:row.market,line:row.line,side:row.side,sportsbook:row.sportsbook,disposition:"RESEARCH_ONLY"})}
mark('probabilityEVAndQualification',computeStart);
const publishStart=performance.now();
const report={schema:'deepside-nba-offline-post-acquisition-sequence/1',generatedAt:new Date().toISOString(),replayOnly:true,publishedAsCurrent:false,
  receiptCount:receipts.length,baselineCount:baseline.baselineCount,baselineKeys:baselineKeys.size,
  probabilityRows,evRows,qualified,cardCount:cards.length,providerRequests:0,paidRequests:0,timing,
  statuses:{probability:'PROBABILITIES_EXIST_IN_SAVED_REPLAY_REPORT',ev:'EV_NULL_FOR_STALE_REPLAY_QUOTES',qualification:'NO_LIVE_QUOTE_QUALIFICATION',publication:'STAGING_ONLY_REPLAY'}};
const reportPath='reports/nba-v2/offline-post-acquisition-sequence.json';fs.writeFileSync(reportPath,JSON.stringify(report,null,2)+'\n',{mode:0o600});mark('stagedPublication',publishStart);
console.log(JSON.stringify({reportPath,...report,timing},null,2));
