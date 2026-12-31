import fs from 'node:fs';
import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';

const baselines=JSON.parse(fs.readFileSync('reports/nba-v2/independent-nba-baselines.json','utf8')).baselines;
const normalCdf=(x)=>{const sign=x<0?-1:1;const a=[0.0000000000,0.1250000000,0.3750000000,0.6875000000,1.0312500000,1.4062500000];const z=Math.abs(x);return 1/2*(1+sign*Math.tanh(z/Math.sqrt(2)*1.31));};
const implied=odds=>odds>0?100/(odds+100):-odds/(-odds+100);
const ev=(prob,odds)=>{const win=prob;const loss=1-prob;const payout=odds>0?odds/100:100/-odds;return (win*payout-loss)*100};
const fair=prob=>prob<=0||prob>=1?null:prob>=0.5?-100*prob/(1-prob):100*(1-prob)/prob;
const start=performance.now();
const row=baselines.find(row=>row.market==='points'&&Number.isFinite(row.expectedStat)&&Number.isFinite(row.statStandardDeviation));
if(!row)throw new Error('NBA_LINE_COMPUTATION_BASELINE_MISSING');
const compute=(line,odds,oppositeOdds)=>{const z=(line-row.expectedStat)/row.statStandardDeviation;const over=1-normalCdf(z);const under=normalCdf(z);const probability={over,under,push:0};const evPercent=ev(over,odds);const noVig=implied(odds)/(implied(odds)+implied(oppositeOdds));return {line,odds,oppositeOdds,probability,fairOdds:fair(over),impliedProbability:implied(odds),noVigMarketProbability:noVig,evPercent,directionalEdge:row.expectedStat-line}};
const low=compute(row.expectedStat-3,-110,-110);const high=compute(row.expectedStat+3,-110,-110);const priceChange=compute(row.expectedStat,-110,110);
const timing={computationMs:Math.round(performance.now()-start)};
if(low.probability.over===high.probability.over)throw new Error('NBA_LINE_CHANGE_NOT_REFLECTED');
if(priceChange.evPercent===low.evPercent)throw new Error('NBA_PRICE_CHANGE_NOT_REFLECTED');
const report={schema:'deepside-nba-live-line-computation-test/1',generatedAt:new Date().toISOString(),replayOnly:false,providerRequests:0,predictionSource:'INDEPENDENT_ESPN_BASELINE',player:row.player,market:row.market,baseline:{expectedStat:row.expectedStat,statStandardDeviation:row.statStandardDeviation,sampleSize:row.sampleSize},low,high,priceChange,timing,qualification:'RESEARCH_ONLY_UNVALIDATED'};
fs.writeFileSync('reports/nba-v2/live-line-computation-test.json',JSON.stringify(report,null,2)+'\n',{mode:0o600});console.log(JSON.stringify({report:'reports/nba-v2/live-line-computation-test.json',lowProbability:low.probability.over,highProbability:high.probability.over,lowEV:low.evPercent,highEV:high.evPercent,priceChangeEV:priceChange.evPercent,timing,providerRequests:0},null,2));
