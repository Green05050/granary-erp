// The posting engine: the business rules of the ERP.
//
// Each function takes a document, checks it is allowed, and records two things:
//   1. what happened to stock      -> stock_moves  (the stock ledger)
//   2. what happened to the money  -> journal_entries / journal_lines  (the general ledger)
//
// The entries each step posts:
//   Receive goods      Dr Inventory            Cr Goods received not invoiced
//   Supplier bill      Dr GRNI / Expense, VAT  Cr Accounts payable
//   Pay supplier       Dr Accounts payable     Cr Bank
//   Deliver goods      Dr Cost of goods sold   Cr Inventory        (at moving-average cost)
//   Customer invoice   Dr Accounts receivable  Cr Sales, VAT
//   Customer pays      Dr Bank                 Cr Accounts receivable
//   Finish work order  Dr Finished goods       Cr Inventory (components)
//   Credit note        Dr Sales, VAT           Cr Accounts receivable   (+ Dr Inventory, Cr COGS if goods come back)
//   Supplier credit    Dr Accounts payable     Cr Inventory, VAT        (goods sent back)

import { AppError, Ctx, Row, addDays, round3, uid } from './ctx';

export type JournalLine = { account_id: string; debit?: number; credit?: number; partner_id?: string | null };
type Ref = { ref_type: string; ref_id: string | null; ref_number: string | null; root_type?: string | null; root_id?: string | null };

// ---------- Dates ----------

/** Refuses dates that are plainly wrong. Orders use this; postings use checkPostingDate. */
export function checkDate(ctx: Ctx, date: string) {
  if (date < '2000-01-01') throw new AppError('That date is too far in the past.');
  if (ctx.today && date > addDays(ctx.today, 366)) throw new AppError('That date is more than a year away.');
}

/** Anything that reaches the ledgers must also fall after the lock date: closed books stay closed. */
export function checkPostingDate(ctx: Ctx, date: string) {
  checkDate(ctx, date);
  if (ctx.lockDate && date <= ctx.lockDate) {
    throw new AppError(`The books are closed up to ${ctx.lockDate}. Use a later date, or ask the owner to reopen the period.`);
  }
}

// ---------- General ledger ----------

export function postJournal(ctx: Ctx, date: string, memo: string, ref: Ref, lines: JournalLine[]): Row | null {
  checkPostingDate(ctx, date);
  const merged = new Map<string, { account_id: string; partner_id: string | null; debit: number; credit: number }>();
  let debits = 0;
  let credits = 0;
  for (const l of lines) {
    for (const side of ['debit', 'credit'] as const) {
      const amount = Math.round(l[side] ?? 0);
      if (amount < 0) throw new AppError('Journal amounts cannot be negative.');
      if (!amount) continue;
      const key = `${l.account_id}|${l.partner_id ?? ''}|${side}`;
      let m = merged.get(key);
      if (!m) merged.set(key, (m = { account_id: l.account_id, partner_id: l.partner_id ?? null, debit: 0, credit: 0 }));
      m[side] += amount;
      if (side === 'debit') debits += amount;
      else credits += amount;
    }
  }
  if (debits !== credits) {
    throw new AppError(`Entry does not balance: debits ${debits / 100} vs credits ${credits / 100}.`);
  }
  if (!merged.size) return null; // nothing of value happened

  const entry = ctx.insert('journal_entries', {
    id: uid(),
    number: ctx.next('je'),
    date,
    memo,
    ref_type: ref.ref_type,
    ref_id: ref.ref_id,
    ref_number: ref.ref_number,
    root_type: ref.root_type ?? null,
    root_id: ref.root_id ?? null,
  });
  for (const m of merged.values()) {
    ctx.insert('journal_lines', { entry_id: entry.id, account_id: m.account_id, debit: m.debit, credit: m.credit, partner_id: m.partner_id });
  }
  return entry;
}

// ---------- Stock ledger (moving-average cost) ----------

export const inventoryAccount = (ctx: Ctx, p: Row) => ctx.role(p.manufactured ? 'finished_goods' : 'inventory');
export const averageCost = (p: Row) => (p.on_hand > 0 ? p.stock_value / p.on_hand : p.purchase_price);

