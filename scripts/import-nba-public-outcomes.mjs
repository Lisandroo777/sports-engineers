import fs from 'node:fs';
import crypto from 'node:crypto';

const summaryDir='reports/nba-v2/public-history-backfill';
const report=JSON.parse(fs.readFileSync(`${summaryDir}/report.json`,'utf8'));
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const out=[];
for(const item of report.summaryFiles){
  const bytes=fs.readFileSync(item.path);
  if(sha(bytes)!==item.sha256) throw new Error(`NBA_OUTCOME_HASH_MISMATCH:${item.espnId}`);
  const summary=JSON.parse(bytes.toString('utf8'));
  const competition=summary.header?.competitions?.[0];
  if(competition?.status?.type?.completed!==true||competition?.status?.type?.state!=='post'||competition?.status?.type?.name!=='STATUS_FINAL')throw new Error(`NBA_OUTCOME_NOT_FINAL:${item.espnId}`);
  for(const team of summary.boxscore?.players??[])for(const group of team.statistics??[])for(const athlete of group.athletes??[]){
    const labels=group.labels??group.names??[];const map={};labels.forEach((label,index)=>map[label]=athlete.stats?.[index]);
    const name=athlete.athlete?.displayName;if(!name)continue;
    const number=value=>value==null||value==='--'?null:Number.parseFloat(String(value));
    const parseThree=value=>typeof value==='string'?Number.parseInt(value.split('-')[0],10):null;
    const row={espnGameId:item.espnId,tipoff:item.tipoff,playerName:name,
      minutes:number(map.MIN),points:number(map.PTS),rebounds:number(map.REB),assists:number(map.AST),threes:parseThree(map['3PT']),
      steals:number(map.STL),blocks:number(map.BLK),turnovers:number(map.TO),sourceSignature:item.sha256};
    out.push(row);
  }
}
out.sort((a,b)=>a.espnGameId.localeCompare(b.espnGameId)||a.playerName.localeCompare(b.playerName));
const outPath='reports/nba-v2/public-outcome-ledger.json';fs.writeFileSync(outPath,JSON.stringify({schema:'deepside-nba-public-outcome-ledger/1',generatedAt:new Date().toISOString(),source:'ESPN_PUBLIC_COMPLETED_SUMMARIES',providerRequests:0,games:new Set(out.map(row=>row.espnGameId)).size,playerGameRows:out.length,rows:out},null,2)+'\n',{mode:0o600});
console.log(JSON.stringify({outPath,games:new Set(out.map(row=>row.espnGameId)).size,playerGameRows:out.length,providerRequests:0},null,2));
