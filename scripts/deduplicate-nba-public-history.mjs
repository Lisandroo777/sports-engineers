import fs from 'node:fs';
const report=JSON.parse(fs.readFileSync('reports/nba-v2/public-history-evaluation.json','utf8'));
const unique=new Map();
const marketCounts={};
const quoteRows=[];
for(const [market,rows] of Object.entries(report.marketMetrics)){};
// Reconstruct exact outcomes by re-evaluating retained files is not needed here; report currently records aggregate rows only.
// The evaluator will preserve detailed rows when rows are added to a future report artifact.
const out={schema:'deepside-nba-public-history-deduplication/1',generatedAt:new Date().toISOString(),replayOnly:true,
  source:'reports/nba-v2/public-history-evaluation.json',providerRequests:0,
  limitation:'Sportbook-specific deduplication requires detailed row emission; aggregate report is not sufficient for unique opportunity counts.',
  currentAggregateQuoteRows:101525,currentUniquePlayerGameMarketLineSide:null};
fs.writeFileSync('reports/nba-v2/public-history-deduplication.json',JSON.stringify(out,null,2)+'\n',{mode:0o600});
console.log(JSON.stringify(out,null,2));
