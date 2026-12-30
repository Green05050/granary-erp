// Customers and suppliers, products and stock, orders, invoices, bills and credit notes.
import { Hono } from 'hono';
import { AppError, Row, addDays, uid } from '../core/ctx';
import { followOrder } from '../core/crm';
import {
  adjustStock, cancelOrder, confirmOrder, createOrder, createWorkOrder, creditInvoice, invoiceOrder, payInvoice,
  setOrderLines, shipOrder,
} from '../core/engine';
import { all, clip, commit, dateOr, first, loadCtx, mustFind, need, today } from '../db';
import { AppEnv, Ctxt, audit, body, can, int, trace } from '../http';
import { PRODUCT_LIST, getBom, sourcing, stockPlan, supplierScorecard } from '../queries';

export const trading = new Hono<AppEnv>();

/** Paging for long lists: ?limit=50&offset=100. The reply carries the total so the screen can offer "show more". */
const page = (c: Ctxt) => ({
  limit: Math.min(2000, Math.max(1, Number(c.req.query('limit')) || 60)),
  offset: Math.max(0, Number(c.req.query('offset')) || 0),
  q: (c.req.query('q') ?? '').trim().slice(0, 60),
});

// What is still owed on a document, signed so that credit notes count against the balance.
const OWED = `CASE WHEN i.is_credit = 1 THEN -(i.total - i.paid) ELSE i.total - i.paid - i.credited END`;

// ---------- Customers and suppliers ----------

trading.get('/partners', async (c) => {
  const kind = c.req.query('kind') === 'supplier' ? 'supplier' : 'customer';
  return c.json(
    await all(
      c.env.DB,
      `SELECT p.*,
         COALESCE((SELECT SUM(${OWED}) FROM invoices i WHERE i.partner_id = p.id AND i.status = 'open'), 0) balance,
         COALESCE((SELECT SUM(${OWED}) FROM invoices i WHERE i.partner_id = p.id AND i.status = 'open' AND i.is_credit = 0 AND i.due_date < ?), 0) overdue,
         (SELECT COUNT(*) FROM orders o WHERE o.partner_id = p.id AND o.status <> 'cancelled') order_count,
         COALESCE((SELECT SUM(CASE WHEN i.is_credit = 1 THEN -i.subtotal ELSE i.subtotal END) FROM invoices i WHERE i.partner_id = p.id), 0) lifetime
       FROM partners p WHERE p.kind = ? AND p.archived = 0 ORDER BY p.name`,
      today(), kind,
    ),
  );
});

trading.get('/partners/:id', async (c) => {
  const db = c.env.DB;
  const id = c.req.param('id');
  const partner = await mustFind(db, 'SELECT * FROM partners WHERE id=?', id, 'Contact');
  const [deals, orders, invoices] = await Promise.all([
    all(db, `SELECT d.id, d.number, d.title, d.stage, d.created_date, COALESCE(o.subtotal, d.value) value FROM deals d LEFT JOIN orders o ON o.id = d.order_id
             WHERE d.partner_id=? ORDER BY d.created_date DESC, d.number DESC`, id),
    all(db, 'SELECT id, kind, number, date, status, total FROM orders WHERE partner_id=? ORDER BY date DESC, number DESC LIMIT 50', id),
    all(db, 'SELECT id, kind, is_credit, number, date, due_date, status, total, paid, credited FROM invoices WHERE partner_id=? ORDER BY date DESC, number DESC LIMIT 50', id),
  ]);
  return c.json({ partner, deals, orders, invoices, today: today() });
});

const partnerFields = (b: Row) => ({
  name: need(b.name, 'Name', 120), contact: clip(b.contact, 'Contact', 120), email: clip(b.email, 'Email', 200), phone: clip(b.phone, 'Phone', 40),
  city: clip(b.city, 'Town', 80), terms_days: Math.min(365, Math.max(0, int(b.terms_days ?? 30, 'Payment terms'))), notes: clip(b.notes, 'Notes', 1000),
});

