// Demand forecasting and stock planning. Pure functions, no database.
//
// Four forecasting methods are tried on each product's history, and the one that would have
// predicted the past best is used:
//
//   Naive                  next week = last week
//   Moving average         next week = the average of the last four weeks
//   Exponential smoothing  a weighted average in which recent weeks count for more
//   Holt's method          exponential smoothing that also tracks a trend up or down
//
// "Would have predicted best" is measured by walking through the history one week at a time,
// forecasting each week from the weeks before it, and comparing with what actually happened.
//
// The reorder point then answers: how low can stock go before we must order, given how long
// the supplier takes and how unpredictable demand is?
//
//   reorder point = expected demand during the lead time + safety stock
//   safety stock  = z x forecast error x sqrt(lead time in weeks)
//
// z comes from the service level: the share of order cycles in which you are willing to
// promise not to run out. A higher service level means more safety stock.

export type MethodScore = { method: string; label: string; error: number; forecast: number };

export type Forecast = {
  /** Expected demand for next week, from the winning method. */
  weekly: number;
  /** Typical size of that method's miss in a week (root mean squared error). */
  error: number;
  /** Which method won. */
  method: string;
  label: string;
  /** Every method's score, best first, so the choice can be shown and questioned. */
  scores: MethodScore[];
};

const ALPHAS = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9];
const BETAS = [0.1, 0.3, 0.5];
const WINDOW = 4;      // weeks in the moving average
const WARM_UP = 4;     // every method is scored on the weeks after these, so they are compared like for like

type Fit = { rmse: number; next: number };

/** Scores a method. `predict(t)` must return the forecast for week t using only weeks before t. */
function score(history: number[], predict: (t: number) => number, next: number): Fit {
  let sse = 0;
  let n = 0;
  for (let t = Math.min(WARM_UP, history.length - 1); t < history.length; t++) {
    const miss = history[t] - predict(t);
    sse += miss * miss;
    n++;
  }
  return { rmse: n ? Math.sqrt(sse / n) : 0, next: Math.max(0, next) };
}

function naive(h: number[]): Fit {
  return score(h, (t) => h[t - 1], h[h.length - 1]);
}

function movingAverage(h: number[]): Fit {
  const mean = (to: number) => {
    const from = Math.max(0, to - WINDOW);
    let sum = 0;
    for (let i = from; i < to; i++) sum += h[i];
    return sum / (to - from);
  };
  return score(h, mean, mean(h.length));
}

function smoothing(h: number[]): Fit {
  let best: Fit = { rmse: Infinity, next: 0 };
  for (const alpha of ALPHAS) {
    // levels[t] is the forecast for week t: the smoothed level after seeing weeks 0..t-1
    const levels = [h[0], h[0]];
    for (let t = 1; t < h.length; t++) levels.push(levels[t] + alpha * (h[t] - levels[t]));
    const fit = score(h, (t) => levels[t], levels[h.length]);
    if (fit.rmse < best.rmse) best = fit;
  }
  return best;
}

function holt(h: number[]): Fit {
  let best: Fit = { rmse: Infinity, next: 0 };
  for (const alpha of ALPHAS) {
    for (const beta of BETAS) {
      // After the first two weeks: the level is the latest week and the trend is the step between them.
      let level = h[1];
      let trend = h[1] - h[0];
      const forecasts = [h[0], h[0]]; // weeks 0 and 1 have no trend to go on
      for (let t = 2; t < h.length; t++) {
        const predicted = level + trend;
        forecasts.push(predicted);
        const newLevel = alpha * h[t] + (1 - alpha) * predicted;
        trend = beta * (newLevel - level) + (1 - beta) * trend;
        level = newLevel;
      }
      const fit = score(h, (t) => forecasts[t], level + trend);
      if (fit.rmse < best.rmse) best = fit;
    }
  }
  return best;
}

const METHODS: [key: string, label: string, run: (h: number[]) => Fit][] = [
  ['naive', 'Same as last week', naive],
  ['moving_average', 'Four-week average', movingAverage],
  ['smoothing', 'Exponential smoothing', smoothing],
  ['holt', 'Smoothing with trend', holt],
];

/** `history` is weekly demand, oldest first. */
export function forecastDemand(history: number[]): Forecast {
  if (history.length < 3 || history.every((d) => d === 0)) {
    const flat = history[history.length - 1] ?? 0;
    return { weekly: flat, error: 0, method: 'naive', label: METHODS[0][1], scores: [] };
  }
  const scores = METHODS.map(([method, label, run]) => {
    const fit = run(history);
    return { method, label, error: fit.rmse, forecast: fit.next };
  });
  // Lowest error wins. A more complex method must beat a simpler one by 2% to be preferred,
  // because with only a dozen weeks a tiny improvement is usually luck.
  let winner = scores[0];
  for (const s of scores.slice(1)) if (s.error < winner.error * 0.98) winner = s;
  return {
    weekly: winner.forecast, error: winner.error, method: winner.method, label: winner.label,
    scores: [...scores].sort((a, b) => a.error - b.error),
  };
}

export const SERVICE_LEVELS: Record<string, number> = { '0.9': 1.28, '0.95': 1.65, '0.98': 2.05, '0.99': 2.33 };

export type Plan = {
  safety_stock: number;
  reorder_point: number;
  reorder_qty: number;
  /** Days until stock runs out at the forecast rate; null when nothing is selling. */
  cover_days: number | null;
};

export function planStock(
  forecast: { weekly: number; error: number },
  product: { on_hand: number; lead_time_days: number },
  settings: { service_level: number; cover_days: number },
): Plan {
  const z = SERVICE_LEVELS[String(settings.service_level)] ?? SERVICE_LEVELS['0.95'];
  const leadWeeks = Math.max(1, product.lead_time_days) / 7;
  const safety = Math.ceil(z * forecast.error * Math.sqrt(leadWeeks));
  const daily = forecast.weekly / 7;
  return {
    safety_stock: safety,
    reorder_point: Math.ceil(forecast.weekly * leadWeeks + safety),
    reorder_qty: Math.ceil(daily * settings.cover_days),
    cover_days: daily > 0 ? Math.floor(product.on_hand / daily) : null,
  };
}
