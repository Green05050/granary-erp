// The business rules are plain functions, so they can be tested without a database.
import { describe, expect, it } from 'vitest';
import { Ctx, Row } from '../worker/core/ctx';
import {
  adjustStock, completeWorkOrder, confirmOrder, createOrder, createWorkOrder, creditInvoice, invoiceOrder, owing, payInvoice, postJournal, shipOrder,
} from '../worker/core/engine';
import { forecastDemand, planStock } from '../worker/core/forecast';
import { MrpInput, planMrp } from '../worker/core/mrp';
import { buildCompany } from '../worker/seed';

const company = { name: 'Test Co', currency: 'GBP', locale: 'en-GB', tax_name: 'VAT', tax_number: '', address: '', demo: false, service_level: 0.95, cover_days: 28, lock_date: '' };

function setup() {
  const ctx = buildCompany(company, 0.2, '2026-06-30');
  const std = [...ctx.taxRates.entries()].find(([, r]) => r === 0.2)![0];
  const add = (sku: string, extra: Partial<Row> = {}) => {
    const p: Row = {
      id: sku, sku, name: sku, kind: 'stock', category: '', uom: 'each', sale_price: 1000, purchase_price: 400, tax_code_id: std,
      supplier_id: null, expense_account_id: null, reorder_point: 0, reorder_qty: 0, manufactured: 0, on_hand: 0, stock_value: 0, archived: 0, lead_time_days: 7, ...extra,
    };
    ctx.products.set(p.id, p);
    return p;
  };
  return { ctx, add };
}

/** Sums every journal line queued in the ctx, per account role. */
function ledger(ctx: Ctx) {
  const byId: Record<string, number> = {};
  let debit = 0, credit = 0;
  for (const s of ctx.statements()) {
    if (!s.sql.startsWith('INSERT INTO journal_lines')) continue;
    for (let i = 0; i < s.args.length; i += 5) {
      const [, account, d, c] = s.args.slice(i, i + 5) as [string, string, number, number];
      byId[account] = (byId[account] ?? 0) + d - c;
      debit += d; credit += c;
    }
  }
  const bal = (role: string) => byId[ctx.roles[role]] ?? 0;
  return { debit, credit, bal };
}

describe('journal', () => {
  it('refuses an entry that does not balance', () => {
    const { ctx } = setup();
    expect(() => postJournal(ctx, '2026-01-01', 'bad', { ref_type: 'manual', ref_id: null, ref_number: null },
      [{ account_id: ctx.roles.bank, debit: 100 }, { account_id: ctx.roles.sales, credit: 90 }])).toThrow(/does not balance/);
  });
});

describe('purchase to pay', () => {
  it('receives, bills and pays, leaving GRNI and payables at zero', () => {
    const { ctx, add } = setup();
    const p = add('WIDGET');
    const { order, lines } = createOrder(ctx, 'purchase', { partner_id: 'sup', date: '2026-01-02' }, [{ product_id: p.id, qty: 10 }]);
    expect(order.total).toBe(4800); // 10 x 4.00 + 20% tax
    expect(() => shipOrder(ctx, order, lines, '2026-01-03')).toThrow(/Confirm/);
    confirmOrder(ctx, order);
    expect(() => invoiceOrder(ctx, order, lines, '2026-01-03', 30)).toThrow(/Receive the goods first/); // three-way match

    shipOrder(ctx, order, lines, '2026-01-05', { [lines[0].id]: 6 });
    expect(p.on_hand).toBe(6);
    expect(p.stock_value).toBe(2400);
    const bill1 = invoiceOrder(ctx, order, lines, '2026-01-06', 30);
    expect(bill1.total).toBe(2880); // only what was received
    expect(bill1.due_date).toBe('2026-02-05');

    shipOrder(ctx, order, lines, '2026-01-08');
    const bill2 = invoiceOrder(ctx, order, lines, '2026-01-09', 30);
    expect(order.status).toBe('done');
    payInvoice(ctx, bill1, '2026-02-01', bill1.total);
    payInvoice(ctx, bill2, '2026-02-01', 1000);
    expect(bill1.status).toBe('paid');
    expect(bill2.status).toBe('open');

    const gl = ledger(ctx);
    expect(gl.debit).toBe(gl.credit);
    expect(gl.bal('grni')).toBe(0);
    expect(gl.bal('inventory')).toBe(4000);
    expect(gl.bal('vat_in')).toBe(800);
    expect(gl.bal('ap')).toBe(-(bill2.total - 1000));
    expect(gl.bal('bank')).toBe(-(bill1.total + 1000));
  });
});

