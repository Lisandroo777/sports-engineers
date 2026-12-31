export function nearTipoffFixture(now) {
  const tipoff = new Date(now + 3 * 3600000).toISOString();
  const parts = value => Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: true,
  }).formatToParts(new Date(value)).map(part => [part.type, part.value]));
  const report = parts(Math.floor(now / 60000) * 60000);
  const game = parts(now + 3 * 3600000);
  const date = `${game.year}-${game.month}-${game.day}`;
  const home = { id: '8', name: 'Detroit Pistons', displayName: 'Detroit Pistons', abbreviation: 'DET' };
  const away = { id: '2', name: 'Boston Celtics', displayName: 'Boston Celtics', abbreviation: 'BOS' };
  const players = Array.from({ length: 35 }, (_, index) => ({ id: String(1000 + index),
    fullName: `Synthetic Player ${index + 1}`, position: { abbreviation: 'G' }, team: index < 18 ? home : away }));
  const cells = [
    [`Injury Report: ${report.month}/${report.day}/${report.year.slice(-2)} ${report.hour}:${report.minute} ${report.dayPeriod}`, 10, 1800],
    ...['Game Date', 'Game Time', 'Matchup', 'Team', 'Player Name', 'Current Status', 'Reason']
      .map((text, index) => [text, 10 + index * 150, 1760]),
    ...players.filter((_, index) => index >= 9).flatMap(player => {
      const index = players.indexOf(player);
      return [`${game.month}/${game.day}/${game.year}`, `${game.hour}:${game.minute} ET`, 'BOS@DET',
        player.team.displayName, `Player ${index + 1}, Synthetic`, index <= 9 ? 'Available' : 'Out',
        index <= 9 ? 'None' : 'Injury'].map((text, column) => [text, 10 + column * 150, 1700 - index * 40]);
    }),
  ];
  const stream = cells.map(([text, left, top]) => `BT /F1 9 Tf ${left} ${top} Td (${text}) Tj ET`).join('\n');
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1200 1840] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`];
  let content = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((object, index) => { offsets.push(content.length); content += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = content.length;
  content += `xref\n0 6\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n `).join('\n')}\ntrailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  const reportUrl = `https://ak-static.cms.nba.com/referee/injury/Injury-Report_${report.year}-${report.month}-${report.day}_${report.hour}_${report.minute}${report.dayPeriod}.pdf`;
  return { date, tipoff, home, away, players, pdf: Buffer.from(content), reportUrl,
    indexUrl: 'https://www.nba.com/players/injury-report', index: Buffer.from(`<html><a href="${reportUrl}">report</a></html>`) };
}