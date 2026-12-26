// First-run setup: the chart of accounts every company starts with, and an optional
// demo company whose history is produced by running six months of trading through
// the same posting engine the live app uses. Nothing here is hand-written ledger data.

import { Ctx, Row, addDays, uid } from './core/ctx';
import {
  completeWorkOrder, confirmOrder, createOrder, createWorkOrder, creditInvoice, invoiceOrder, owing, payInvoice, postJournal, requirements, shipOrder,
} from './core/engine';

export type Company = {
  name: string;
  currency: string;
  locale: string;
  tax_name: string;
  tax_number: string;
  address: string;
  demo: boolean;
  /** Stock planning: how often you accept running out (0.95 = stock lasts in 95% of order cycles). */
  service_level: number;
  /** Stock planning: how many days of demand one reorder should cover. */
  cover_days: number;
};

const CHART: [code: string, name: string, type: string, role: string | null][] = [
  ['1000', 'Bank current account', 'asset', 'bank'],
  ['1100', 'Accounts receivable', 'asset', 'ar'],
  ['1200', 'Inventory: goods and materials', 'asset', 'inventory'],
  ['1210', 'Inventory: finished goods', 'asset', 'finished_goods'],
  ['1300', 'Tax on purchases (reclaimable)', 'asset', 'vat_in'],
  ['2000', 'Accounts payable', 'liability', 'ap'],
  ['2100', 'Goods received not invoiced', 'liability', 'grni'],
  ['2200', 'Tax on sales (payable)', 'liability', 'vat_out'],
  ['3000', "Owner's capital", 'equity', 'capital'],
  ['3100', 'Retained earnings', 'equity', null],
  ['4000', 'Sales revenue', 'income', 'sales'],
  ['5000', 'Cost of goods sold', 'cost_of_sales', 'cogs'],
  ['5100', 'Stock adjustments and write-offs', 'cost_of_sales', 'stock_adjust'],
  ['6000', 'Rent', 'expense', null],
  ['6100', 'Wages and salaries', 'expense', null],
  ['6200', 'Carriage and couriers', 'expense', null],
  ['6300', 'Utilities', 'expense', null],
  ['6400', 'Software and subscriptions', 'expense', null],
  ['6900', 'General expenses', 'expense', 'expense_default'],
];

/** Everything the business has recorded, in an order that is safe to delete (children before parents). */
export const BUSINESS_TABLES = [
  'activity', 'journal_lines', 'journal_entries', 'payments', 'invoice_lines', 'invoices', 'shipment_lines', 'shipments',
  'order_lines', 'orders', 'work_orders', 'bom_lines', 'boms', 'stock_moves', 'products', 'partners', 'tax_codes', 'accounts', 'settings',
];
export const USER_TABLES = ['sessions', 'users'];

/** Builds a fresh company. Returns a Ctx whose statements create everything. */
export function buildCompany(company: Company, standardRate: number, today: string): Ctx {
  const ctx = new Ctx({}, {}, new Map(), new Map());
  const accounts = new Map<string, string>();
  for (const [code, name, type, role] of CHART) {
    const id = uid();
    accounts.set(code, id);
    if (role) ctx.roles[role] = id;
    ctx.insert('accounts', { id, code, name, type, role, archived: 0 });
  }
  const std = { id: uid(), name: `Standard ${trim(standardRate * 100)}%`, rate: standardRate };
  const zero = { id: uid(), name: 'Zero rated 0%', rate: 0 };
  for (const t of [std, zero]) {
    ctx.insert('tax_codes', t);
    ctx.taxRates.set(t.id, t.rate);
  }
  ctx.insert('settings', { key: 'company', value: JSON.stringify(company) });
  if (company.demo) buildDemo(ctx, accounts, std.id, zero.id, today);
  return ctx;
}

const trim = (n: number) => String(Math.round(n * 100) / 100);

// ---------- Demo company: Harbour Lane Provisions Ltd (fictional) ----------