describe('order to cash', () => {
  it('costs deliveries at moving average and blocks overselling', () => {
    const { ctx, add } = setup();
    const p = add('WIDGET');
    adjustStock(ctx, p, 10, '2026-01-01', 'opening', 400);
    adjustStock(ctx, p, 10, '2026-01-02', 'second lot', 600);
    expect(p.stock_value / p.on_hand).toBe(500); // average of 4.00 and 6.00

    const { order, lines } = createOrder(ctx, 'sale', { partner_id: 'cust', date: '2026-01-03' }, [{ product_id: p.id, qty: 25 }]);
    confirmOrder(ctx, order);
    expect(() => shipOrder(ctx, order, lines, '2026-01-04')).toThrow(/Not enough/);
    expect(() => invoiceOrder(ctx, order, lines, '2026-01-04', 30)).toThrow(/Deliver the goods first/);

    shipOrder(ctx, order, lines, '2026-01-04', { [lines[0].id]: 8 });
    expect(p.on_hand).toBe(12);
    expect(p.stock_value).toBe(6000);
    const inv = invoiceOrder(ctx, order, lines, '2026-01-04', 14);
    expect(inv.subtotal).toBe(8000);
    expect(inv.tax).toBe(1600);
    expect(() => payInvoice(ctx, inv, '2026-01-10', 99999)).toThrow(/more than/);
    payInvoice(ctx, inv, '2026-01-10', inv.total);

    const gl = ledger(ctx);
    expect(gl.debit).toBe(gl.credit);
    expect(gl.bal('cogs')).toBe(4000);
    expect(gl.bal('sales')).toBe(-8000);
    expect(gl.bal('ar')).toBe(0);
    expect(gl.bal('bank')).toBe(9600);
    expect(gl.bal('inventory')).toBe(p.stock_value); // ledger and stock agree
    expect(order.status).toBe('confirmed'); // 17 still to deliver
  });
});

describe('guard rails', () => {
  it('rejects absurd amounts, negative shipments and work on finished orders', () => {
    const { ctx, add } = setup();
    const p = add('WIDGET');
    expect(() => createOrder(ctx, 'sale', { partner_id: 'c', date: '2026-01-01' }, [{ product_id: p.id, qty: 1e15, unit_price: 1e12 }])).toThrow(/too large/);
    adjustStock(ctx, p, 5, '2026-01-01', 'opening', 400);
    const { order, lines } = createOrder(ctx, 'sale', { partner_id: 'c', date: '2026-01-02' }, [{ product_id: p.id, qty: 2 }]);
    confirmOrder(ctx, order);
    expect(() => shipOrder(ctx, order, lines, '2026-01-03', { [lines[0].id]: -1 })).toThrow(/zero or more/);
    shipOrder(ctx, order, lines, '2026-01-03');
    invoiceOrder(ctx, order, lines, '2026-01-03', 30);
    expect(order.status).toBe('done');
    expect(() => invoiceOrder(ctx, order, lines, '2026-01-04', 30)).toThrow(/already complete/);
    expect(() => shipOrder(ctx, order, lines, '2026-01-04')).toThrow(/already complete/);
  });
});