trading.post('/partners', async (c) => {
  const b = await body(c);
  const kind = b.kind === 'supplier' ? 'supplier' : 'customer';
  can(c, kind === 'customer' ? 'sales' : 'purchasing');
  const f = partnerFields(b);
  const id = uid();
  await c.env.DB.prepare(
    'INSERT INTO partners (id, kind, name, contact, email, phone, city, terms_days, notes) VALUES (?,?,?,?,?,?,?,?,?)',
  ).bind(id, kind, f.name, f.contact, f.email, f.phone, f.city, f.terms_days, f.notes).run();
  audit(c, `Added ${kind} ${f.name}`, '', `/partners/${id}`);
  return c.json({ id });
});

trading.put('/partners/:id', async (c) => {
  const b = await body(c);
  const id = c.req.param('id');
  const partner = await mustFind(c.env.DB, 'SELECT kind FROM partners WHERE id=?', id, 'Contact');
  can(c, partner.kind === 'customer' ? 'sales' : 'purchasing');
  const f = partnerFields(b);
  await c.env.DB.prepare(
    'UPDATE partners SET name=?, contact=?, email=?, phone=?, city=?, terms_days=?, notes=?, archived=? WHERE id=?',
  ).bind(f.name, f.contact, f.email, f.phone, f.city, f.terms_days, f.notes, b.archived ? 1 : 0, id).run();
  audit(c, `Edited ${partner.kind} ${f.name}`, '', `/partners/${id}`);
  return c.json({ ok: true });
});

// ---------- Products and stock ----------

trading.get('/products', async (c) => c.json(await all(c.env.DB, `${PRODUCT_LIST} WHERE p.archived = 0 ORDER BY p.category, p.name`)));

trading.get('/products/:id', async (c) => {
  const db = c.env.DB;
  const id = c.req.param('id');
  const product = await mustFind(db, `${PRODUCT_LIST} WHERE p.id = ?`, id, 'Product');
  const [moves, bom, usedIn, plan, sources] = await Promise.all([
    all(db, 'SELECT * FROM stock_moves WHERE product_id=? ORDER BY date DESC, id DESC LIMIT 200', id),
    getBom(db, id),
    all(db, `SELECT p.id, p.sku, p.name, bl.qty, b.output_qty FROM bom_lines bl JOIN boms b ON b.id = bl.bom_id
             JOIN products p ON p.id = b.product_id WHERE bl.component_id = ?`, id),
    product.kind === 'stock' ? stockPlan(db, { productId: id }) : Promise.resolve([]),
    sourcing(db, id),
  ]);
  return c.json({ product, moves, bom, used_in: usedIn, plan: plan[0] ?? null, sourcing: sources[0] ?? null });
});

const productFields = (b: Row) => ({
  sku: need(b.sku, 'SKU', 40).toUpperCase(), name: need(b.name, 'Name', 120), category: clip(b.category, 'Category', 60), uom: clip(b.uom, 'Unit', 20) || 'each',
  sale_price: Math.max(0, int(b.sale_price ?? 0, 'Sale price')), purchase_price: Math.max(0, int(b.purchase_price ?? 0, 'Purchase price')),
  tax_code_id: b.tax_code_id || null, supplier_id: b.supplier_id || null, expense_account_id: b.expense_account_id || null,
  reorder_point: Math.max(0, Number(b.reorder_point) || 0), reorder_qty: Math.max(0, Number(b.reorder_qty) || 0),
  lead_time_days: Math.min(365, Math.max(1, Math.round(Number(b.lead_time_days)) || 7)),
});