function buildDemo(ctx: Ctx, acct: Map<string, string>, std: string, zero: string, today: string) {
  const rand = mulberry32(20261);
  const between = (a: number, b: number) => a + Math.floor(rand() * (b - a + 1));
  const pick = <T,>(xs: T[]) => xs[Math.floor(rand() * xs.length)];

  const partner = (kind: string, name: string, contact: string, city: string, terms: number): Row =>
    ctx.insert('partners', {
      id: uid(), kind, name, contact, city, terms_days: terms,
      email: `${contact.split(' ')[0].toLowerCase()}@${name.toLowerCase().replace(/[^a-z]+/g, '')}.example`,
      phone: `01632 ${between(960000, 960999)}`, notes: '', archived: 0,
    });

  const sup = {
    tea: partner('supplier', 'Silverleaf Tea Importers', 'Hannah Whitcombe', 'London', 30),
    dates: partner('supplier', 'Oasis Grove Imports', 'Yusuf Rahmani', 'Birmingham', 30),
    pantry: partner('supplier', 'Meadowbank Apiaries & Pantry', 'Ellen Marsh', 'Hereford', 14),
    pack: partner('supplier', 'Brightfold Packaging', 'Callum Reyes', 'Leeds', 30),
    courier: partner('supplier', 'Swiftline Couriers', 'Priya Nair', 'Bristol', 14),
  };

  // name, contact, city, terms, size (order weight), days late when paying, buys hampers
  const customerSpec: [string, string, string, number, number, number, boolean][] = [
    ['The Copper Kettle Café', 'Maya Lindqvist', 'Bath', 30, 3, 0, false],
    ['Fernhill Farm Shop', 'Tom Ashworth', 'Taunton', 30, 3, 4, false],
    ['Larder & Vine Delicatessen', 'Sofia Marchetti', 'Bristol', 30, 4, 0, false],
    ['Quayside Coffee Roasters', 'Idris Okafor', 'Plymouth', 14, 2, 2, false],
    ['Rosewood Tea Rooms', 'Charlotte Penrose', 'Cheltenham', 30, 2, 26, false],
    ['Northgate Wholefoods', 'Amara Siddiqui', 'Gloucester', 30, 4, 0, false],
    ['Bramble & Thyme Bistro', 'Lewis Carter', 'Wells', 14, 1, 9, false],
    ['Saffron Street Kitchen', 'Zaynab Karimi', 'Bristol', 30, 2, 0, false],
    ['Hollis & Wren Solicitors', 'Grace Hollis', 'Bristol', 30, 1, 0, true],
    ['Meridian Architects', 'Daniel Osei', 'Cardiff', 30, 1, 33, true],
    ['Tidewater Hotel', 'Elena Vasquez', 'Weston-super-Mare', 30, 3, 5, true],
    ['Greenacre Garden Centre', 'Robert Finch', 'Swindon', 30, 2, 0, true],
  ];
  const customers = customerSpec.map(([name, contact, city, terms, size, late, hampers]) => ({
    row: partner('customer', name, contact, city, terms), size, late, hampers,
  }));

  const LEAD: Record<string, number> = {
    'Silverleaf Tea Importers': 6, 'Oasis Grove Imports': 7, 'Meadowbank Apiaries & Pantry': 5, 'Brightfold Packaging': 7,
  };
  const product = (
    sku: string, name: string, category: string, uom: string, sale: number, buy: number, tax: string,
    supplier: Row | null, rop: number, roq: number, opts: Partial<Row> = {},
  ): Row => {
    const p = {
      id: uid(), sku, name, kind: 'stock', category, uom, sale_price: sale, purchase_price: buy, tax_code_id: tax,
      supplier_id: supplier?.id ?? null, expense_account_id: null, reorder_point: rop, reorder_qty: roq,
      manufactured: 0, on_hand: 0, stock_value: 0, archived: 0, lead_time_days: supplier ? LEAD[supplier.name] ?? 7 : 2, ...opts,
    };
    ctx.insert('products', p);
    ctx.products.set(p.id, p);
    return p;
  };

  const P = {
    teaEB: product('TEA-EB-250', 'English Breakfast loose tea 250g', 'Tea', 'bag', 650, 320, zero, sup.tea, 60, 180),
    teaEG: product('TEA-EG-250', 'Earl Grey loose tea 250g', 'Tea', 'bag', 690, 340, zero, sup.tea, 50, 150),
    teaMN: product('TEA-MN-100', 'Moroccan mint tea 100g', 'Tea', 'bag', 450, 210, zero, sup.tea, 40, 120),
    datMJ: product('DAT-MJ-500', 'Medjool dates 500g', 'Dates', 'box', 890, 480, zero, sup.dates, 50, 160),
    datDN: product('DAT-DN-1K', 'Deglet Nour dates 1kg', 'Dates', 'box', 950, 520, zero, sup.dates, 30, 100),
    honWF: product('HON-WF-340', 'Wildflower honey 340g', 'Pantry', 'jar', 750, 390, zero, sup.pantry, 50, 150),
    honAC: product('HON-AC-340', 'Acacia honey 340g', 'Pantry', 'jar', 880, 460, zero, sup.pantry, 40, 120),
    oil: product('OIL-EV-500', 'Extra virgin olive oil 500ml', 'Pantry', 'bottle', 1050, 550, zero, sup.pantry, 40, 120),
    pist: product('NUT-PI-200', 'Roasted pistachios 200g', 'Nuts', 'bag', 690, 370, zero, sup.dates, 40, 120),
    almd: product('NUT-AL-200', 'Whole almonds 200g', 'Nuts', 'bag', 550, 290, zero, sup.dates, 40, 120),
    choc: product('CHO-DK-100', 'Dark chocolate bar 70% 100g', 'Confectionery', 'bar', 320, 160, std, sup.pantry, 60, 200),
    boxM: product('BOX-GFT-M', 'Gift box, medium', 'Packaging', 'each', 0, 110, std, sup.pack, 40, 150),
    boxL: product('BOX-GFT-L', 'Gift box, large', 'Packaging', 'each', 0, 160, std, sup.pack, 30, 120),
    wool: product('PKG-WOOL', 'Wood wool fill 100g', 'Packaging', 'bag', 0, 35, std, sup.pack, 80, 300),
    ribbon: product('PKG-RIB', 'Satin ribbon', 'Packaging', 'metre', 0, 12, std, sup.pack, 100, 400),
    card: product('PKG-CARD', 'Greeting card with envelope', 'Packaging', 'each', 0, 30, std, sup.pack, 60, 250),
    hampTea: product('HMP-TEA', 'Afternoon Tea hamper', 'Hampers', 'each', 3200, 0, std, null, 15, 30, { manufactured: 1 }),
    hampOrc: product('HMP-ORC', 'Orchard & Grove hamper', 'Hampers', 'each', 4800, 0, std, null, 10, 20, { manufactured: 1 }),
    delivery: product('SVC-DELIVERY', 'Delivery charge', 'Services', 'each', 600, 0, std, null, 0, 0, { kind: 'service' }),
    courier: product('SVC-COURIER', 'Courier collection', 'Services', 'each', 0, 4500, std, sup.courier, 0, 0, {
      kind: 'service', expense_account_id: acct.get('6200'),
    }),
  };

  const bom = (product: Row, parts: [Row, number][]) => {
    const b = ctx.insert('boms', { id: uid(), product_id: product.id, output_qty: 1 });
    const lines = parts.map(([c, qty]) => ctx.insert('bom_lines', { bom_id: b.id, component_id: c.id, qty }));
    return { bom: b, lines, product };
  };
  const boms = [
    bom(P.hampTea, [[P.teaEB, 1], [P.teaEG, 1], [P.honWF, 1], [P.choc, 2], [P.boxM, 1], [P.wool, 1], [P.ribbon, 1.5], [P.card, 1]]),
    bom(P.hampOrc, [[P.datMJ, 1], [P.pist, 1], [P.almd, 1], [P.oil, 1], [P.honAC, 1], [P.boxL, 1], [P.wool, 2], [P.ribbon, 2], [P.card, 1]]),
  ];

  const resale = [P.teaEB, P.teaEG, P.teaMN, P.datMJ, P.datDN, P.honWF, P.honAC, P.oil, P.pist, P.almd, P.choc];
  const purchasable = [...resale, P.boxM, P.boxL, P.wool, P.ribbon, P.card];

  // ----- Run the business day by day. Anything scheduled after today simply has not happened yet. -----
  const DAYS = 182;
  const start = addDays(today, -DAYS);
  const dateOf = (d: number) => addDays(start, d);
  const weekday = (d: number) => new Date(dateOf(d) + 'T00:00:00Z').getUTCDay();
  const events = new Map<number, (() => void)[]>();
  const on = (d: number, fn: () => void) => {
    if (d > DAYS) return;
    if (!events.has(d)) events.set(d, []);
    events.get(d)!.push(fn);
  };
  const onOrder = new Map<string, number>();
  let sentBack = false;
  const bank = ctx.roles.bank;
  const manual = (d: number, memo: string, lines: any[]) =>
    postJournal(ctx, dateOf(d), memo, { ref_type: 'manual', ref_id: null, ref_number: null }, lines);

  manual(0, "Owner's capital paid in", [{ account_id: bank, debit: 3000000 }, { account_id: ctx.roles.capital, credit: 3000000 }]);

  const purchase = (d: number, supplier: Row, items: { product_id: string; qty: number }[], lead: number) => {
    const { order, lines } = createOrder(ctx, 'purchase', { partner_id: supplier.id, date: dateOf(d), due_date: dateOf(d + lead) }, items);
    confirmOrder(ctx, order);
    for (const it of items) onOrder.set(it.product_id, (onOrder.get(it.product_id) ?? 0) + it.qty);
    on(d + lead, () => {
      shipOrder(ctx, order, lines, dateOf(d + lead));
      for (const it of items) onOrder.set(it.product_id, (onOrder.get(it.product_id) ?? 0) - it.qty);
      const billDay = d + lead + between(1, 3);
      on(billDay, () => {
        const ref = `${supplier.name.slice(0, 2).toUpperCase()}${between(10000, 99999)}`;
        const billLines: Row[] = [];
        const bill = invoiceOrder(ctx, order, lines, dateOf(billDay), supplier.terms_days, ref, billLines);
        const payDay = billDay + supplier.terms_days - between(0, 3);
        on(payDay, () => owing(bill) > 0 && payInvoice(ctx, bill, dateOf(payDay), owing(bill)));
        // Once, a batch of gift boxes arrives crushed and goes back to the supplier for credit.
        const boxes = billLines.find((l) => l.product_id === P.boxM.id);
        if (boxes && !sentBack && d > 50) {
          sentBack = true;
          on(billDay + 2, () => P.boxM.on_hand >= 20 && creditInvoice(ctx, bill, billLines, {
            date: dateOf(billDay + 2), reason: 'Arrived crushed', restock: true, lines: [{ line: boxes, qty: 20 }],
          }));
        }
      });
    });
    return order;
  };

  const reorder = (d: number) => {
    const bySupplier = new Map<string, { product_id: string; qty: number }[]>();
    for (const p of purchasable) {
      if (p.on_hand + (onOrder.get(p.id) ?? 0) < p.reorder_point) {
        if (!bySupplier.has(p.supplier_id)) bySupplier.set(p.supplier_id, []);
        bySupplier.get(p.supplier_id)!.push({ product_id: p.id, qty: p.reorder_qty });
      }
    }
    for (const [supplierId, items] of bySupplier) {
      const supplier = Object.values(sup).find((s) => s.id === supplierId)!;
      purchase(d, supplier, items, (LEAD[supplier.name] ?? 6) + between(-1, 1));
    }
  };

  const produce = (d: number) => {
    for (const b of boms) {
      if (b.product.on_hand >= b.product.reorder_point) continue;
      const planned = { qty: b.product.reorder_qty } as Row;
      if (requirements(ctx, planned, b.bom, b.lines).some((n) => n.short > 0)) continue; // wait for components
      const wo = createWorkOrder(ctx, b.product.id, b.product.reorder_qty, dateOf(d));
      completeWorkOrder(ctx, wo, b.bom, b.lines, dateOf(d));
    }
  };

  const deliver = (d: number, order: Row, lines: Row[], customer: (typeof customers)[number], attempt = 0) => {
    const qtys: Record<string, number> = {};
    let any = false;
    for (const l of lines) {
      const p = ctx.product(l.product_id);
      if (p.kind !== 'stock') continue;
      const qty = Math.min(l.qty - l.qty_moved, Math.floor(p.on_hand));
      if (qty > 0) {
        qtys[l.id] = qty;
        any = true;
      }
    }
    if (any) {
      shipOrder(ctx, order, lines, dateOf(d), qtys);
      const invLines: Row[] = [];
      const inv = invoiceOrder(ctx, order, lines, dateOf(d), customer.row.terms_days, '', invLines);
      const payDay = d + customer.row.terms_days + customer.late + between(-4, 2);
      on(payDay, () => owing(inv) > 0 && payInvoice(ctx, inv, dateOf(payDay), owing(inv)));
      // Now and then a customer sends something back and gets a credit note.
      if (rand() < 0.07) {
        const back = pick(invLines.filter((l) => ctx.product(l.product_id).kind === 'stock'));
        const backDay = d + between(3, 9);
        on(backDay, () => {
          const credit = creditInvoice(ctx, inv, invLines, {
            date: dateOf(backDay), reason: pick(['Damaged in transit', 'Ordered too many', 'Short-dated stock']), restock: true,
            lines: [{ line: back, qty: Math.min(back.qty, between(1, 4)) }],
          });
          // If the invoice was already paid, the credit becomes a refund a few days later.
          if (owing(credit) > 0) on(backDay + 3, () => payInvoice(ctx, credit, dateOf(backDay + 3), owing(credit)));
        });
      }
    }
    if (order.status !== 'done' && attempt < 4) on(d + 4, () => deliver(d + 4, order, lines, customer, attempt + 1));
  };

  const sell = (d: number) => {
    const customer = pick(customers.flatMap((c) => Array(c.size).fill(c)));
    const items: { product_id: string; qty: number }[] = [];
    const season = d > DAYS - 45 ? 1.6 : 1; // busier in the run-up to today
    if (customer.hampers && rand() < 0.75) {
      items.push({ product_id: pick([P.hampTea, P.hampTea, P.hampOrc]).id, qty: Math.round(between(4, 12) * season) });
      if (rand() < 0.4) items.push({ product_id: pick(resale).id, qty: between(6, 12) });
    } else {
      const chosen = new Set<Row>();
      const n = between(2, 5);
      while (chosen.size < n) chosen.add(pick(resale));
      for (const p of chosen) items.push({ product_id: p.id, qty: between(2, 5) * customer.size * 2 });
    }
    items.push({ product_id: P.delivery.id, qty: 1 });
    const { order, lines } = createOrder(ctx, 'sale', { partner_id: customer.row.id, date: dateOf(d) }, items);
    confirmOrder(ctx, order);
    const shipDay = d + (weekday(d) === 5 ? 3 : 1);
    on(shipDay, () => deliver(shipDay, order, lines, customer));
  };

  const overheads: [string, string, number][] = [
    ['6000', 'Rent for the unit', 95000],
    ['6100', 'Wages', 265000],
    ['6300', 'Electricity and water', 14200],
    ['6400', 'Software subscriptions', 4900],
  ];

  // Opening stock: one generous order per supplier in the first week.
  purchase(1, sup.tea, [P.teaEB, P.teaEG, P.teaMN].map((p) => ({ product_id: p.id, qty: p.reorder_qty })), 4);
  purchase(1, sup.dates, [P.datMJ, P.datDN, P.pist, P.almd].map((p) => ({ product_id: p.id, qty: p.reorder_qty })), 5);
  purchase(2, sup.pantry, [P.honWF, P.honAC, P.oil, P.choc].map((p) => ({ product_id: p.id, qty: p.reorder_qty })), 4);
  purchase(2, sup.pack, [P.boxM, P.boxL, P.wool, P.ribbon, P.card].map((p) => ({ product_id: p.id, qty: p.reorder_qty })), 5);

  for (let d = 0; d <= DAYS; d++) {
    for (const fn of events.get(d) ?? []) fn(); // receipts, bills, deliveries and payments that fall due today
    if (dateOf(d).slice(8) === '01') {
      for (const [code, memo, amount] of overheads) {
        manual(d, memo, [{ account_id: acct.get(code)!, debit: amount }, { account_id: bank, credit: amount }]);
      }
    }
    if (d < 8) continue; // still waiting for opening stock
    produce(d);
    if (d <= DAYS - 6) reorder(d); // stop buying near the end so there is something to reorder
    const wd = weekday(d);
    if (wd === 0 || wd === 6) continue;
    const rate = (0.75 + (0.55 * d) / DAYS) * (d > DAYS - 45 ? 1.45 : 1);
    let n = Math.floor(rate) + (rand() < rate % 1 ? 1 : 0);
    while (n-- > 0) sell(d);
    if (d % 21 === 10) {
      const { order, lines } = createOrder(ctx, 'purchase', { partner_id: sup.courier.id, date: dateOf(d) }, [{ product_id: P.courier.id, qty: between(2, 4) }]);
      confirmOrder(ctx, order);
      const bill = invoiceOrder(ctx, order, lines, dateOf(d), 14, `SW${between(10000, 99999)}`);
      on(d + 13, () => payInvoice(ctx, bill, dateOf(d + 13), owing(bill)));
    }
  }

  // A few documents left at early stages so there is something to work on straight away.
  createOrder(ctx, 'sale', { partner_id: customers[2].row.id, date: today, notes: 'Quote for the spring menu' }, [
    { product_id: P.oil.id, qty: 24 }, { product_id: P.honAC.id, qty: 18 }, { product_id: P.delivery.id, qty: 1 },
  ]);
  createOrder(ctx, 'sale', { partner_id: customers[10].row.id, date: addDays(today, -1), notes: 'Welcome hampers for guest rooms' }, [
    { product_id: P.hampOrc.id, qty: 12 }, { product_id: P.delivery.id, qty: 1 },
  ]);
  createOrder(ctx, 'purchase', { partner_id: sup.tea.id, date: today, due_date: addDays(today, 6) }, [
    { product_id: P.teaMN.id, qty: 120 }, { product_id: P.teaEG.id, qty: 100 },
  ]);
  createWorkOrder(ctx, P.hampTea.id, 20, today);
}

function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