describe('credit notes and returns', () => {
  function sold() {
    const { ctx, add } = setup();
    const p = add('WIDGET');
    adjustStock(ctx, p, 10, '2026-01-01', 'opening', 400);
    const { order, lines } = createOrder(ctx, 'sale', { partner_id: 'cust', date: '2026-01-02' }, [{ product_id: p.id, qty: 5 }]);
    confirmOrder(ctx, order);
    shipOrder(ctx, order, lines, '2026-01-03');
    const invLines: Row[] = [];
    const inv = invoiceOrder(ctx, order, lines, '2026-01-03', 30, '', invLines); // 5 x 10.00 + 20% = 60.00
    return { ctx, p, inv, invLines };
  }

  it('reduces an unpaid invoice and puts returned goods back at cost', () => {
    const { ctx, p, inv, invLines } = sold();
    const credit = creditInvoice(ctx, inv, invLines, { date: '2026-01-05', reason: 'Damaged', restock: true, lines: [{ line: invLines[0], qty: 2 }] });
    expect(credit.total).toBe(2400);
    expect(credit.status).toBe('paid'); // fully set against the invoice, nothing to refund
    expect(owing(inv)).toBe(3600);
    expect(p.on_hand).toBe(7);
    expect(p.stock_value).toBe(2800);
    expect(() => creditInvoice(ctx, inv, invLines, { date: '2026-01-05', reason: 'x', restock: true, lines: [{ line: invLines[0], qty: 4 }] })).toThrow(/up to 3/);
    expect(() => payInvoice(ctx, inv, '2026-01-06', 6000)).toThrow(/more than/);
    payInvoice(ctx, inv, '2026-01-06', 3600);
    expect(inv.status).toBe('paid');

    const gl = ledger(ctx);
    expect(gl.debit).toBe(gl.credit);
    expect(gl.bal('sales')).toBe(-3000);   // 5 sold, 2 credited
    expect(gl.bal('cogs')).toBe(1200);     // cost of the 3 that stayed sold
    expect(gl.bal('vat_out')).toBe(-600);
    expect(gl.bal('ar')).toBe(0);
    expect(gl.bal('bank')).toBe(3600);
    expect(gl.bal('inventory')).toBe(p.stock_value);
  });

  it('turns a credit on a paid invoice into a refund, and can write goods off instead of restocking', () => {
    const { ctx, p, inv, invLines } = sold();
    payInvoice(ctx, inv, '2026-01-04', 6000);
    const credit = creditInvoice(ctx, inv, invLines, { date: '2026-01-05', reason: 'Lost', restock: false, lines: [{ line: invLines[0], qty: 5 }] });
    expect(credit.total).toBe(6000); // a whole line reverses exactly
    expect(credit.status).toBe('open');
    expect(owing(credit)).toBe(6000);
    expect(p.on_hand).toBe(5); // nothing came back
    expect(() => creditInvoice(ctx, credit, invLines, { date: '2026-01-05', reason: 'x', restock: false, lines: [] })).toThrow(/cannot itself/);
    payInvoice(ctx, credit, '2026-01-06', 6000); // money goes out
    expect(credit.status).toBe('paid');
    const gl = ledger(ctx);
    expect(gl.bal('bank')).toBe(0);
    expect(gl.bal('ar')).toBe(0);
    expect(gl.bal('sales')).toBe(0);
    expect(gl.bal('cogs')).toBe(2000); // the goods are gone, so their cost stays an expense
  });

  it('sends goods back to a supplier and books the price gap', () => {
    const { ctx, add } = setup();
    const p = add('WIDGET');
    adjustStock(ctx, p, 10, '2026-01-01', 'opening', 600); // older stock cost more, so the average is above the new price
    const { order, lines } = createOrder(ctx, 'purchase', { partner_id: 'sup', date: '2026-01-02' }, [{ product_id: p.id, qty: 10 }]);
    confirmOrder(ctx, order);
    shipOrder(ctx, order, lines, '2026-01-03');
    const billLines: Row[] = [];
    const bill = invoiceOrder(ctx, order, lines, '2026-01-04', 30, 'S-1', billLines); // 10 x 4.00 + tax = 48.00
    expect(p.stock_value / p.on_hand).toBe(500);
    const credit = creditInvoice(ctx, bill, billLines, { date: '2026-01-05', reason: 'Wrong item', restock: true, lines: [{ line: billLines[0], qty: 4 }] });
    expect(credit.total).toBe(1920);
    expect(owing(bill)).toBe(4800 - 1920);
    expect(p.on_hand).toBe(16);
    const gl = ledger(ctx);
    expect(gl.debit).toBe(gl.credit);
    expect(gl.bal('ap')).toBe(-(4800 - 1920));
    expect(gl.bal('inventory')).toBe(p.stock_value);
    expect(gl.bal('vat_in')).toBe(800 - 320);
  });
});