function stockIn(ctx: Ctx, p: Row, qty: number, value: number, date: string, ref: Ref, note = '') {
  checkPostingDate(ctx, date);
  ctx.update('products', p, { on_hand: round3(p.on_hand + qty), stock_value: p.stock_value + value });
  ctx.insert('stock_moves', { date, product_id: p.id, qty, value, ...fullRef(ref), note });
}

/** Takes stock out at the current average cost and returns the value removed. */
function stockOut(ctx: Ctx, p: Row, qty: number, date: string, ref: Ref, note = ''): number {
  checkPostingDate(ctx, date);
  if (qty > p.on_hand + 1e-9) {
    throw new AppError(`Not enough ${p.name} in stock: ${qty} needed, ${p.on_hand} on hand.`, 409);
  }
  const left = round3(p.on_hand - qty);
  // When the last unit leaves, take all remaining value so rounding never strands pennies.
  const value = left === 0 ? p.stock_value : Math.round((p.stock_value * qty) / p.on_hand);
  ctx.update('products', p, { on_hand: left, stock_value: p.stock_value - value });
  ctx.insert('stock_moves', { date, product_id: p.id, qty: -qty, value: -value, ...fullRef(ref), note });
  return value;
}

const fullRef = (r: Ref) => ({
  ref_type: r.ref_type, ref_id: r.ref_id, ref_number: r.ref_number, root_type: r.root_type ?? null, root_id: r.root_id ?? null,
});

export function adjustStock(ctx: Ctx, p: Row, delta: number, date: string, reason: string, unitCost?: number, counterRole = 'stock_adjust') {
  if (p.kind !== 'stock') throw new AppError('Only stock items can be adjusted.');
  delta = round3(delta);
  if (!delta) throw new AppError('Enter a quantity to add or remove.');
  const number = ctx.next('adj');
  const ref: Ref = { ref_type: 'adjustment', ref_id: p.id, ref_number: number };
  const inv = inventoryAccount(ctx, p);
  const adj = ctx.role(counterRole);
  if (delta > 0) {
    const value = Math.round(delta * (unitCost ?? averageCost(p)));
    stockIn(ctx, p, delta, value, date, ref, reason);
    postJournal(ctx, date, `Stock adjustment: ${p.name} (${reason})`, ref, [{ account_id: inv, debit: value }, { account_id: adj, credit: value }]);
  } else {
    const value = stockOut(ctx, p, -delta, date, ref, reason);
    postJournal(ctx, date, `Stock adjustment: ${p.name} (${reason})`, ref, [{ account_id: adj, debit: value }, { account_id: inv, credit: value }]);
  }
  return number;
}

// ---------- Orders (sales and purchases) ----------

export type LineInput = { product_id: string; qty: number; unit_price?: number | null; description?: string };
export type OrderInput = { partner_id: string; date: string; due_date?: string | null; notes?: string };

export function createOrder(ctx: Ctx, kind: 'sale' | 'purchase', h: OrderInput, items: LineInput[]) {
  checkDate(ctx, h.date);
  const order = ctx.insert('orders', {
    id: uid(),
    kind,
    number: ctx.next(kind === 'sale' ? 'so' : 'po'),
    partner_id: h.partner_id,
    date: h.date,
    due_date: h.due_date ?? null,
    status: 'draft',
    notes: h.notes ?? '',
    subtotal: 0,
    tax: 0,
    total: 0,
  });
  return { order, lines: setOrderLines(ctx, order, items) };
}

/** Builds the lines of a draft order and recalculates its totals. */
export function setOrderLines(ctx: Ctx, order: Row, items: LineInput[]): Row[] {
  if (order.status !== 'draft') throw new AppError('Only drafts can be edited.');
  if (!items.length) throw new AppError('Add at least one line.');
  let subtotal = 0;
  let tax = 0;
  const lines = items.map((it, i) => {
    const p = ctx.product(it.product_id);
    const qty = round3(Number(it.qty));
    if (!(qty > 0)) throw new AppError(`Quantity for ${p.name} must be more than zero.`);
    const unit_price = Math.round(it.unit_price ?? (order.kind === 'sale' ? p.sale_price : p.purchase_price));
    if (!(unit_price >= 0)) throw new AppError('Prices cannot be negative.');
    const tax_rate = ctx.taxRate(p);
    const amount = Math.round(qty * unit_price);
    // Money is held as whole pence in ordinary numbers, so keep well inside what they can represent exactly.
    if (qty > 1e9 || amount > 1e12) throw new AppError(`The line for ${p.name} is too large.`);
    subtotal += amount;
    tax += Math.round(amount * tax_rate);
    return ctx.insert('order_lines', {
      id: uid(), order_id: order.id, line_no: i + 1, product_id: p.id,
      description: it.description || p.name, qty, unit_price, tax_rate, qty_moved: 0, qty_invoiced: 0,
    });
  });
  ctx.update('orders', order, { subtotal, tax, total: subtotal + tax });
  return lines;
}

