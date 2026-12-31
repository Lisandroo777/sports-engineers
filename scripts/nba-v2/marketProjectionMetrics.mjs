export function marketProjectionMetrics(predictions) {
  const markets = [...new Set(predictions.map(row => row.market))];
  return Object.fromEntries(markets.map(market => {
    const rows = predictions.filter(row => row.market === market);
    const mae = rows.reduce((sum, row) => sum + row.error, 0) / rows.length;
    const rmse = Math.sqrt(rows.reduce((sum, row) => sum + row.signedError ** 2, 0) / rows.length);
    const bias = rows.reduce((sum, row) => sum + row.signedError, 0) / rows.length;
    return [market, { count: rows.length, mae, rmse, bias }];
  }));
}
