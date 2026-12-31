import fs from 'node:fs';
import crypto from 'node:crypto';

const nowArg=process.argv.find(arg=>arg.startsWith('--now='));
const nowMs=nowArg?Date.parse(nowArg.slice('--now='.length)):Date.now();
if(!Number.isFinite(nowMs))throw new Error('NBA_SCOPE_INVALID_NOW');
const slateDate=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(nowMs));
const dates=slateDate.replaceAll('-','');
const response=await fetch(`https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${dates}`,{headers:{accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(15000)});
if(!response.ok)throw new Error('NBA_SCOPE_SCOREBOARD_FAILED');
const bytes=Buffer.from(await response.arrayBuffer());const board=JSON.parse(bytes.toString('utf8'));
const eligible=[];const excluded=[];
for(const event of board.events??[]){
  const competition=event.competitions?.[0];const competitors=competition?.competitors??[];
  const home=competitors.find(row=>row.homeAway==='home')?.team;const away=competitors.find(row=>row.homeAway==='away')?.team;
  const status=event.status?.type;
  const tipoff=Date.parse(event.date);
  if(!/^\d+$/.test(String(event.id))||!home?.displayName||!away?.displayName||status?.name!=='STATUS_SCHEDULED'||status?.state!=='pre'||status?.completed!==false||!Number.isFinite(tipoff)){excluded.push({gameId:String(event.id),reason:'NOT_SCHEDULED_OR_IDENTITY_INVALID'});continue}
  const cutoff=tipoff-60*60*1000;
  if(cutoff<=nowMs){excluded.push({gameId:String(event.id),reason:'ACQUISITION_CUTOFF_REACHED'});continue}
  eligible.push({gameId:String(event.id),providerEventId:null,name:event.name,tipoff:new Date(tipoff).toISOString(),cutoff:new Date(cutoff).toISOString(),status:status.name,home:home.displayName,away:away.displayName});
}
eligible.sort((a,b)=>Date.parse(a.tipoff)-Date.parse(b.tipoff)||a.gameId.localeCompare(b.gameId));
const markets=['player_points','player_rebounds','player_assists','player_threes','player_blocks','player_steals','player_turnovers','player_points_rebounds_assists','player_points_rebounds','player_points_assists','player_rebounds_assists'];
const unsigned={schema:'deepside-nba-single-day-fresh-scope/1',observedAt:new Date(nowMs).toISOString(),slateDate,eligible,excluded,markets,regions:['us','us2'],oddsFormat:'american',maximumRequests:eligible.length,estimatedCreditsPerGame:eligible.length?22:0,estimatedMaximumCredits:eligible.length*22,retries:0,paidAuthorization:'NOT_GRANTED',scopeStatus:'PROVIDER_DISCOVERY_REQUIRED',scopeExpiration:'Unavailable until strict provider/ESPN matching creates a new approval scope'};
const scopeSha256=crypto.createHash('sha256').update(JSON.stringify(unsigned)).digest('hex');const report={...unsigned,scopeSha256};
const out='reports/nba-v2/single-day-fresh-scope.json';fs.writeFileSync(out,JSON.stringify(report,null,2)+'\n',{mode:0o600});console.log(JSON.stringify({out,slateDate,eligible:eligible.length,excluded:excluded.length,estimatedMaximumCredits:report.estimatedMaximumCredits,scopeSha256,paidRequests:0},null,2));