export function confirmOrder(ctx: Ctx, order: Row) {
  if (order.status !== 'draft') throw new AppError('This order is already confirmed.');
  ctx.update('orders', order, { status: 'confirmed' });
}

export function cancelOrder(ctx: Ctx, order: Row, lines: Row[]) {
  if (order.status === 'done' || order.status === 'cancelled') throw new AppError(`This order is already ${order.status}.`);
  if (lines.some((l) => l.qty_moved > 0 || l.qty_invoiced > 0)) {
    throw new AppError('Goods have already moved or been invoiced on this order, so it cannot be cancelled.');
  }
  ctx.update('orders', order, { status: 'cancelled' });
}

function requireConfirmed(order: Row, doing: string) {
  if (order.status === 'draft') throw new AppError(`Confirm the order before ${doing} it.`);
  if (order.status === 'done') throw new AppError('This order is already complete. There is nothing left to do on it.');
  if (order.status === 'cancelled') throw new AppError('This order was cancelled.');
}

function refreshOrderStatus(ctx: Ctx, order: Row, lines: Row[]) {
  const complete = lines.every((l) => {
    const stock = ctx.product(l.product_id).kind === 'stock';
    return (!stock || l.qty_moved >= l.qty) && l.qty_invoiced >= l.qty;
  });
  if (complete) ctx.update('orders', order, { status: 'done' });
}

/**
 * Deliver a sales order or receive a purchase order.
 * `qtys` maps order line id -> quantity for a partial shipment; leave it out to ship everything outstanding.
 */
export function shipOrder(ctx: Ctx, order: Row, lines: Row[], date: string, qtys?: Record<string, number>) {
  const sale = order.kind === 'sale';
  requireConfirmed(order, sale ? 'delivering' : 'receiving');
  const shipment = ctx.insert('shipments', {
    id: uid(), kind: sale ? 'delivery' : 'receipt', number: ctx.next(sale ? 'dn' : 'grn'), order_id: order.id, date,
  });
  const ref: Ref = { ref_type: shipment.kind, ref_id: shipment.id, ref_number: shipment.number, root_type: 'order', root_id: order.id };
  const journal: JournalLine[] = [];
  let moved = 0;

  for (const l of lines) {
    const p = ctx.product(l.product_id);
    if (p.kind !== 'stock') continue;
    const outstanding = round3(l.qty - l.qty_moved);
    const qty = round3(qtys ? Number(qtys[l.id] ?? 0) : outstanding);
    if (qty < 0 || Number.isNaN(qty)) throw new AppError(`${p.name}: enter a quantity of zero or more.`);
    if (qty === 0) continue;
    if (qty > outstanding + 1e-9) throw new AppError(`${p.name}: only ${outstanding} left to ${sale ? 'deliver' : 'receive'}.`);

    let value: number;
    if (sale) {
      value = stockOut(ctx, p, qty, date, ref, order.number);
      journal.push({ account_id: ctx.role('cogs'), debit: value }, { account_id: inventoryAccount(ctx, p), credit: value });
    } else {
      value = Math.round(qty * l.unit_price);
      stockIn(ctx, p, qty, value, date, ref, order.number);
      journal.push({ account_id: inventoryAccount(ctx, p), debit: value }, { account_id: ctx.role('grni'), credit: value });
    }
    ctx.insert('shipment_lines', { shipment_id: shipment.id, order_line_id: l.id, product_id: p.id, qty, value });
    ctx.update('order_lines', l, { qty_moved: round3(l.qty_moved + qty) });
    moved++;
  }
  if (!moved) throw new AppError(`Nothing left to ${sale ? 'deliver' : 'receive'} on this order.`);

  postJournal(ctx, date, sale ? `Goods delivered on ${order.number}` : `Goods received on ${order.number}`, ref, journal);
  refreshOrderStatus(ctx, order, lines);
  return shipment;
}