describe('forecast', () => {
  it('follows a steady product closely and needs little safety stock', () => {
    const steady = forecastDemand([20, 21, 19, 20, 22, 20, 19, 21, 20, 20, 21, 20]);
    expect(steady.weekly).toBeGreaterThan(19);
    expect(steady.weekly).toBeLessThan(21);
    const erratic = forecastDemand([5, 40, 0, 35, 10, 45, 2, 30, 8, 50, 0, 25]);
    const settings = { service_level: 0.95, cover_days: 28 };
    const a = planStock(steady, { on_hand: 60, lead_time_days: 7 }, settings);
    const b = planStock(erratic, { on_hand: 60, lead_time_days: 7 }, settings);
    expect(a.safety_stock).toBeLessThan(5);
    expect(b.safety_stock).toBeGreaterThan(20);
    expect(a.reorder_point).toBe(Math.ceil(steady.weekly) + a.safety_stock);
    expect(a.cover_days).toBe(Math.floor(60 / (steady.weekly / 7)));
  });

  it('weights recent weeks when demand is climbing, and copes with no demand', () => {
    const rising = forecastDemand([5, 6, 8, 9, 11, 13, 14, 16, 18, 19, 21, 23]);
    expect(rising.method).toBe('holt'); // a steady climb is exactly what the trend method is for
    expect(rising.weekly).toBeGreaterThan(22);
    expect(rising.scores.map((s) => s.method).sort()).toEqual(['holt', 'moving_average', 'naive', 'smoothing']);
    expect(rising.scores[0].error).toBeLessThanOrEqual(rising.scores[3].error);
    const none = forecastDemand(Array(12).fill(0));
    expect(none.weekly).toBe(0);
    expect(planStock(none, { on_hand: 4, lead_time_days: 7 }, { service_level: 0.95, cover_days: 28 })).toEqual({ safety_stock: 0, reorder_point: 0, reorder_qty: 0, cover_days: null });
    const longer = planStock(rising, { on_hand: 0, lead_time_days: 28 }, { service_level: 0.99, cover_days: 28 });
    const shorter = planStock(rising, { on_hand: 0, lead_time_days: 7 }, { service_level: 0.9, cover_days: 28 });
    expect(longer.reorder_point).toBeGreaterThan(shorter.reorder_point);
    expect(longer.safety_stock).toBeGreaterThan(shorter.safety_stock);
  });
});

describe('production', () => {
  it('moves component cost into finished goods', () => {
    const { ctx, add } = setup();
    const a = add('PART-A'), b = add('PART-B'), fg = add('KIT', { manufactured: 1 });
    adjustStock(ctx, a, 20, '2026-01-01', 'opening', 100);
    adjustStock(ctx, b, 5, '2026-01-01', 'opening', 250);
    const bom = { id: 'bom', product_id: fg.id, output_qty: 1 };
    const bomLines = [{ component_id: a.id, qty: 2 }, { component_id: b.id, qty: 1 }];
    const tooMany = createWorkOrder(ctx, fg.id, 6, '2026-01-02');
    expect(() => completeWorkOrder(ctx, tooMany, bom, bomLines, '2026-01-02')).toThrow(/PART-B \(short by 1\)/);

    const wo = createWorkOrder(ctx, fg.id, 4, '2026-01-02');
    completeWorkOrder(ctx, wo, bom, bomLines, '2026-01-02');
    expect(wo.cost).toBe(4 * (2 * 100 + 250));
    expect(fg.on_hand).toBe(4);
    expect(fg.stock_value).toBe(1800);
    expect(a.on_hand).toBe(12);
    const gl = ledger(ctx);
    expect(gl.bal('finished_goods')).toBe(1800);
    expect(gl.bal('inventory')).toBe(a.stock_value + b.stock_value);
  });
});

