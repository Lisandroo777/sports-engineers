import fs from 'node:fs';
import crypto from 'node:crypto';
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const reportPath='reports/nba-v2/public-history-backfill/report.json';
const report=JSON.parse(fs.readFileSync(reportPath,'utf8'));
for(const item of report.summaryFiles){
  const bytes=fs.readFileSync(item.path);
  const parsed=JSON.parse(bytes.toString('utf8'));
  const canonical=Buffer.from(`${JSON.stringify(parsed,null,2)}\n`);
  fs.writeFileSync(item.path,canonical,{mode:0o600});
  item.sha256=sha(canonical);
}
fs.writeFileSync(reportPath,JSON.stringify(report,null,2)+'\n',{mode:0o600});
console.log(JSON.stringify({summaryFiles:report.summaryFiles.length,providerRequests:0},null,2));
