// Bills of materials and work orders.
import { Hono } from 'hono';
import { AppError, Row, addDays, round3, uid } from '../core/ctx';
import { completeWorkOrder, createWorkOrder, inventoryAccount, postJournal } from '../core/engine';
import { MrpInput, planMrp } from '../core/mrp';
import { all, commit, dateOr, first, loadCtx, mustFind, need, today } from '../db';
import { getBom, stockPlan } from '../queries';
import { AppEnv, audit, body, can, trace } from '../http';

export const production = new Hono<AppEnv>();

production.get('/boms', async (c) => {
  const db = c.env.DB;
  const products = await all(db, 'SELECT p.id, p.sku, p.name, p.sale_price, p.on_hand, p.uom FROM boms b JOIN products p ON p.id = b.product_id ORDER BY p.name');
  return c.json(await Promise.all(products.map(async (p) => ({ product: p, bom: await getBom(db, p.id) }))));
});

production.put('/boms/:productId', async (c) => {
  can(c, 'stock');
  const db = c.env.DB;
  const b = await body(c);
  const ctx = await loadCtx(db);
  const product = ctx.product(c.req.param('productId'));
  if (product.kind !== 'stock') throw new AppError('Only stock items can have a bill of materials.');
  const lines: { component_id: string; qty: number }[] = (Array.isArray(b.lines) ? b.lines : []).filter((l: Row) => l.component_id && Number(l.qty) > 0);
  if (!lines.length) throw new AppError('Add at least one component.');
  for (const l of lines) {
    const comp = ctx.product(l.component_id);
    if (comp.id === product.id) throw new AppError('A product cannot be a component of itself.');
    if (comp.kind !== 'stock') throw new AppError(`${comp.name} is a service and cannot be a component.`);
  }
  const outputQty = Number(b.output_qty) > 0 ? round3(Number(b.output_qty)) : 1;
  const existing = await first(db, 'SELECT * FROM boms WHERE product_id = ?', product.id);
  const bomId = existing?.id ?? uid();
  if (existing) {
    ctx.raw('DELETE FROM bom_lines WHERE bom_id = ?', bomId);
    ctx.update('boms', existing, { output_qty: outputQty });
  } else {
    ctx.insert('boms', { id: bomId, product_id: product.id, output_qty: outputQty });
  }
  for (const l of lines) ctx.insert('bom_lines', { bom_id: bomId, component_id: l.component_id, qty: round3(Number(l.qty)) });
  if (!product.manufactured) {
    // The product now counts as finished goods, so move the value of any stock on hand to that account.
    const from = inventoryAccount(ctx, product);
    ctx.update('products', product, { manufactured: 1 });
    postJournal(ctx, today(), `${product.name} reclassified as finished goods`, { ref_type: 'manual', ref_id: product.id, ref_number: product.sku },
      [{ account_id: inventoryAccount(ctx, product), debit: product.stock_value }, { account_id: from, credit: product.stock_value }]);
  }
  await commit(db, ctx);
  audit(c, `Saved the bill of materials for ${product.name}`, product.sku, '/production/boms');
  return c.json({ ok: true });
});

production.get('/work-orders', async (c) =>
  c.json(
    await all(
      c.env.DB,
      `SELECT w.*, p.sku, p.name product_name, p.uom FROM work_orders w JOIN products p ON p.id = w.product_id
       ORDER BY CASE w.status WHEN 'planned' THEN 0 ELSE 1 END, w.date DESC, w.number DESC LIMIT 300`,
    ),
  ),
);

production.get('/work-orders/:id', async (c) => {
  const db = c.env.DB;
  const id = c.req.param('id');
  const wo = await mustFind(db, 'SELECT w.*, p.sku, p.name product_name, p.uom FROM work_orders w JOIN products p ON p.id = w.product_id WHERE w.id = ?', id, 'Work order');
  const [bom, tr] = await Promise.all([getBom(db, wo.product_id), trace(db, 'root_id = ?', id)]);
  const needs = (bom?.lines ?? []).map((l: Row) => {
    const needQty = round3((l.qty * wo.qty) / bom!.output_qty);
    return { component_id: l.component_id, sku: l.sku, name: l.name, uom: l.uom, need: needQty, on_hand: l.on_hand, short: round3(Math.max(0, needQty - l.on_hand)), est_cost: Math.round(needQty * l.unit_cost) };
  });
  return c.json({ work_order: wo, needs, trace: tr, today: today() });
});