describe('demo company', () => {
  it('builds six months of history that balances and reconciles', () => {
    const ctx = buildCompany({ ...company, demo: true }, 0.2, '2026-12-26');
    const gl = ledger(ctx);
    expect(gl.debit).toBe(gl.credit);
    const products = [...ctx.products.values()];
    const stock = (made: number) => products.filter((p) => p.manufactured === made).reduce((s, p) => s + p.stock_value, 0);
    expect(gl.bal('inventory')).toBe(stock(0));
    expect(gl.bal('finished_goods')).toBe(stock(1));
    expect(products.every((p) => p.on_hand >= 0)).toBe(true);
    expect(gl.bal('bank')).toBeGreaterThan(0);
    void ({
      statements: ctx.statements().length, bank: gl.bal('bank') / 100, sales: -gl.bal('sales') / 100, cogs: gl.bal('cogs') / 100,
      ar: gl.bal('ar') / 100, ap: -gl.bal('ap') / 100, grni: -gl.bal('grni') / 100, stock: (stock(0) + stock(1)) / 100, seq: ctx.seq,
    });
  });
});

describe('forecast methods', () => {
  it('scores all four methods and lists the best first', () => {
    const f = forecastDemand([12, 9, 14, 10, 11, 13, 8, 12, 10, 13, 9, 12]);
    expect(f.scores).toHaveLength(4);
    for (let i = 1; i < f.scores.length; i++) expect(f.scores[i].error).toBeGreaterThanOrEqual(f.scores[i - 1].error);
    // Flat demand with noise: an average beats copying last week, and there is no trend to follow.
    expect(['moving_average', 'smoothing']).toContain(f.method);
    expect(f.weekly).toBeGreaterThan(9.5);
    expect(f.weekly).toBeLessThan(12.5);
    const naive = f.scores.find((s) => s.method === 'naive')!;
    expect(naive.error).toBeGreaterThan(f.error);
    expect(naive.forecast).toBe(12);
  });

  it('catches up after a step change and never forecasts below zero', () => {
    const stepped = forecastDemand([10, 10, 10, 10, 10, 10, 30, 30, 30, 30, 30, 30]);
    expect(stepped.weekly).toBeGreaterThan(27);
    const falling = forecastDemand([40, 36, 31, 27, 22, 18, 13, 9, 5, 2, 0, 0]);
    expect(falling.weekly).toBeGreaterThanOrEqual(0);
    for (const s of falling.scores) expect(s.forecast).toBeGreaterThanOrEqual(0);
    expect(() => forecastDemand([5, 5])).not.toThrow(); // too little history to score: still gives an answer
    expect(forecastDemand([5, 5]).weekly).toBe(5);
  });
});

