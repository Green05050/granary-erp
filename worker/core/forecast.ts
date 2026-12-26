// Demand forecasting and stock planning. Pure functions, no database.
//
// The forecast is simple exponential smoothing: next week's demand is a weighted average of
// past weeks in which recent weeks count for more. The weight (alpha) is chosen per product
// by trying a range of values and keeping the one that would have predicted the past best.
//
// The reorder point then answers: how low can stock go before we must order, given how long
// the supplier takes and how unpredictable demand is?
//
//   reorder point = expected demand during the lead time + safety stock
//   safety stock  = z x forecast error x sqrt(lead time in weeks)
//
// z comes from the service level: the share of order cycles in which you are willing to
// promise not to run out. A higher service level means more safety stock.

export type Forecast = {
  /** Expected demand for next week. */
  weekly: number;
  /** Typical size of the forecast's error in a week (root mean squared error). */
  error: number;
  /** The smoothing weight that fitted this product best. */
  alpha: number;
};

const ALPHAS = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9];

/** `history` is weekly demand, oldest first. */
export function forecastDemand(history: number[]): Forecast {
  if (history.length < 2 || history.every((d) => d === 0)) return { weekly: history[0] ?? 0, error: 0, alpha: ALPHAS[2] };
  let best: Forecast & { sse: number } = { weekly: 0, error: 0, alpha: 0, sse: Infinity };
  for (const alpha of ALPHAS) {
    let level = history[0];
    let sse = 0;
    for (let t = 1; t < history.length; t++) {
      const miss = history[t] - level; // what happened minus what we would have predicted
      sse += miss * miss;
      level += alpha * miss;
    }
    if (sse < best.sse) best = { weekly: Math.max(0, level), error: Math.sqrt(sse / (history.length - 1)), alpha, sse };
  }
  return { weekly: best.weekly, error: best.error, alpha: best.alpha };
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
  forecast: Forecast,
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