trading.post('/products', async (c) => {
  can(c, 'stock', 'purchasing');
  const b = await body(c);
  const f = productFields(b);
  const id = uid();
  await c.env.DB.prepare(
    `INSERT INTO products (id, sku, name, kind, category, uom, sale_price, purchase_price, tax_code_id, supplier_id, expense_account_id, reorder_point, reorder_qty, lead_time_days)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).bind(id, f.sku, f.name, b.kind === 'service' ? 'service' : 'stock', f.category, f.uom, f.sale_price, f.purchase_price,
    f.tax_code_id, f.supplier_id, f.expense_account_id, f.reorder_point, f.reorder_qty, f.lead_time_days).run();
  audit(c, `Added product ${f.name}`, f.sku, `/inventory/products/${id}`);
  return c.json({ id });
});

trading.put('/products/:id', async (c) => {
  can(c, 'stock', 'purchasing');
  const b = await body(c);
  const f = productFields(b);
  const id = c.req.param('id');
  await c.env.DB.prepare(
    `UPDATE products SET sku=?, name=?, category=?, uom=?, sale_price=?, purchase_price=?, tax_code_id=?, supplier_id=?,
       expense_account_id=?, reorder_point=?, reorder_qty=?, lead_time_days=?, archived=? WHERE id=?`,
  ).bind(f.sku, f.name, f.category, f.uom, f.sale_price, f.purchase_price, f.tax_code_id, f.supplier_id,
    f.expense_account_id, f.reorder_point, f.reorder_qty, f.lead_time_days, b.archived ? 1 : 0, id).run();
  audit(c, `Edited product ${f.name}`, f.sku, `/inventory/products/${id}`);
  return c.json({ ok: true });
});

trading.get('/stock/moves', async (c) => {
  const { limit, offset, q } = page(c);
  const where = q ? 'WHERE p.name LIKE ? OR p.sku LIKE ? OR m.ref_number LIKE ?' : '';
  const args = q ? [`%${q}%`, `%${q}%`, `%${q}%`] : [];
  const [rows, count] = await Promise.all([
    all(c.env.DB, `SELECT m.*, p.sku, p.name product_name, p.uom FROM stock_moves m JOIN products p ON p.id = m.product_id
                   ${where} ORDER BY m.date DESC, m.id DESC LIMIT ? OFFSET ?`, ...args, limit, offset),
    first(c.env.DB, `SELECT COUNT(*) n FROM stock_moves m JOIN products p ON p.id = m.product_id ${where}`, ...args),
  ]);
  return c.json({ rows, total: count?.n ?? 0 });
});

trading.post('/stock/adjust', async (c) => {
  can(c, 'stock');
  const b = await body(c);
  const ctx = await loadCtx(c.env.DB);
  const p = ctx.product(need(b.product_id, 'Product'));
  const number = adjustStock(
    ctx, p, Number(b.qty), dateOr(b.date), clip(b.reason, 'Reason', 120) || 'Stock count',
    b.unit_cost == null || b.unit_cost === '' ? undefined : int(b.unit_cost, 'Unit cost'),
  );
  await commit(c.env.DB, ctx);
  audit(c, `Adjusted stock of ${p.name} by ${Number(b.qty) > 0 ? '+' : ''}${Number(b.qty)}`, number, `/inventory/products/${p.id}`);
  return c.json({ number });
});

/** Turns reorder suggestions into draft purchase orders (one per supplier) and planned work orders. */
trading.post('/stock/reorder', async (c) => {
  can(c, 'purchasing', 'stock');
  const b = await body(c);
  const items: { product_id: string; qty: number }[] = Array.isArray(b.items) ? b.items : [];
  if (!items.length) throw new AppError('Choose at least one product to reorder.');
  const ctx = await loadCtx(c.env.DB);
  const bySupplier = new Map<string, { product_id: string; qty: number }[]>();
  const created: { type: string; id: string; number: string }[] = [];
  for (const it of items) {
    const p = ctx.product(it.product_id);
    if (p.manufactured) {
      const wo = createWorkOrder(ctx, p.id, it.qty, today());
      created.push({ type: 'work_order', id: wo.id, number: wo.number });
    } else {
      if (!p.supplier_id) throw new AppError(`${p.name} has no supplier. Set one on the product first.`);
      if (!bySupplier.has(p.supplier_id)) bySupplier.set(p.supplier_id, []);
      bySupplier.get(p.supplier_id)!.push(it);
    }
  }
  for (const [supplier, lines] of bySupplier) {
    // Expected when the slowest item on the order should arrive.
    const lead = Math.max(...lines.map((l) => ctx.product(l.product_id).lead_time_days || 0));
    const { order } = createOrder(ctx, 'purchase', { partner_id: supplier, date: today(), due_date: addDays(today(), lead) }, lines);
    created.push({ type: 'purchase', id: order.id, number: order.number });
  }
  await commit(c.env.DB, ctx);
  audit(c, 'Created replenishment orders', created.map((x) => x.number).join(', '), '/inventory/reorder');
  return c.json({ created });
});

// ---------- Demand forecast and stock planning ----------

// The forecast and reorder-point maths live in core/forecast.ts; the query that feeds them is in queries.ts.

trading.get('/stock/forecast', async (c) => c.json(await stockPlan(c.env.DB)));

/** Sets the chosen products' reorder points and quantities to the forecast's suggestion. */
trading.post('/stock/forecast/apply', async (c) => {
  can(c, 'stock', 'purchasing');
  const b = await body(c);
  const ids = new Set<string>(Array.isArray(b.product_ids) ? b.product_ids : []);
  const rows = (await stockPlan(c.env.DB)).filter((r) => ids.has(r.id));
  if (!rows.length) throw new AppError('Choose at least one product.');
  const db = c.env.DB;
  await db.batch(rows.map((r) => db.prepare('UPDATE products SET reorder_point = ?, reorder_qty = ? WHERE id = ?').bind(r.suggested.reorder_point, r.suggested.reorder_qty, r.id)));
  audit(c, `Set reorder points from the forecast for ${rows.length} ${rows.length === 1 ? 'product' : 'products'}`, '', '/inventory/reorder');
  return c.json({ updated: rows.length });
});

// ---------- Orders: sales and purchases ----------

/** Checks the customer or supplier on an order exists and is the right kind. */
async function orderPartner(db: D1Database, id: unknown, kind: string): Promise<string> {
  const want = kind === 'sale' ? 'customer' : 'supplier';
  const partner = await first(db, 'SELECT id, kind FROM partners WHERE id = ?', need(id, want === 'customer' ? 'Customer' : 'Supplier'));
  if (!partner) throw new AppError(`That ${want} does not exist.`, 404);
  if (partner.kind !== want) throw new AppError(want === 'customer' ? 'Sales orders need a customer, not a supplier.' : 'Purchase orders need a supplier, not a customer.');
  return partner.id;
}

trading.get('/orders', async (c) => {
  const kind = c.req.query('kind') === 'purchase' ? 'purchase' : 'sale';
  const { limit, offset, q } = page(c);
  const status = c.req.query('status') ?? 'all';
  const filter = status === 'open' ? "AND o.status IN ('draft','confirmed')" : ['done', 'cancelled'].includes(status) ? `AND o.status = '${status}'` : '';
  const search = q ? 'AND (o.number LIKE ? OR p.name LIKE ?)' : '';
  const args = [kind, ...(q ? [`%${q}%`, `%${q}%`] : [])];
  const [rows, count] = await Promise.all([
    all(
      c.env.DB,
      `SELECT o.*, p.name partner_name,
         COALESCE((SELECT SUM(l.qty) FROM order_lines l JOIN products pr ON pr.id = l.product_id WHERE l.order_id = o.id AND pr.kind = 'stock'), 0) qty_stock,
         COALESCE((SELECT SUM(l.qty_moved) FROM order_lines l WHERE l.order_id = o.id), 0) qty_moved,
         COALESCE((SELECT SUM(l.qty) FROM order_lines l WHERE l.order_id = o.id), 0) qty_total,
         COALESCE((SELECT SUM(l.qty_invoiced) FROM order_lines l WHERE l.order_id = o.id), 0) qty_invoiced
       FROM orders o JOIN partners p ON p.id = o.partner_id WHERE o.kind = ? ${filter} ${search}
       ORDER BY o.date DESC, o.number DESC LIMIT ? OFFSET ?`,
      ...args, limit, offset,
    ),
    first(c.env.DB, `SELECT COUNT(*) n FROM orders o JOIN partners p ON p.id = o.partner_id WHERE o.kind = ? ${filter} ${search}`, ...args),
  ]);
  return c.json({ rows, total: count?.n ?? 0 });
});

trading.get('/orders/:id', async (c) => {
  const db = c.env.DB;
  const id = c.req.param('id');
  const order = await mustFind(
    db, `SELECT o.*, p.name partner_name, p.terms_days, p.city partner_city, p.email partner_email
         FROM orders o JOIN partners p ON p.id = o.partner_id WHERE o.id = ?`, id, 'Order');
  const [deal, lines, shipments, invoices, payments, tr] = await Promise.all([
    first(db, 'SELECT id, number, title FROM deals WHERE order_id = ?', id),
    all(db, `SELECT l.*, p.sku, p.kind product_kind, p.uom, p.on_hand FROM order_lines l JOIN products p ON p.id = l.product_id
             WHERE l.order_id = ? ORDER BY l.line_no`, id),
    all(db, `SELECT s.*, (SELECT SUM(qty) FROM shipment_lines WHERE shipment_id = s.id) qty,
               (SELECT SUM(value) FROM shipment_lines WHERE shipment_id = s.id) value
             FROM shipments s WHERE s.order_id = ? ORDER BY s.date, s.number`, id),
    all(db, 'SELECT * FROM invoices WHERE order_id = ? ORDER BY date, number', id),
    all(db, `SELECT pay.*, i.number invoice_number FROM payments pay JOIN invoices i ON i.id = pay.invoice_id
             WHERE i.order_id = ? ORDER BY pay.date, pay.number`, id),
    trace(db, 'root_id = ?', id),
  ]);
  return c.json({ order, deal, lines, shipments, invoices, payments, trace: tr, today: today() });
});

trading.post('/orders', async (c) => {
  const b = await body(c);
  const kind = b.kind === 'purchase' ? 'purchase' : 'sale';
  can(c, kind === 'sale' ? 'sales' : 'purchasing');
  const ctx = await loadCtx(c.env.DB);
  const { order } = createOrder(
    ctx, kind,
    { partner_id: await orderPartner(c.env.DB, b.partner_id, kind), date: dateOr(b.date), due_date: b.due_date ? dateOr(b.due_date) : null, notes: clip(b.notes, 'Notes', 500) },
    Array.isArray(b.lines) ? b.lines : [],
  );
  if (b.confirm) confirmOrder(ctx, order);
  await commit(c.env.DB, ctx);
  audit(c, `Created ${kind === 'sale' ? 'sales' : 'purchase'} order${b.confirm ? ' and confirmed it' : ''}`, order.number, `/orders/${order.id}`);
  return c.json({ id: order.id, number: order.number });
});

trading.put('/orders/:id', async (c) => {
  const db = c.env.DB;
  const b = await body(c);
  const order = await mustFind(db, 'SELECT * FROM orders WHERE id=?', c.req.param('id'), 'Order');
  can(c, order.kind === 'sale' ? 'sales' : 'purchasing');
  const ctx = await loadCtx(db);
  ctx.update('orders', order, {
    partner_id: await orderPartner(db, b.partner_id, order.kind), date: dateOr(b.date),
    due_date: b.due_date ? dateOr(b.due_date) : null, notes: clip(b.notes, 'Notes', 500),
  });
  setOrderLines(ctx, order, Array.isArray(b.lines) ? b.lines : []);
  ctx.raw('DELETE FROM order_lines WHERE order_id = ?', order.id);
  await commit(db, ctx);
  audit(c, 'Edited order', order.number, `/orders/${order.id}`);
  return c.json({ id: order.id });
});

trading.post('/orders/:id/:action', async (c) => {
  const db = c.env.DB;
  const b = await body(c);
  const id = c.req.param('id');
  const order = await mustFind(db, 'SELECT o.*, p.terms_days FROM orders o JOIN partners p ON p.id = o.partner_id WHERE o.id=?', id, 'Order');
  const lines = await all(db, 'SELECT * FROM order_lines WHERE order_id=? ORDER BY line_no', id);
  const sale = order.kind === 'sale';
  const desk = sale ? 'sales' : 'purchasing';
  const ctx = await loadCtx(db);
  let result: Row | undefined;
  let did: string;
  // Each step belongs to a different role: the person who takes the order is not the one who ships it or bills it.
  switch (c.req.param('action')) {
    case 'confirm': can(c, desk); confirmOrder(ctx, order); did = 'Confirmed order'; break;
    case 'cancel': can(c, desk); cancelOrder(ctx, order, lines); did = 'Cancelled order'; break;
    case 'ship':
      can(c, 'stock');
      result = shipOrder(ctx, order, lines, dateOr(b.date), b.qtys && typeof b.qtys === 'object' ? b.qtys : undefined);
      did = sale ? `Delivered goods for ${order.number}` : `Received goods for ${order.number}`;
      break;
    case 'invoice':
      can(c, 'finance');
      result = invoiceOrder(ctx, order, lines, dateOr(b.date), order.terms_days, clip(b.partner_ref, 'Reference', 60));
      did = sale ? `Invoiced ${order.number}` : `Recorded supplier bill for ${order.number}`;
      break;
    default: throw new AppError('Unknown action.', 404);
  }
  // An order that began as a deal in the CRM takes the deal with it when it is confirmed or cancelled.
  const deal = await first(db, 'SELECT * FROM deals WHERE order_id = ?', id);
  if (deal) followOrder(ctx, deal, order, today(), c.get('user')!.name);
  await commit(db, ctx);
  audit(c, did, result?.number ?? order.number, `/orders/${id}`);
  return c.json({ ok: true, id: result?.id, number: result?.number });
});

// ---------- Invoices, bills, credit notes and payments ----------

trading.get('/invoices', async (c) => {
  const kind = c.req.query('kind') === 'bill' ? 'bill' : 'invoice';
  const { limit, offset, q } = page(c);
  const now = today();
  const filters: Record<string, string> = {
    open: "AND i.status = 'open'", overdue: `AND i.status = 'open' AND i.is_credit = 0 AND i.due_date < '${now}'`,
    paid: "AND i.status = 'paid'", credits: 'AND i.is_credit = 1',
  };
  const filter = filters[c.req.query('status') ?? ''] ?? '';
  const search = q ? 'AND (i.number LIKE ? OR p.name LIKE ? OR o.number LIKE ?)' : '';
  const args = [kind, ...(q ? [`%${q}%`, `%${q}%`, `%${q}%`] : [])];
  const from = `FROM invoices i JOIN partners p ON p.id = i.partner_id JOIN orders o ON o.id = i.order_id WHERE i.kind = ? ${filter} ${search}`;
  const [rows, summary] = await Promise.all([
    all(c.env.DB, `SELECT i.*, ${OWED} owing, p.name partner_name, o.number order_number ${from} ORDER BY i.date DESC, i.number DESC LIMIT ? OFFSET ?`, ...args, limit, offset),
    first(c.env.DB, `SELECT COUNT(*) n, COALESCE(SUM(${OWED}), 0) owing ${from}`, ...args),
  ]);
  return c.json({ today: now, rows, total: summary?.n ?? 0, outstanding: summary?.owing ?? 0 });
});

trading.get('/invoices/:id', async (c) => {
  const db = c.env.DB;
  const id = c.req.param('id');
  const invoice = await mustFind(
    db, `SELECT i.*, p.name partner_name, p.city partner_city, p.email partner_email, o.number order_number,
           (SELECT number FROM invoices x WHERE x.id = i.credit_of) credit_of_number
         FROM invoices i JOIN partners p ON p.id = i.partner_id JOIN orders o ON o.id = i.order_id WHERE i.id = ?`, id, 'Invoice');
  const [lines, payments, credits, tr] = await Promise.all([
    all(db, `SELECT il.*, p.sku, p.uom, p.kind product_kind FROM invoice_lines il JOIN products p ON p.id = il.product_id WHERE il.invoice_id = ? ORDER BY il.id`, id),
    all(db, 'SELECT * FROM payments WHERE invoice_id = ? ORDER BY date, number', id),
    all(db, 'SELECT id, number, date, total, paid, status, reason FROM invoices WHERE credit_of = ? ORDER BY date, number', id),
    trace(db, `(ref_id = ? OR ref_id IN (SELECT id FROM payments WHERE invoice_id = ?) OR ref_id IN (SELECT id FROM invoices WHERE credit_of = ?))`, id, id, id),
  ]);
  return c.json({ invoice, lines, payments, credits, trace: tr, today: today() });
});

trading.post('/invoices/:id/pay', async (c) => {
  can(c, 'finance');
  const db = c.env.DB;
  const b = await body(c);
  const invoice = await mustFind(db, 'SELECT * FROM invoices WHERE id=?', c.req.param('id'), 'Invoice');
  const ctx = await loadCtx(db);
  const payment = payInvoice(ctx, invoice, dateOr(b.date), int(b.amount ?? invoice.total - invoice.paid - (invoice.is_credit ? 0 : invoice.credited), 'Amount'), String(b.method || 'Bank transfer'));
  await commit(db, ctx);
  audit(c, `${invoice.is_credit ? 'Recorded refund' : 'Recorded payment'} for ${invoice.number}`, payment.number, `/invoices/${invoice.id}`);
  return c.json({ id: payment.id, number: payment.number });
});

/** Credits part or all of an invoice or bill, optionally moving the goods back. */
trading.post('/invoices/:id/credit', async (c) => {
  const db = c.env.DB;
  const b = await body(c);
  const invoice = await mustFind(db, 'SELECT * FROM invoices WHERE id=?', c.req.param('id'), 'Invoice');
  const restock = !!b.restock;
  can(c, 'finance');
  const [lines, costs] = await Promise.all([
    all(db, 'SELECT * FROM invoice_lines WHERE invoice_id = ? ORDER BY id', invoice.id),
    // What each order line cost per unit when it was delivered, so returned goods come back at that value.
    all(db, `SELECT sl.order_line_id, SUM(sl.value) * 1.0 / SUM(sl.qty) unit_cost FROM shipment_lines sl
             JOIN shipments s ON s.id = sl.shipment_id WHERE s.order_id = ? AND s.kind = 'delivery' GROUP BY sl.order_line_id`, invoice.order_id),
  ]);
  const ctx = await loadCtx(db);
  const credit = creditInvoice(
    ctx, invoice, lines,
    { date: dateOr(b.date), reason: need(b.reason, 'Reason', 120), restock, lines: Array.isArray(b.lines) ? b.lines.map((l: Row) => ({ line_id: Number(l.line_id), qty: Number(l.qty) })) : [] },
    new Map(costs.map((r) => [r.order_line_id, r.unit_cost])),
  );
  await commit(db, ctx);
  audit(c, `${invoice.kind === 'invoice' ? 'Issued credit note' : 'Recorded supplier credit'} against ${invoice.number}${restock ? ', goods returned' : ''}`, credit.number, `/invoices/${credit.id}`);
  return c.json({ id: credit.id, number: credit.number });
});


// ---------- Suppliers: performance and sourcing ----------

trading.get('/suppliers/scorecard', async (c) => c.json(await supplierScorecard(c.env.DB)));
trading.get('/suppliers/sourcing', async (c) => c.json(await sourcing(c.env.DB)));

/** Replaces the list of suppliers that can provide a product, with each one's price and lead time. */
trading.put('/products/:id/sources', async (c) => {
  can(c, 'purchasing', 'stock');
  const db = c.env.DB;
  const b = await body(c);
  const product = await mustFind(db, 'SELECT id, name, sku, kind, manufactured FROM products WHERE id = ?', c.req.param('id'), 'Product');
  const rows: Row[] = (Array.isArray(b.sources) ? b.sources : []).filter((r: Row) => r.supplier_id);
  const suppliers = new Set((await all(db, "SELECT id FROM partners WHERE kind = 'supplier'")).map((s) => s.id));
  const seen = new Set<string>();
  for (const r of rows) {
    if (!suppliers.has(r.supplier_id)) throw new AppError('One of those suppliers does not exist.');
    if (seen.has(r.supplier_id)) throw new AppError('Each supplier can only be listed once.');
    seen.add(r.supplier_id);
  }
  await db.batch([
    db.prepare('DELETE FROM supplier_prices WHERE product_id = ?').bind(product.id),
    ...rows.map((r) => db.prepare('INSERT INTO supplier_prices (id, product_id, supplier_id, price, lead_time_days) VALUES (?,?,?,?,?)')
      .bind(uid(), product.id, r.supplier_id, Math.max(0, int(r.price, 'Price')), Math.min(365, Math.max(1, Math.round(Number(r.lead_time_days)) || 7)))),
  ]);
  audit(c, `Updated the suppliers and prices for ${product.name}`, product.sku, `/inventory/products/${product.id}`);
  return c.json({ ok: true });
});

/** Makes one of a product's listed suppliers the one it is bought from, taking that supplier's price and lead time. */
trading.post('/products/:id/sources/use', async (c) => {
  can(c, 'purchasing');
  const db = c.env.DB;
  const b = await body(c);
  const id = c.req.param('id');
  const source = await first(db, `SELECT sp.*, s.name supplier_name, p.name product_name, p.sku FROM supplier_prices sp
    JOIN partners s ON s.id = sp.supplier_id JOIN products p ON p.id = sp.product_id WHERE sp.product_id = ? AND sp.supplier_id = ?`, id, String(b.supplier_id));
  if (!source) throw new AppError('That supplier is not listed for this product.', 404);
  await db.prepare('UPDATE products SET supplier_id = ?, purchase_price = ?, lead_time_days = ? WHERE id = ?')
    .bind(source.supplier_id, source.price, source.lead_time_days, id).run();
  audit(c, `Switched ${source.product_name} to ${source.supplier_name}`, source.sku, `/inventory/products/${id}`);
  return c.json({ ok: true });
});