/**
 * Raise a customer invoice or record a supplier bill.
 * Stock lines are billed for what has actually moved (delivered or received) and not yet been billed;
 * service lines are billed for the ordered quantity. For purchases this is the "three-way match":
 * order, receipt and bill have to agree.
 */
export function invoiceOrder(ctx: Ctx, order: Row, lines: Row[], date: string, termsDays: number, partnerRef = '', created?: Row[]) {
  const sale = order.kind === 'sale';
  requireConfirmed(order, sale ? 'invoicing' : 'billing');

  const invoice = ctx.insert('invoices', {
    id: uid(), kind: sale ? 'invoice' : 'bill', number: ctx.next(sale ? 'inv' : 'bill'), partner_ref: partnerRef,
    partner_id: order.partner_id, order_id: order.id, date, due_date: addDays(date, termsDays),
    subtotal: 0, tax: 0, total: 0, paid: 0, status: 'open', is_credit: 0, credited: 0, credit_of: null, reason: '',
  });
  const journal: JournalLine[] = [];
  let subtotal = 0;
  let tax = 0;

  for (const l of lines) {
    const p = ctx.product(l.product_id);
    const stock = p.kind === 'stock';
    const qty = round3((stock ? l.qty_moved : l.qty) - l.qty_invoiced);
    if (qty <= 0) continue;
    const amount = Math.round(qty * l.unit_price);
    const lineTax = Math.round(amount * l.tax_rate);
    subtotal += amount;
    tax += lineTax;
    const invoiceLine = ctx.insert('invoice_lines', {
      invoice_id: invoice.id, order_line_id: l.id, product_id: p.id, description: l.description,
      qty, unit_price: l.unit_price, tax_rate: l.tax_rate, amount, tax: lineTax, qty_credited: 0, restocked: 0,
    });
    created?.push(invoiceLine); // lets a caller that never touches the database keep hold of the lines
    ctx.update('order_lines', l, { qty_invoiced: round3(l.qty_invoiced + qty) });
    if (sale) journal.push({ account_id: ctx.role('sales'), credit: amount });
    else journal.push({ account_id: stock ? ctx.role('grni') : p.expense_account_id || ctx.role('expense_default'), debit: amount });
  }
  if (!subtotal && !journal.length) {
    throw new AppError(sale ? 'Nothing to invoice yet. Deliver the goods first.' : 'Nothing to bill yet. Receive the goods first.');
  }

  const total = subtotal + tax;
  ctx.update('invoices', invoice, { subtotal, tax, total });
  if (sale) {
    journal.push({ account_id: ctx.role('ar'), debit: total, partner_id: order.partner_id }, { account_id: ctx.role('vat_out'), credit: tax });
  } else {
    journal.push({ account_id: ctx.role('vat_in'), debit: tax }, { account_id: ctx.role('ap'), credit: total, partner_id: order.partner_id });
  }
  postJournal(
    ctx, date, sale ? `Invoice ${invoice.number} for ${order.number}` : `Supplier bill ${invoice.number} for ${order.number}`,
    { ref_type: invoice.kind, ref_id: invoice.id, ref_number: invoice.number, root_type: 'order', root_id: order.id }, journal,
  );
  refreshOrderStatus(ctx, order, lines);
  return invoice;
}

/** What is still to be settled on an invoice, bill or credit note. */
export const owing = (inv: Row) => inv.total - inv.paid - (inv.is_credit ? 0 : inv.credited ?? 0);

/**
 * Record money against a document. For an invoice or bill this is a payment. For a credit note it is
 * a refund, so the money goes the other way: out to a customer, or in from a supplier.
 */