production.post('/work-orders', async (c) => {
  can(c, 'stock');
  const db = c.env.DB;
  const b = await body(c);
  const ctx = await loadCtx(db);
  const productId = need(b.product_id, 'Product');
  if (!(await first(db, 'SELECT id FROM boms WHERE product_id = ?', productId))) throw new AppError('This product has no bill of materials yet.');
  const wo = createWorkOrder(ctx, productId, Number(b.qty), dateOr(b.date));
  await commit(db, ctx);
  audit(c, `Planned a work order for ${wo.qty} x ${ctx.product(productId).name}`, wo.number, `/production/work-orders/${wo.id}`);
  return c.json({ id: wo.id, number: wo.number });
});

production.post('/work-orders/:id/:action', async (c) => {
  can(c, 'stock');
  const db = c.env.DB;
  const b = await body(c);
  const wo = await mustFind(db, 'SELECT * FROM work_orders WHERE id=?', c.req.param('id'), 'Work order');
  const ctx = await loadCtx(db);
  const action = c.req.param('action');
  if (action === 'complete') {
    const bom = await mustFind(db, 'SELECT * FROM boms WHERE product_id=?', wo.product_id, 'Bill of materials');
    completeWorkOrder(ctx, wo, bom, await all(db, 'SELECT * FROM bom_lines WHERE bom_id=?', bom.id), dateOr(b.date));
  } else if (action === 'cancel') {
    if (wo.status !== 'planned') throw new AppError(`This work order is already ${wo.status}.`);
    ctx.update('work_orders', wo, { status: 'cancelled' });
  } else throw new AppError('Unknown action.', 404);
  await commit(db, ctx);
  audit(c, action === 'complete' ? 'Completed work order' : 'Cancelled work order', wo.number, `/production/work-orders/${wo.id}`);
  return c.json({ ok: true });
});

// ---------- Production plan (MRP) ----------

/** What to make and buy over the coming weeks so that forecast demand can be met. */
production.get('/production/plan', async (c) => {
  const db = c.env.DB;
  const weeks = Math.min(12, Math.max(4, Number(c.req.query('weeks')) || 6));
  const now = today();
  const [total, fromCustomers, bomLines, incoming, planned] = await Promise.all([
    stockPlan(db),                          // all demand: sets each item's safety stock
    stockPlan(db, { customersOnly: true }), // what customers buy: the demand MRP starts from
    all(db, 'SELECT b.product_id, bl.component_id, bl.qty, b.output_qty FROM bom_lines bl JOIN boms b ON b.id = bl.bom_id'),
    all(db, `SELECT l.product_id, o.due_date, SUM(l.qty - l.qty_moved) qty FROM order_lines l JOIN orders o ON o.id = l.order_id
             WHERE o.kind = 'purchase' AND o.status = 'confirmed' AND l.qty > l.qty_moved GROUP BY l.product_id, o.due_date`),
    all(db, "SELECT product_id, date, SUM(qty) qty FROM work_orders WHERE status = 'planned' GROUP BY product_id, date"),
  ]);
  const weekOf = (date: string | null) => Math.max(0, Math.floor((Date.parse(date ?? now) - Date.parse(now)) / (7 * 86_400_000)));
  const scheduled = new Map<string, number[]>();
  for (const r of [...incoming.map((i) => ({ id: i.product_id, date: i.due_date, qty: i.qty })), ...planned.map((w) => ({ id: w.product_id, date: w.date, qty: w.qty }))]) {
    const w = weekOf(r.date); // anything overdue is assumed to arrive this week
    if (w >= weeks) continue;
    if (!scheduled.has(r.id)) scheduled.set(r.id, Array(weeks).fill(0));
    scheduled.get(r.id)![w] += r.qty;
  }
  const sold = new Map(fromCustomers.map((p) => [p.id, p.forecast]));
  const inputs: MrpInput[] = total.map((p) => ({
    id: p.id, sku: p.sku, name: p.name, uom: p.uom, manufactured: !!p.manufactured, supplier_name: p.supplier_name,
    on_hand: p.on_hand, safety_stock: p.suggested.safety_stock, lot_size: p.reorder_qty, lead_time_days: p.lead_time_days,
    weekly_demand: sold.get(p.id) ?? 0, scheduled: scheduled.get(p.id) ?? Array(weeks).fill(0),
    components: bomLines.filter((b) => b.product_id === p.id).map((b) => ({ id: b.component_id, qty: b.qty / b.output_qty })),
  }));
  const plan = planMrp(inputs, weeks);
  // Leave out items with nothing happening, so the screen shows only what needs attention.
  const active = plan.rows.filter((r) => r.demand.some(Boolean) || r.dependent.some(Boolean) || r.planned.some(Boolean) || r.scheduled.some(Boolean));
  return c.json({ today: now, weeks: Array.from({ length: weeks }, (_, i) => addDays(now, i * 7)), rows: active, actions: plan.actions });
});
