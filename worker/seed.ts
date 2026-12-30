// First-run setup: the chart of accounts every company starts with, and an optional
// demo company whose history is produced by running six months of trading through
// the same posting engine the live app uses. Nothing here is hand-written ledger data.

import { Ctx, Row, addDays, uid } from './core/ctx';
import { createDeal, logDeal, winDeal } from './core/crm';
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
  /** Nothing may be posted on or before this date. Empty when no period has been closed. */
  lock_date: string;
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
  'activity', 'deal_log', 'deals', 'journal_lines', 'journal_entries', 'payments', 'invoice_lines', 'invoices', 'shipment_lines', 'shipments',
  'order_lines', 'orders', 'work_orders', 'bom_lines', 'boms', 'stock_moves', 'supplier_prices', 'budgets', 'products',
  'partners', 'tax_codes', 'accounts', 'settings',
];
export const USER_TABLES = ['sessions', 'users', 'sign_in_limits'];

export const DEMO_COMPANY_NAME = 'Harbour Lane Coffee Roasters Ltd';

/** Builds a fresh company. Returns a Ctx whose statements create everything. */
/**
 * `days` is how much history the demo company gets. The app uses six months, which builds in a
 * fraction of a second. The analytics export asks for three years, so there are whole seasons to study.
 */
export function buildCompany(company: Company, standardRate: number, today: string, days = 182): Ctx {
  const ctx = new Ctx({}, {}, new Map(), new Map());
  ctx.guard = false; // the tables are empty, so there is nothing to have gone stale
  ctx.today = today;
  ctx.touch();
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
  if (company.demo) buildDemo(ctx, accounts, std.id, zero.id, today, days);
  return ctx;
}

const trim = (n: number) => String(Math.round(n * 100) / 100);

// ---------- Demo company: Harbour Lane Coffee Roasters Ltd (fictional) ----------
//
// A small roastery. It buys green coffee and packaging, roasts and packs its own blends
// (green beans lose about 15% of their weight in the roaster, which the recipes allow for),
// and sells to cafes, shops, hotels and offices. A gift box is made from three finished bags,
// so the recipes are two levels deep.

/** The kind of customer, kept in the notes field so reports can group by it. */
const TRADE = { cafe: 'Café and hospitality', shop: 'Retail', office: 'Office' };

/** How a supplier behaves: quoted lead time, how early or late it tends to be, and how often it splits or botches a delivery. */
type Behaviour = { lead: number; early: number; late: number; split: number; faulty: number };