export function payInvoice(ctx: Ctx, invoice: Row, date: string, amount: number, method = 'Bank transfer') {
  amount = Math.round(amount);
  const due = owing(invoice);
  if (!(amount > 0)) throw new AppError('Enter an amount to pay.');
  if (amount > due) throw new AppError(`That is more than the ${(due / 100).toFixed(2)} still owing.`);
  const sale = invoice.kind === 'invoice';
  const incoming = sale !== !!invoice.is_credit;
  const payment = ctx.insert('payments', {
    id: uid(), number: ctx.next('pay'), date, direction: incoming ? 'in' : 'out',
    partner_id: invoice.partner_id, invoice_id: invoice.id, amount, method,
  });
  const paid = invoice.paid + amount;
  ctx.update('invoices', invoice, { paid, status: due - amount <= 0 ? 'paid' : 'open' });
  const bank = ctx.role('bank');
  const control = { account_id: ctx.role(sale ? 'ar' : 'ap'), partner_id: invoice.partner_id };
  const memo = invoice.is_credit
    ? (sale ? `Refund paid for ${invoice.number}` : `Refund received for ${invoice.number}`)
    : (sale ? `Payment received for ${invoice.number}` : `Payment made for ${invoice.number}`);
  postJournal(
    ctx, date, memo,
    { ref_type: 'payment', ref_id: payment.id, ref_number: payment.number, root_type: 'order', root_id: invoice.order_id },
    incoming ? [{ account_id: bank, debit: amount }, { ...control, credit: amount }] : [{ ...control, debit: amount }, { account_id: bank, credit: amount }],
  );
  return payment;
}

// ---------- Credit notes and returns ----------

export type CreditInput = { date: string; reason: string; restock: boolean; lines: { line_id?: number; line?: Row; qty: number }[] };

/**
 * Reverse part or all of an invoice or bill.
 *
 * Sales side (credit note): the sale and its tax are reversed and the customer owes less. If the goods
 * come back they return to stock at what they cost when they left, and that cost comes back out of
 * Cost of goods sold.
 *
 * Purchasing side (supplier credit): you owe the supplier less. If the goods go back they leave stock
 * at average cost; any gap between that and the credited price lands in Stock adjustments. A credit
 * with no goods returned (a price allowance) goes to Stock adjustments, or to the expense account for a service.
 *
 * The credit is first set against whatever is still unpaid on the original. Anything left over is a
 * refund due, recorded later with payInvoice on the credit document.
 *
 * `unitCosts` maps order line id -> cost per unit at delivery, for valuing goods that come back.
 */
export function creditInvoice(ctx: Ctx, invoice: Row, invoiceLines: Row[], input: CreditInput, unitCosts = new Map<string, number>()) {
  if (invoice.is_credit) throw new AppError('A credit note cannot itself be credited.');
  const sale = invoice.kind === 'invoice';
  const credit = ctx.insert('invoices', {
    id: uid(), kind: invoice.kind, number: ctx.next(sale ? 'cn' : 'sc'), partner_ref: '', partner_id: invoice.partner_id,
    order_id: invoice.order_id, date: input.date, due_date: input.date, subtotal: 0, tax: 0, total: 0, paid: 0, status: 'open',
    is_credit: 1, credited: 0, credit_of: invoice.id, reason: input.reason,
  });
  const ref: Ref = { ref_type: sale ? 'credit_note' : 'supplier_credit', ref_id: credit.id, ref_number: credit.number, root_type: 'order', root_id: invoice.order_id };
  const journal: JournalLine[] = [];
  let subtotal = 0;
  let tax = 0;

  for (const item of input.lines) {
    const qty = round3(Number(item.qty));
    if (!qty) continue;
    const line = item.line ?? invoiceLines.find((l) => l.id === item.line_id);
    if (!line) throw new AppError('That line is not on this document.');
    const p = ctx.product(line.product_id);
    const left = round3(line.qty - line.qty_credited);
    if (!(qty > 0) || qty > left + 1e-9) throw new AppError(`${line.description}: you can credit up to ${left}.`);
    // Crediting a whole untouched line reverses it exactly, so rounding cannot leave a penny behind.
    const whole = qty === line.qty;
    const amount = whole ? line.amount : Math.round(qty * line.unit_price);
    const lineTax = whole ? line.tax : Math.round(amount * line.tax_rate);
    const goods = input.restock && p.kind === 'stock';
    subtotal += amount;
    tax += lineTax;
    ctx.insert('invoice_lines', {
      invoice_id: credit.id, order_line_id: line.order_line_id, product_id: p.id, description: line.description,
      qty, unit_price: line.unit_price, tax_rate: line.tax_rate, amount, tax: lineTax, qty_credited: 0, restocked: goods ? 1 : 0,
    });
    ctx.update('invoice_lines', line, { qty_credited: round3(line.qty_credited + qty) });

    if (sale) {
      journal.push({ account_id: ctx.role('sales'), debit: amount });
      if (goods) {
        const value = Math.round(qty * (unitCosts.get(line.order_line_id) ?? averageCost(p)));
        stockIn(ctx, p, qty, value, input.date, { ...ref, ref_type: 'sale_return' }, input.reason);
        journal.push({ account_id: inventoryAccount(ctx, p), debit: value }, { account_id: ctx.role('cogs'), credit: value });
      }
    } else if (goods) {
      const value = stockOut(ctx, p, qty, input.date, { ...ref, ref_type: 'purchase_return' }, input.reason);
      journal.push({ account_id: inventoryAccount(ctx, p), credit: value });
      const gap = amount - value; // credited at the purchase price, but stock leaves at average cost
      journal.push(gap >= 0 ? { account_id: ctx.role('stock_adjust'), credit: gap } : { account_id: ctx.role('stock_adjust'), debit: -gap });
    } else {
      journal.push({ account_id: p.kind === 'stock' ? ctx.role('stock_adjust') : p.expense_account_id || ctx.role('expense_default'), credit: amount });
    }
  }
  if (!subtotal && !journal.length) throw new AppError('Enter a quantity to credit on at least one line.');

  const total = subtotal + tax;
  if (sale) journal.push({ account_id: ctx.role('vat_out'), debit: tax }, { account_id: ctx.role('ar'), credit: total, partner_id: invoice.partner_id });
  else journal.push({ account_id: ctx.role('ap'), debit: total, partner_id: invoice.partner_id }, { account_id: ctx.role('vat_in'), credit: tax });
  postJournal(ctx, input.date, `${sale ? 'Credit note' : 'Supplier credit'} ${credit.number} against ${invoice.number}`, ref, journal);

  const applied = Math.min(total, owing(invoice));
  ctx.update('invoices', invoice, { credited: invoice.credited + applied, status: owing(invoice) - applied <= 0 ? 'paid' : 'open' });
  ctx.update('invoices', credit, { subtotal, tax, total, paid: applied, status: applied >= total ? 'paid' : 'open' });
  return credit;
}

