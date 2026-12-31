export interface CalibrationRow {
  market: string;
  pOver: number;
  noVigOver: number;
  outcomeOver: number | null;
}

export interface CalibrationCoefficients {
  intercept: number;
  v2Weight: number;
  marketWeight: number;
  trainingRows: number;
}

const logit = (probability: number) => {
  const bounded = Math.min(0.995, Math.max(0.005, probability));
  return Math.log(bounded / (1 - bounded));
};
const sigmoid = (value: number) => 1 / (1 + Math.exp(-value));

function solve(matrix: number[][], gradient: number[]) {
  const augmented = matrix.map((row, index) => [...row, gradient[index]]);
  for (let column = 0; column < 3; column += 1) {
    const pivot = augmented[column][column];
    for (let entry = column; entry < 4; entry += 1) augmented[column][entry] /= pivot;
    for (let row = 0; row < 3; row += 1) if (row !== column) {
      const factor = augmented[row][column];
      for (let entry = column; entry < 4; entry += 1) augmented[row][entry] -= factor * augmented[column][entry];
    }
  }
  return augmented.map(row => row[3]);
}

export function fitCalibration(rows: CalibrationRow[]): Record<string, CalibrationCoefficients> {
  const byMarket: Record<string, CalibrationCoefficients> = {};
  for (const market of ['points', 'rebounds', 'assists']) {
    const data = rows.filter(row => row.market === market && row.outcomeOver != null);
    let weights = [0, 1, 0];
    for (let step = 0; step < 25; step += 1) {
      const gradient = [0, 0, 0];
      const hessian = [[1e-3, 0, 0], [0, 1e-3, 0], [0, 0, 1e-3]];
      for (const row of data) {
        const features = [1, logit(row.pOver), logit(row.noVigOver)];
        const probability = sigmoid(weights.reduce((sum, weight, index) => sum + weight * features[index], 0));
        for (let first = 0; first < 3; first += 1) {
          gradient[first] += (probability - row.outcomeOver!) * features[first];
          for (let second = 0; second < 3; second += 1) hessian[first][second] += probability * (1 - probability) * features[first] * features[second];
        }
      }
      const delta = solve(hessian, gradient);
      weights = weights.map((weight, index) => weight - delta[index]);
    }
    byMarket[market] = { intercept: weights[0], v2Weight: weights[1], marketWeight: weights[2], trainingRows: data.length };
  }
  return byMarket;
}

export function calibrated(coefficients: Record<string, CalibrationCoefficients>, row: CalibrationRow) {
  const coefficient = coefficients[row.market];
  return sigmoid(coefficient.intercept + coefficient.v2Weight * logit(row.pOver) + coefficient.marketWeight * logit(row.noVigOver));
}