function buildDemo(ctx: Ctx, acct: Map<string, string>, std: string, zero: string, today: string, DAYS: number) {
  const rand = mulberry32(20271);
  const between = (a: number, b: number) => a + Math.floor(rand() * (b - a + 1));
  const pick = <T,>(xs: T[]) => xs[Math.floor(rand() * xs.length)];

  const partner = (kind: string, name: string, contact: string, city: string, terms: number, notes = ''): Row =>
    ctx.insert('partners', {
      id: uid(), kind, name, contact, city, terms_days: terms, notes,
      email: `${contact.split(' ')[0].toLowerCase()}@${name.toLowerCase().replace(/[^a-z]+/g, '')}.example`,
      phone: `01632 ${between(960000, 960999)}`, archived: 0,
    });

  const behaviour = new Map<string, Behaviour>();
  const supplier = (name: string, contact: string, city: string, terms: number, b: Behaviour) => {
    const row = partner('supplier', name, contact, city, terms);
    behaviour.set(row.id, b);
    return row;
  };
  const sup = {
    cordillera: supplier('Cordillera Green Coffee Importers', 'Hannah Whitcombe', 'London', 30, { lead: 9, early: 1, late: 1, split: 0.05, faulty: 0 }),
    rift: supplier('Rift Valley Coffee Traders', 'Yusuf Rahmani', 'Birmingham', 30, { lead: 12, early: 0, late: 6, split: 0.3, faulty: 0 }),
    meridian: supplier('Atlas Bean Brokers', 'Ellen Foster', 'Liverpool', 45, { lead: 14, early: 0, late: 3, split: 0.15, faulty: 0 }),
    brightfold: supplier('Brightfold Packaging', 'Callum Reyes', 'Leeds', 30, { lead: 6, early: 1, late: 0, split: 0, faulty: 0.3 }),
    packright: supplier('PackRight Direct', 'Meera Solanki', 'Manchester', 30, { lead: 8, early: 1, late: 0, split: 0, faulty: 0 }),
    kettle: supplier('Kettle & Cup Supplies', 'Owen Blake', 'Bristol', 14, { lead: 5, early: 0, late: 2, split: 0, faulty: 0 }),
    courier: supplier('Swiftline Couriers', 'Priya Nair', 'Bristol', 14, { lead: 1, early: 0, late: 0, split: 0, faulty: 0 }),
  };

  // name, contact, city, terms, size (order weight), days late when paying, what they buy
  const customerSpec: [string, string, string, number, number, number, 'cafe' | 'shop' | 'office'][] = [
    ['The Copper Kettle Café', 'Maya Lindqvist', 'Bath', 30, 3, 0, 'cafe'],
    ['Quayside Espresso Bar', 'Idris Okafor', 'Plymouth', 14, 2, 2, 'cafe'],
    ['Rosewood Tea Rooms', 'Charlotte Penrose', 'Cheltenham', 30, 2, 26, 'cafe'],
    ['Bramble & Thyme Bistro', 'Lewis Carter', 'Wells', 14, 1, 9, 'cafe'],
    ['Saffron Street Kitchen', 'Zaynab Karimi', 'Bristol', 30, 2, 0, 'cafe'],
    ['Tidewater Hotel', 'Elena Vasquez', 'Weston-super-Mare', 30, 3, 5, 'cafe'],
    ['Fernhill Farm Shop', 'Tom Ashworth', 'Taunton', 30, 3, 4, 'shop'],
    ['Larder & Vine Delicatessen', 'Sofia Marchetti', 'Bristol', 30, 3, 0, 'shop'],
    ['Northgate Wholefoods', 'Amara Siddiqui', 'Gloucester', 30, 4, 0, 'shop'],
    ['Greenacre Garden Centre', 'Robert Finch', 'Swindon', 30, 2, 0, 'shop'],
    ['Hollis & Wren Solicitors', 'Grace Hollis', 'Bristol', 30, 1, 0, 'office'],
    ['Meridian Architects', 'Daniel Osei', 'Cardiff', 30, 1, 33, 'office'],
  ];
  const customers = customerSpec.map(([name, contact, city, terms, size, late, type]) => ({
    row: partner('customer', name, contact, city, terms, TRADE[type]), size, late, type,
  }));

  /** Who sells each bought product and at what price. The first source is the usual one. */
  const sources = new Map<string, { supplier: Row; price: number }[]>();

  const product = (
    sku: string, name: string, category: string, uom: string, sale: number, tax: string, rop: number, roq: number,
    from: [Row, number][] = [], opts: Partial<Row> = {},
  ): Row => {
    const main = from[0];
    const p = {
      id: uid(), sku, name, kind: 'stock', category, uom, sale_price: sale, purchase_price: main?.[1] ?? 0, tax_code_id: tax,
      supplier_id: main?.[0].id ?? null, expense_account_id: null, reorder_point: rop, reorder_qty: roq,
      manufactured: 0, on_hand: 0, stock_value: 0, archived: 0, lead_time_days: main ? behaviour.get(main[0].id)!.lead : 2, ...opts,
    };
    ctx.insert('products', p);
    ctx.products.set(p.id, p);
    if (from.length) {
      sources.set(p.id, from.map(([s, price]) => ({ supplier: s, price })));
      for (const [s, price] of from) {
        ctx.insert('supplier_prices', { id: uid(), product_id: p.id, supplier_id: s.id, price, lead_time_days: behaviour.get(s.id)!.lead });
      }
    }
    return p;
  };
  const made = { manufactured: 1 };

  const P = {
    // Green coffee, bought by the kilo. Most have a second source at a different price and speed.
    brazil: product('GRN-BRA', 'Green coffee, Brazil Santos', 'Green coffee', 'kg', 0, zero, 130, 300, [[sup.cordillera, 420], [sup.meridian, 395]]),
    colombia: product('GRN-COL', 'Green coffee, Colombia Supremo', 'Green coffee', 'kg', 0, zero, 90, 200, [[sup.cordillera, 560], [sup.meridian, 535]]),
    ethiopia: product('GRN-ETH', 'Green coffee, Ethiopia Sidamo', 'Green coffee', 'kg', 0, zero, 50, 100, [[sup.rift, 640], [sup.cordillera, 690]]),
    decaf: product('GRN-DEC', 'Green coffee, decaf Colombia', 'Green coffee', 'kg', 0, zero, 25, 60, [[sup.cordillera, 690]]),
    // Packaging
    bag250: product('BAG-250', 'Valve bag 250g', 'Packaging', 'each', 0, std, 220, 600, [[sup.brightfold, 14], [sup.packright, 12]]),
    bag1kg: product('BAG-1KG', 'Valve bag 1kg', 'Packaging', 'each', 0, std, 200, 600, [[sup.brightfold, 26], [sup.packright, 23]]),
    label: product('LBL-STD', 'Printed label', 'Packaging', 'each', 0, std, 400, 1500, [[sup.brightfold, 3], [sup.packright, 3]]),
    giftBox: product('BOX-GIFT', 'Gift box for three bags', 'Packaging', 'each', 0, std, 30, 100, [[sup.brightfold, 120]]),
    // Bought and sold as they are
    filters: product('FLT-100', 'Paper filters, pack of 100', 'Brewing supplies', 'pack', 390, std, 30, 100, [[sup.kettle, 210]]),
    cups: product('CUP-50', 'Takeaway cups, sleeve of 50', 'Brewing supplies', 'sleeve', 420, std, 30, 100, [[sup.kettle, 240]]),
    // Roasted and packed in-house
    house1kg: product('HB-1KG', 'House Blend 1kg', 'Roasted coffee', 'bag', 1750, zero, 40, 60, [], made),
    espresso1kg: product('ESP-1KG', 'Espresso Blend 1kg', 'Roasted coffee', 'bag', 1890, zero, 40, 60, [], made),
    house250: product('HB-250', 'House Blend 250g', 'Roasted coffee', 'bag', 520, zero, 50, 96, [], made),
    ethiopia250: product('SO-ETH-250', 'Ethiopia Sidamo single origin 250g', 'Roasted coffee', 'bag', 690, zero, 36, 60, [], made),
    decaf250: product('DEC-250', 'Decaf Colombia 250g', 'Roasted coffee', 'bag', 640, zero, 30, 48, [], made),
    giftTrio: product('GIFT-TRIO', 'Coffee gift box, three 250g bags', 'Gifts', 'each', 2400, std, 10, 20, [], made),
    // Services
    delivery: product('SVC-DELIVERY', 'Delivery charge', 'Services', 'each', 600, std, 0, 0, [], { kind: 'service' }),
    courier: product('SVC-COURIER', 'Courier collection', 'Services', 'each', 0, std, 0, 0, [[sup.courier, 4500]], {
      kind: 'service', expense_account_id: acct.get('6200'),
    }),
  };

  // Recipes. 290g of green coffee makes a 250g bag: the rest is lost as moisture in the roaster.
  const bom = (product: Row, parts: [Row, number][]) => {
    const b = ctx.insert('boms', { id: uid(), product_id: product.id, output_qty: 1 });
    const lines = parts.map(([c, qty]) => ctx.insert('bom_lines', { bom_id: b.id, component_id: c.id, qty }));
    return { bom: b, lines, product };
  };
  const boms = [
    bom(P.house1kg, [[P.brazil, 0.72], [P.colombia, 0.44], [P.bag1kg, 1], [P.label, 1]]),
    bom(P.espresso1kg, [[P.brazil, 0.58], [P.colombia, 0.35], [P.ethiopia, 0.23], [P.bag1kg, 1], [P.label, 1]]),
    bom(P.house250, [[P.brazil, 0.18], [P.colombia, 0.11], [P.bag250, 1], [P.label, 1]]),
    bom(P.ethiopia250, [[P.ethiopia, 0.29], [P.bag250, 1], [P.label, 1]]),
    bom(P.decaf250, [[P.decaf, 0.29], [P.bag250, 1], [P.label, 1]]),
    bom(P.giftTrio, [[P.house250, 1], [P.ethiopia250, 1], [P.decaf250, 1], [P.giftBox, 1]]), // made from finished bags
  ];

  const purchasable = [P.brazil, P.colombia, P.ethiopia, P.decaf, P.bag250, P.bag1kg, P.label, P.giftBox, P.filters, P.cups];

  // The budget: what the owner planned at the start of the period, set against what actually happens.
  const start = addDays(today, -DAYS);
  const long = DAYS > 365; // a long history gets a yearly pattern: coffee sells in the cold months, gifts before Christmas
  const dayOfYear = (d: number) => {
    const date = new Date(addDays(start, d) + 'T00:00:00Z');
    return (date.getTime() - Date.UTC(date.getUTCFullYear(), 0, 1)) / 86_400_000;
  };
  const season = (d: number) => (long ? 1 + 0.2 * Math.cos((2 * Math.PI * (dayOfYear(d) - 15)) / 365) : d > DAYS - 45 ? 1.3 : 1);
  const giftSeason = (d: number) => (long ? (dayOfYear(d) > 305 && dayOfYear(d) < 357 ? 2.4 : 0.7) : d > DAYS - 45 ? 1.5 : 1);
  /** Orders taken per working day. */
  const salesRate = (d: number) => (1.15 + (0.75 * d) / DAYS) * season(d);
  const firstMonth = start.slice(0, 7);
  const monthAfter = (m: string, n: number) => {
    const d = new Date(m + '-01T00:00:00Z');
    d.setUTCMonth(d.getUTCMonth() + n);
    return d.toISOString().slice(0, 7);
  };
  const overheads: [string, string, number][] = [
    ['6000', 'Rent for the roastery', 125000],
    ['6100', 'Wages', 395000],
    ['6300', 'Gas, electricity and water', 38000],
    ['6400', 'Software subscriptions', 4900],
  ];
  // Planned sales per day: nothing until the first coffee is roasted, then growing steadily.
  const firstSale = 24; // the first green coffee takes a fortnight or more to arrive and be roasted
  const plannedSales = (d: number) =>
    d < firstSale ? 0 : long ? (19000 + (15000 * (d - firstSale)) / DAYS) * season(d) : 24000 + 101 * (d - firstSale);
  const salesPlan = new Map<string, number>();
  const budgetMonths = Math.ceil(DAYS / 30.4) + 4;
  for (let d = 0; d < DAYS + 130; d++) {
    const month = addDays(start, d).slice(0, 7);
    salesPlan.set(month, (salesPlan.get(month) ?? 0) + plannedSales(d));
  }
  for (let i = 0; i < budgetMonths; i++) {
    const month = monthAfter(firstMonth, i);
    const sales = Math.round((salesPlan.get(month) ?? 0) / 1000) * 1000;
    const plan: [string, number][] = [['4000', sales], ['5000', Math.round(sales * 0.33)]];
    // Overheads are paid on the 1st, so a month the business started part-way through has none.
    if (i > 0 || start.slice(8) === '01') plan.push(['6200', 16000], ...overheads.map(([code, , amount]) => [code, amount] as [string, number]));
    for (const [code, amount] of plan) if (amount > 0) ctx.insert('budgets', { id: uid(), account_id: acct.get(code)!, month, amount });
  }

  // ----- Run the business day by day. Anything scheduled after today simply has not happened yet. -----
  const dateOf = (d: number) => addDays(start, d);
  const weekday = (d: number) => new Date(dateOf(d) + 'T00:00:00Z').getUTCDay();
  const events = new Map<number, (() => void)[]>();
  const on = (d: number, fn: () => void) => {
    if (d > DAYS) return;
    if (!events.has(d)) events.set(d, []);
    events.get(d)!.push(fn);
  };
  const onOrder = new Map<string, number>();
  const firstOrders = new Map<string, Row>(); // customer id -> their first order, which the CRM shows as a won deal
  const bank = ctx.roles.bank;
  const manual = (d: number, memo: string, lines: any[]) =>
    postJournal(ctx, dateOf(d), memo, { ref_type: 'manual', ref_id: null, ref_number: null }, lines);

  const capital = long ? 6500000 : 3500000; // three years of trading need more to start with than six months
  manual(0, "Owner's capital paid in", [{ account_id: bank, debit: capital }, { account_id: ctx.roles.capital, credit: capital }]);

  const purchase = (d: number, supplier: Row, items: { product_id: string; qty: number; unit_price: number }[]) => {
    const b = behaviour.get(supplier.id)!;
    const { order, lines } = createOrder(ctx, 'purchase', { partner_id: supplier.id, date: dateOf(d), due_date: dateOf(d + b.lead) }, items);
    confirmOrder(ctx, order);
    for (const it of items) onOrder.set(it.product_id, (onOrder.get(it.product_id) ?? 0) + it.qty);
    const arrives = d + b.lead + between(-b.early, b.late); // suppliers are not always on time
    const receive = (day: number, share: number, last: boolean) => on(day, () => {
      const qtys: Record<string, number> = {};
      for (const l of lines) {
        qtys[l.id] = last ? l.qty - l.qty_moved : Math.floor(l.qty * share);
        onOrder.set(l.product_id, (onOrder.get(l.product_id) ?? 0) - qtys[l.id]);
      }
      if (Object.values(qtys).some((q) => q > 0)) shipOrder(ctx, order, lines, dateOf(day), qtys);
      if (!last) return;
      const billDay = day + between(1, 3);
      on(billDay, () => {
        const billLines: Row[] = [];
        const ref = `${supplier.name.slice(0, 2).toUpperCase()}${between(10000, 99999)}`;
        const bill = invoiceOrder(ctx, order, lines, dateOf(billDay), supplier.terms_days, ref, billLines);
        const payDay = billDay + supplier.terms_days - between(0, 3);
        on(payDay, () => owing(bill) > 0 && payInvoice(ctx, bill, dateOf(payDay), owing(bill)));
        // Some deliveries have faulty goods in them, which go back for credit.
        if (rand() < b.faulty) {
          const bad = pick(billLines.filter((l) => ctx.product(l.product_id).kind === 'stock'));
          const qty = Math.max(1, Math.round(bad.qty * (between(4, 9) / 100)));
          on(billDay + 2, () => ctx.product(bad.product_id).on_hand >= qty && creditInvoice(ctx, bill, billLines, {
            date: dateOf(billDay + 2), reason: pick(['Arrived damaged', 'Printed wrongly', 'Seals faulty']), restock: true, lines: [{ line: bad, qty }],
          }));
        }
      });
    });
    if (rand() < b.split) {
      receive(arrives, 0.7, false); // most of it now, the rest a few days later
      receive(arrives + between(3, 6), 1, true);
    } else receive(arrives, 1, true);
    return order;
  };

  const reorder = (d: number) => {
    const bySupplier = new Map<string, { supplier: Row; items: { product_id: string; qty: number; unit_price: number }[] }>();
    for (const p of purchasable) {
      // Over a long history the buyer keeps more stock in the busy season and less in the quiet one.
      const level = long ? Math.min(1.5, Math.max(0.6, salesRate(d) / 1.9)) : 1;
      if (p.on_hand + (onOrder.get(p.id) ?? 0) >= p.reorder_point * level) continue;
      const options = sources.get(p.id)!;
      const source = options.length > 1 && rand() < 0.3 ? options[1] : options[0]; // now and then try the second source
      if (!bySupplier.has(source.supplier.id)) bySupplier.set(source.supplier.id, { supplier: source.supplier, items: [] });
      bySupplier.get(source.supplier.id)!.items.push({ product_id: p.id, qty: p.reorder_qty, unit_price: source.price });
    }
    for (const { supplier, items } of bySupplier.values()) purchase(d, supplier, items);
  };

  const produce = (d: number) => {
    for (const b of boms) { // the bags come before the gift box that is made from them
      if (b.product.on_hand >= b.product.reorder_point) continue;
      const planned = { qty: b.product.reorder_qty } as Row;
      if (requirements(ctx, planned, b.bom, b.lines).some((n) => n.short > 0)) continue; // wait for materials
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
            date: dateOf(backDay), reason: pick(['Damaged in transit', 'Ordered too many', 'Wrong grind sent']), restock: true,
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
    const busy = giftSeason(d); // gift boxes sell hardest in the run-up to today, or to Christmas in a long history
    if (customer.type === 'cafe') {
      items.push({ product_id: pick([P.house1kg, P.espresso1kg, P.espresso1kg]).id, qty: between(3, 7) * customer.size });
      if (rand() < 0.45) items.push({ product_id: P.house1kg.id, qty: between(2, 4) * customer.size });
      if (rand() < 0.4) items.push({ product_id: pick([P.filters, P.cups]).id, qty: between(2, 5) });
    } else if (customer.type === 'shop') {
      const chosen = new Set<Row>([P.house250]);
      const n = between(2, 3);
      while (chosen.size < n) chosen.add(pick([P.ethiopia250, P.decaf250, P.house250]));
      for (const p of chosen) items.push({ product_id: p.id, qty: between(3, 6) * customer.size });
      if (rand() < 0.3) items.push({ product_id: P.giftTrio.id, qty: Math.round(between(2, 4) * busy) });
    } else {
      items.push({ product_id: P.house1kg.id, qty: between(2, 5) });
      if (rand() < 0.7) items.push({ product_id: P.giftTrio.id, qty: Math.round(between(3, 8) * busy) });
    }
    // The same product twice on one order reads oddly, so merge duplicates.
    const merged = new Map<string, number>();
    for (const it of items) merged.set(it.product_id, (merged.get(it.product_id) ?? 0) + it.qty);
    const orderItems = [...merged].map(([product_id, qty]) => ({ product_id, qty }));
    orderItems.push({ product_id: P.delivery.id, qty: 1 });
    const { order, lines } = createOrder(ctx, 'sale', { partner_id: customer.row.id, date: dateOf(d) }, orderItems);
    confirmOrder(ctx, order);
    if (!firstOrders.has(customer.row.id)) firstOrders.set(customer.row.id, order);
    const shipDay = d + (weekday(d) === 5 ? 3 : 1);
    on(shipDay, () => deliver(shipDay, order, lines, customer));
  };

  // Opening stock: one generous order per supplier in the first days.
  const opening = (d: number, supplier: Row, products: Row[]) =>
    purchase(d, supplier, products.map((p) => ({ product_id: p.id, qty: p.reorder_qty, unit_price: p.purchase_price })));
  opening(1, sup.cordillera, [P.brazil, P.colombia, P.decaf]);
  opening(1, sup.rift, [P.ethiopia]);
  opening(2, sup.brightfold, [P.bag250, P.bag1kg, P.label, P.giftBox]);
  opening(2, sup.kettle, [P.filters, P.cups]);

  for (let d = 0; d <= DAYS; d++) {
    for (const fn of events.get(d) ?? []) fn(); // receipts, bills, deliveries and payments that fall due today
    if (dateOf(d).slice(8) === '01') {
      for (const [code, memo, planned] of overheads) {
        const amount = code === '6300' ? Math.round((planned * between(84, 124)) / 10000) * 100 : planned; // energy bills vary
        manual(d, memo, [{ account_id: acct.get(code)!, debit: amount }, { account_id: bank, credit: amount }]);
      }
    }
    if (d < 10) continue; // still waiting for the opening deliveries
    produce(d);
    if (d <= DAYS - 6) reorder(d); // stop buying near the end so there is something to reorder
    const wd = weekday(d);
    if (wd === 0 || wd === 6 || d < firstSale) continue;
    const rate = salesRate(d);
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
  const spring = createOrder(ctx, 'sale', { partner_id: customers[7].row.id, date: today, notes: 'Quote for the spring range' }, [
    { product_id: P.ethiopia250.id, qty: 24 }, { product_id: P.decaf250.id, qty: 18 }, { product_id: P.delivery.id, qty: 1 },
  ]);
  const welcome = createOrder(ctx, 'sale', { partner_id: customers[5].row.id, date: addDays(today, -1), notes: 'Welcome gifts for guest rooms' }, [
    { product_id: P.giftTrio.id, qty: 12 }, { product_id: P.delivery.id, qty: 1 },
  ]);
  createOrder(ctx, 'purchase', { partner_id: sup.rift.id, date: today, due_date: addDays(today, 12) }, [
    { product_id: P.ethiopia.id, qty: 100, unit_price: 640 },
  ]);
  createWorkOrder(ctx, P.house250.id, 96, today);
  if (!long) buildDeals(ctx, today, customers.map((c) => c.row), firstOrders, spring.order, welcome.order);
}

/**
 * The CRM side of the demo: how some of the customers above were won, who was lost, and who is being
 * talked to now. Won deals point at the customer's real first order, so the figures agree with Sales.
 */
function buildDeals(ctx: Ctx, today: string, customers: Row[], firstOrders: Map<string, Row>, spring: Row, welcome: Row) {
  const REP = 'Nadia Rahman';
  const ago = (n: number) => addDays(today, -n);
  const person = (p: Row) => ({ partner_id: p.id, company: p.name, contact: p.contact, email: p.email, phone: p.phone, city: p.city });
  const prospect = (company: string, contact: string, city: string, n: number) => ({
    company, contact, city, phone: `01632 960${n}`, email: `${contact.split(' ')[0].toLowerCase()}@${company.toLowerCase().replace(/[^a-z]+/g, '')}.example`,
  });

  // Won: customer, how they found us, days from enquiry to order, what was said along the way
  const won: [number, string, number, string, string][] = [
    [0, 'Referral', 12, 'Regular espresso supply', 'Tried the Espresso Blend on site. Wants delivery every fortnight.'],
    [6, 'Trade show', 26, 'Stock the 250g range', 'Met at the regional food show. Asked for shelf-ready packs.'],
    [8, 'Website', 19, 'Wholesale 250g bags', 'Comparing three roasters. Liked that we print the roast date.'],
    [4, 'Referral', 9, 'House Blend for the kitchen', 'The Copper Kettle recommended us.'],
    [10, 'Walk-in', 15, 'Coffee for the office', 'Staff voted for the House Blend.'],
    [9, 'Trade show', 31, 'Coffee for the garden centre shop', 'Needed sign-off from the owner, who was away.'],
  ];
  const past: { created: string; add: () => void }[] = won.flatMap(([i, source, took, title, note]) => {
    const p = customers[i], order = firstOrders.get(p.id);
    if (!order) return [];
    const created = addDays(order.date, -took);
    return [{ created, add: () => {
      const deal = createDeal(ctx, { ...person(p), title, source, order_id: order.id, value: order.subtotal, stage: 'quoted' }, created, REP);
      logDeal(ctx, deal, addDays(created, 2), 'call', note, REP);
      logDeal(ctx, deal, addDays(created, Math.max(3, took - 4)), 'stage', `Quote ${order.number} sent`, REP);
      winDeal(ctx, deal, order, order.date, REP);
    } }];
  });

  // Lost: who, how they found us, value, days ago it started, days it lasted, why, what was said
  const lost: [Row, string, string, number, number, number, string, string][] = [
    [prospect('Kingfisher Lodge Hotel', 'Marcus Dell', 'Exeter', 201), 'Cold call', 'Breakfast coffee for 40 rooms', 62000, 120, 34, 'Price', 'Their current supplier is 9% cheaper on 1kg bags.'],
    [prospect('Fable & Co Bookshop', 'Ines Moreau', 'Bath', 202), 'Website', 'Beans for a new reading corner', 18500, 88, 41, 'Not ready to buy', 'Shop fit-out pushed back to next year.'],
    [prospect('Redcliffe Studios', 'Joel Barrett', 'Bristol', 203), 'Cold call', 'Office coffee, 25 people', 14000, 70, 21, 'No reply', 'Left two messages after sending prices.'],
    [prospect('Marlow Street Bakery', 'Aisha Conteh', 'Cardiff', 204), 'Trade show', 'Espresso for two branches', 54000, 52, 27, 'Chose a competitor', 'Went with a roaster who lends them a machine.'],
  ];
  for (const [who, source, title, value, started, lasted, reason, note] of lost) {
    past.push({ created: ago(started), add: () => {
      const deal = createDeal(ctx, { ...who, title, source, value, stage: 'lost', lost_reason: reason, closed_date: ago(started - lasted) }, ago(started), REP);
      logDeal(ctx, deal, ago(started - 5), 'call', note, REP);
      logDeal(ctx, deal, ago(started - lasted), 'stage', `Lost: ${reason}`, REP);
    } });
  }

  // Open: fields, days since the enquiry, and the log so far (days ago, kind, note)
  const open: [Row, number, [number, string, string][]][] = [
    [{ ...person(customers[7]), title: 'Spring range for the deli counter', source: 'Existing customer', stage: 'quoted', order_id: spring.id, value: spring.subtotal, next_step: 'Call to ask what they thought of the quote', next_date: addDays(today, 3) },
      9, [[6, 'meeting', 'Tasted the Ethiopia and the decaf. Wants both on the shelf by March.'], [0, 'stage', `Quote ${spring.number} sent`]]],
    [{ ...person(customers[5]), title: 'Welcome gifts for guest rooms', source: 'Existing customer', stage: 'quoted', order_id: welcome.id, value: welcome.subtotal, next_step: 'Chase for an answer', next_date: today },
      14, [[11, 'call', 'Would like a gift box in each suite.'], [1, 'stage', `Quote ${welcome.number} sent`]]],
    [{ ...prospect('Appletree Lane Bakery', 'Rosa Whitlock', 'Exeter', 205), title: 'House Blend for a new bakery', source: 'Referral', stage: 'contacted', value: 38000, next_step: 'Drop off 500g of samples', next_date: ago(2) },
      18, [[15, 'call', 'Opening in six weeks. Needs beans, filters and cups.'], [8, 'email', 'Sent the price list and asked about weekly volume.']]],
    [{ ...prospect('Station Yard Workspace', 'Dev Malhotra', 'Bristol', 206), title: 'Coffee for 60 desks', source: 'Website', stage: 'contacted', value: 45000, next_step: 'Visit the site and count machines', next_date: addDays(today, 5) },
      11, [[9, 'email', 'Asked for prices per cup, not per kilo.']]],
    [{ ...prospect('Cobble Hill Farm Shop', 'Hattie Brooks', 'Frome', 207), title: 'Try the 250g range', source: 'Trade show', stage: 'contacted', value: 22000 },
      25, [[22, 'call', 'Interested, but wants to see how the packs look on a shelf.']]],
    [{ ...prospect('Estuary Surf School', 'Finn Garrity', 'Croyde', 208), title: 'Beans and cups for the beach kiosk', source: 'Website', stage: 'new', value: 16000, next_step: 'First call', next_date: addDays(today, 1) }, 2, []],
    [{ ...prospect('Larkspur Dental Practice', 'Dr Samira Haddad', 'Taunton', 209), title: 'Waiting room coffee', source: 'Walk-in', stage: 'new', value: 9000, next_step: 'First call', next_date: today }, 1, []],
  ];
  for (const [fields, started, log] of open) {
    past.push({ created: ago(started), add: () => {
      const deal = createDeal(ctx, fields, ago(started), REP);
      for (const [n, kind, note] of log) logDeal(ctx, deal, ago(n), kind, note, REP);
    } });
  }
  past.sort((a, b) => a.created.localeCompare(b.created)).forEach((p) => p.add()); // so that numbers run in date order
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
