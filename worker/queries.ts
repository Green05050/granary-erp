// Read-side queries shared by more than one area of the API.
import { Row, addDays } from './core/ctx';
import { averageCost } from './core/engine';
import { forecastDemand, planStock } from './core/forecast';
import { all, first, today } from './db';

/** A product with what is on its way in and what is promised out. */
export const PRODUCT_LIST = `
  SELECT p.*, t.name tax_name, t.rate tax_rate, s.name supplier_name,
    COALESCE((SELECT SUM(l.qty - l.qty_moved) FROM order_lines l JOIN orders o ON o.id = l.order_id
      WHERE l.product_id = p.id AND o.kind = 'purchase' AND o.status IN ('draft','confirmed') AND l.qty > l.qty_moved), 0)
      + COALESCE((SELECT SUM(w.qty) FROM work_orders w WHERE w.product_id = p.id AND w.status = 'planned'), 0) on_order,
    COALESCE((SELECT SUM(l.qty - l.qty_moved) FROM order_lines l JOIN orders o ON o.id = l.order_id
      WHERE l.product_id = p.id AND o.kind = 'sale' AND o.status = 'confirmed' AND l.qty > l.qty_moved), 0) committed
  FROM products p LEFT JOIN tax_codes t ON t.id = p.tax_code_id LEFT JOIN partners s ON s.id = p.supplier_id`;

export async function getBom(db: D1Database, productId: string): Promise<Row | null> {
  const bom = await first(db, 'SELECT * FROM boms WHERE product_id = ?', productId);
  if (!bom) return null;
  const lines = await all(
    db,
    `SELECT bl.*, p.sku, p.name, p.uom, p.on_hand, p.stock_value, p.purchase_price FROM bom_lines bl
     JOIN products p ON p.id = bl.component_id WHERE bl.bom_id = ? ORDER BY bl.id`,
    bom.id,
  );
  for (const l of lines) l.unit_cost = averageCost(l);
  return { ...bom, lines, unit_cost: lines.reduce((s, l) => s + l.unit_cost * l.qty, 0) / bom.output_qty };
}

export const WEEKS_OF_HISTORY = 12;
const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * Weekly demand, a forecast and a suggested reorder point for every stock product (or just one).
 *
 * Demand normally means everything that left stock for a reason that will recur: deliveries to
 * customers plus use in production, less customer returns. With `customersOnly`, use in production
 * is left out; production planning needs that, because it works out component demand itself.
 */
export async function stockPlan(db: D1Database, opts: { productId?: string; customersOnly?: boolean } = {}) {
  const now = today();
  const only = opts.productId ? 'AND p.id = ?' : '';
  const args = opts.productId ? [opts.productId] : [];
  const uses = opts.customersOnly ? `m.ref_type = 'delivery'` : `m.ref_type IN ('delivery','work_order')`;
  const [products, demand, settings] = await Promise.all([
    all(db, `${PRODUCT_LIST} WHERE p.kind = 'stock' AND p.archived = 0 ${only} ORDER BY p.category, p.name`, ...args),
    all(db, `SELECT m.product_id, CAST((julianday(?) - julianday(m.date)) / 7 AS INTEGER) weeks_ago, -SUM(m.qty) qty
             FROM stock_moves m JOIN products p ON p.id = m.product_id
             WHERE m.date > ? AND ((m.qty < 0 AND ${uses}) OR m.ref_type = 'sale_return') ${only}
             GROUP BY 1, 2`, now, addDays(now, -WEEKS_OF_HISTORY * 7), ...args),
    first(db, "SELECT value FROM settings WHERE key='company'"),
  ]);
  const company = JSON.parse(settings?.value ?? '{}');
  const planning = { service_level: company.service_level ?? 0.95, cover_days: company.cover_days ?? 28 };
  const history = new Map<string, number[]>();
  for (const d of demand) {
    if (d.weeks_ago < 0 || d.weeks_ago >= WEEKS_OF_HISTORY) continue;
    if (!history.has(d.product_id)) history.set(d.product_id, Array(WEEKS_OF_HISTORY).fill(0));
    history.get(d.product_id)![WEEKS_OF_HISTORY - 1 - d.weeks_ago] = Math.max(0, Math.round(d.qty * 1000) / 1000); // oldest week first
  }
  return products.map((p) => {
    const weekly = history.get(p.id) ?? Array(WEEKS_OF_HISTORY).fill(0);
    const forecast = forecastDemand(weekly);
    return {
      id: p.id, sku: p.sku, name: p.name, category: p.category, uom: p.uom, manufactured: p.manufactured, supplier_name: p.supplier_name,
      on_hand: p.on_hand, on_order: p.on_order, committed: p.committed, lead_time_days: p.lead_time_days,
      reorder_point: p.reorder_point, reorder_qty: p.reorder_qty, weekly,
      forecast: round1(forecast.weekly), error: round1(forecast.error), method: forecast.method, method_label: forecast.label,
      scores: forecast.scores.map((s) => ({ ...s, error: round1(s.error), forecast: round1(s.forecast) })),
      ...planning, suggested: planStock(forecast, p as any, planning),
    };
  });
}

// ---------- Supplier performance ----------

const days = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

export type Scorecard = {
  id: string; name: string; city: string; orders: number; delivered: number; spend: number;
  on_time: number | null; in_one_delivery: number | null; days_late: number | null;
  quoted_lead: number | null; actual_lead: number | null; return_rate: number; score: number | null; grade: string;
};

/**
 * One row per supplier, measured from documents that already exist:
 *   on time          the last receipt of an order arrived on or before the date promised
 *   in one delivery  the whole order arrived in a single receipt
 *   returns          the value sent back for credit as a share of the value billed
 * The score weights these 50 / 20 / 30. A return rate of 10% or more scores nothing for quality.
 */