// ---------- Production ----------

export function createWorkOrder(ctx: Ctx, productId: string, qty: number, date: string) {
  const p = ctx.product(productId);
  checkDate(ctx, date);
  qty = round3(Number(qty));
  if (!(qty > 0)) throw new AppError('Quantity must be more than zero.');
  return ctx.insert('work_orders', {
    id: uid(), number: ctx.next('wo'), product_id: p.id, qty, date, status: 'planned', completed_date: null, cost: 0,
  });
}

/** What a work order needs from stock, given the product's bill of materials. */
export function requirements(ctx: Ctx, wo: Row, bom: Row, bomLines: Row[]) {
  return bomLines.map((bl) => {
    const component = ctx.product(bl.component_id);
    const need = round3((bl.qty * wo.qty) / bom.output_qty);
    return { component, need, short: round3(Math.max(0, need - component.on_hand)) };
  });
}

/** Consume the components and put the finished goods into stock at the cost of what went in. */
export function completeWorkOrder(ctx: Ctx, wo: Row, bom: Row, bomLines: Row[], date: string) {
  if (wo.status !== 'planned') throw new AppError(`This work order is already ${wo.status}.`);
  if (!bomLines.length) throw new AppError('The bill of materials has no components.');
  const product = ctx.product(wo.product_id);
  const needs = requirements(ctx, wo, bom, bomLines);
  const short = needs.filter((n) => n.short > 0);
  if (short.length) {
    throw new AppError(`Not enough components: ${short.map((n) => `${n.component.name} (short by ${n.short})`).join(', ')}.`, 409);
  }
  const ref: Ref = { ref_type: 'work_order', ref_id: wo.id, ref_number: wo.number, root_type: 'work_order', root_id: wo.id };
  const journal: JournalLine[] = [];
  let cost = 0;
  for (const n of needs) {
    const value = stockOut(ctx, n.component, n.need, date, ref, `Used for ${product.name}`);
    cost += value;
    journal.push({ account_id: inventoryAccount(ctx, n.component), credit: value });
  }
  stockIn(ctx, product, wo.qty, cost, date, ref, 'Produced');
  journal.push({ account_id: inventoryAccount(ctx, product), debit: cost });
  postJournal(ctx, date, `${wo.number}: made ${wo.qty} x ${product.name}`, ref, journal);
  ctx.update('work_orders', wo, { status: 'done', completed_date: date, cost });
}