describe('production planning (MRP)', () => {
  const item = (id: string, extra: Partial<MrpInput> = {}): MrpInput => ({
    id, sku: id, name: id, uom: 'each', manufactured: false, supplier_name: null, on_hand: 0, safety_stock: 0, lot_size: 1,
    lead_time_days: 0, weekly_demand: 0, scheduled: Array(6).fill(0), components: [], ...extra,
  });

  it('plans a batch whenever stock would fall below the safety level', () => {
    const { rows, actions } = planMrp([item('BAG', { manufactured: true, on_hand: 10, safety_stock: 5, lot_size: 10, weekly_demand: 4 })], 6);
    expect(rows[0].projected).toEqual([6, 12, 8, 14, 10, 6]);
    expect(rows[0].planned).toEqual([0, 10, 0, 10, 0, 0]);
    expect(actions.map((a) => [a.type, a.qty, a.due_week])).toEqual([['make', 10, 1], ['make', 10, 3]]);
  });

  it('counts what is already on order before proposing more', () => {
    const scheduled = [0, 20, 0, 0, 0, 0];
    const { rows, actions } = planMrp([item('BAG', { on_hand: 10, safety_stock: 5, lot_size: 10, weekly_demand: 4, scheduled })], 6);
    expect(rows[0].planned).toEqual([0, 0, 0, 0, 0, 0]);
    expect(rows[0].projected).toEqual([6, 22, 18, 14, 10, 6]);
    expect(actions).toHaveLength(0);
  });

  it('passes demand down the bill of materials and orders a lead time ahead', () => {
    const { rows, actions } = planMrp([
      // Listed child first on purpose: the plan must still work out the parent first.
      item('BEANS', { on_hand: 3, lot_size: 25, lead_time_days: 14 }),
      item('BAG', { manufactured: true, on_hand: 12, safety_stock: 2, lot_size: 20, lead_time_days: 7, weekly_demand: 5, components: [{ id: 'BEANS', qty: 0.3 }] }),
    ], 6);
    const bag = rows.find((r) => r.id === 'BAG')!, beans = rows.find((r) => r.id === 'BEANS')!;
    expect([bag.level, beans.level]).toEqual([0, 1]);
    expect(bag.planned).toEqual([0, 0, 20, 0, 0, 0]);            // 12, 7, 2, then -3 without a run
    expect(beans.dependent).toEqual([0, 6, 0, 0, 0, 0]);         // 20 bags x 0.3 kg, a week before the bags are due
    expect(beans.planned).toEqual([0, 25, 0, 0, 0, 0]);
    const buy = actions.find((a) => a.type === 'buy')!;
    expect([buy.qty, buy.due_week, buy.start_week, buy.late]).toEqual([25, 1, 0, true]); // two weeks' lead, needed next week
    const make = actions.find((a) => a.type === 'make')!;
    expect([make.start_week, make.due_week, make.late]).toEqual([1, 2, false]);
  });

  it('handles three levels: a gift box made from bags made from beans', () => {
    const { rows } = planMrp([
      item('GIFT', { manufactured: true, lot_size: 10, weekly_demand: 3, components: [{ id: 'BAG', qty: 3 }] }),
      item('BAG', { manufactured: true, lot_size: 30, components: [{ id: 'BEANS', qty: 0.25 }] }),
      item('BEANS', { lot_size: 10 }),
    ], 4);
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(by.BEANS.level).toBe(2);
    expect(by.GIFT.planned[0]).toBe(10);
    expect(by.BAG.dependent[0]).toBe(30);
    expect(by.BAG.planned[0]).toBe(30);
    expect(by.BEANS.dependent[0]).toBe(7.5);
    expect(by.BEANS.planned[0]).toBe(10);
  });
});

describe('controls', () => {
  const entry = (ctx: Ctx, date: string) => postJournal(ctx, date, 'Rent', { ref_type: 'manual', ref_id: null, ref_number: null },
    [{ account_id: ctx.roles.expense_default, debit: 100 }, { account_id: ctx.roles.bank, credit: 100 }]);

  it('refuses anything dated on or before the lock date', () => {
    const { ctx, add } = setup();
    ctx.lockDate = '2026-03-31';
    expect(() => entry(ctx, '2026-03-31')).toThrow(/closed|lock/i);
    expect(() => entry(ctx, '2026-02-10')).toThrow(/closed|lock/i);
    expect(() => entry(ctx, '2026-04-01')).not.toThrow();
    const p = add('WIDGET');
    expect(() => adjustStock(ctx, p, 5, '2026-03-01', 'Count', 100)).toThrow(/closed|lock/i);
    expect(p.on_hand).toBe(0);
  });

  it('refuses dates that are plainly wrong', () => {
    const { ctx } = setup(); // today is 2026-06-30
    expect(() => entry(ctx, '1999-12-31')).toThrow(/past/);
    expect(() => entry(ctx, '2028-01-01')).toThrow(/year away/);
    expect(() => entry(ctx, '2027-06-01')).not.toThrow();
  });

  it('puts a staleness check first, so a save based on old data is cancelled whole', () => {
    const { ctx } = setup();
    ctx.statements();                 // what building the company queued; a real save starts from a fresh read
    const fresh = new Ctx(ctx.roles, { _v: 7 }, ctx.taxRates, new Map()); // as loadCtx builds one after reading
    fresh.today = '2026-06-30';
    fresh.loadedSeq = '{"_v":7}';
    expect(fresh.guard).toBe(true);
    expect(fresh.statements()).toHaveLength(0); // nothing changed, nothing to guard
    entry(fresh, '2026-06-01');
    const sql = fresh.statements();
    expect(sql[0].sql).toMatch(/^INSERT INTO commit_guard/);
    expect(sql[0].args).toEqual(['{"_v":7}']);
    const counters = JSON.parse(sql[sql.length - 1].args[0] as string);
    expect(counters._v).toBe(8); // the next save will see that this one happened
  });
});