export async function supplierScorecard(db: D1Database): Promise<Scorecard[]> {
  const [suppliers, orders, billed] = await Promise.all([
    all(db, "SELECT id, name, city FROM partners WHERE kind = 'supplier' AND archived = 0 ORDER BY name"),
    all(db, `SELECT o.id, o.partner_id, o.date, o.due_date,
               (SELECT MAX(s.date) FROM shipments s WHERE s.order_id = o.id) last_receipt,
               (SELECT COUNT(*) FROM shipments s WHERE s.order_id = o.id) receipts,
               (SELECT COALESCE(SUM(l.qty), 0) FROM order_lines l JOIN products p ON p.id = l.product_id WHERE l.order_id = o.id AND p.kind = 'stock') ordered,
               (SELECT COALESCE(SUM(l.qty_moved), 0) FROM order_lines l WHERE l.order_id = o.id) received
             FROM orders o WHERE o.kind = 'purchase' AND o.status IN ('confirmed','done')`),
    all(db, `SELECT partner_id, SUM(CASE WHEN is_credit = 0 THEN subtotal ELSE 0 END) billed,
               SUM(CASE WHEN is_credit = 1 THEN subtotal ELSE 0 END) credited FROM invoices WHERE kind = 'bill' GROUP BY partner_id`),
  ]);
  const money = new Map(billed.map((b) => [b.partner_id, b]));
  return suppliers.map((s) => {
    const mine = orders.filter((o) => o.partner_id === s.id);
    const complete = mine.filter((o) => o.ordered > 0 && o.received >= o.ordered && o.last_receipt && o.due_date);
    const share = (n: number) => (complete.length ? n / complete.length : null);
    const avg = (f: (o: Row) => number) => (complete.length ? Math.round((complete.reduce((t, o) => t + f(o), 0) / complete.length) * 10) / 10 : null);
    const b = money.get(s.id);
    const onTime = share(complete.filter((o) => o.last_receipt <= o.due_date).length);
    const inOne = share(complete.filter((o) => o.receipts === 1).length);
    const returnRate = b?.billed ? b.credited / b.billed : 0;
    const score = onTime == null ? null : Math.round(100 * (0.5 * onTime + 0.2 * inOne! + 0.3 * Math.max(0, 1 - returnRate * 10)));
    return {
      id: s.id, name: s.name, city: s.city, orders: mine.length, delivered: complete.length, spend: (b?.billed ?? 0) - (b?.credited ?? 0),
      on_time: onTime, in_one_delivery: inOne, days_late: avg((o) => Math.max(0, days(o.due_date, o.last_receipt))),
      quoted_lead: avg((o) => days(o.date, o.due_date)), actual_lead: avg((o) => days(o.date, o.last_receipt)),
      return_rate: returnRate, score, grade: score == null ? '' : score >= 85 ? 'A' : score >= 70 ? 'B' : score >= 55 ? 'C' : 'D',
    };
  });
}

/**
 * Every supplier that can provide each product, with a recommendation.
 * The rule: buy from the cheapest supplier that is reliable enough (a score of 70 or more, or no
 * history yet). If none is reliable enough, buy from the most reliable.
 */
export async function sourcing(db: D1Database, productId?: string) {
  const where = productId ? 'WHERE sp.product_id = ?' : '';
  const [rows, scores] = await Promise.all([
    all(db, `SELECT sp.*, p.sku, p.name product_name, p.uom, p.supplier_id current_supplier_id, p.reorder_qty, s.name supplier_name
             FROM supplier_prices sp JOIN products p ON p.id = sp.product_id JOIN partners s ON s.id = sp.supplier_id
             ${where} ORDER BY p.category, p.name, sp.price`, ...(productId ? [productId] : [])),
    supplierScorecard(db),
  ]);
  const scoreOf = new Map(scores.map((s) => [s.id, s]));
  const byProduct = new Map<string, Row[]>();
  for (const r of rows) {
    const card = scoreOf.get(r.supplier_id);
    const row = { ...r, score: card?.score ?? null, grade: card?.grade ?? '', on_time: card?.on_time ?? null, actual_lead: card?.actual_lead ?? null, current: r.supplier_id === r.current_supplier_id };
    if (!byProduct.has(r.product_id)) byProduct.set(r.product_id, []);
    byProduct.get(r.product_id)!.push(row);
  }
  return [...byProduct.values()].map((options) => {
    const reliable = options.filter((o) => o.score == null || o.score >= 70);
    const pool = reliable.length ? reliable : options;
    const best = reliable.length
      ? pool.reduce((a, b) => (b.price < a.price ? b : a))
      : pool.reduce((a, b) => ((b.score ?? 0) > (a.score ?? 0) ? b : a));
    const current = options.find((o) => o.current) ?? null;
    return {
      product_id: options[0].product_id, sku: options[0].sku, name: options[0].product_name, uom: options[0].uom, reorder_qty: options[0].reorder_qty,
      options: options.map((o) => ({
        supplier_id: o.supplier_id, supplier_name: o.supplier_name, price: o.price, lead_time_days: o.lead_time_days,
        score: o.score, grade: o.grade, on_time: o.on_time, actual_lead: o.actual_lead, current: o.current, recommended: o === best,
      })),
      recommended_supplier_id: best.supplier_id,
      reason: reliable.length
        ? (options.length === 1 ? 'The only supplier on file.' : `Cheapest of the ${reliable.length === options.length ? '' : 'reliable '}suppliers on file.`)
        : 'No supplier scores 70 or more, so this is the most reliable.',
      saving_per_unit: current && current !== best ? current.price - best.price : 0,
    };
  });
}
