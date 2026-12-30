// The demo gives each visitor a private copy of the company in their own browser (src/demo).
// These tests run the real API on two such copies side by side.
import { readFileSync, readdirSync } from 'node:fs';
import initSqlJs from 'sql.js';
import { beforeAll, describe, expect, it } from 'vitest';
import { SqlDb, asD1 } from '../src/demo/d1';
import { app } from '../worker/app';
import { findDemoUser } from '../worker/auth';
import { buildDemo } from '../worker/routes/admin';

let SQL: Awaited<ReturnType<typeof initSqlJs>>;
beforeAll(async () => { SQL = await initSqlJs(); });

async function visitor() {
  let db: SqlDb = new SQL.Database();
  db.run('PRAGMA foreign_keys = ON');
  for (const file of readdirSync('migrations').sort()) db.run(readFileSync(`migrations/${file}`, 'utf8'));
  const d1 = asD1(() => db);
  await buildDemo(d1, { currency: 'EUR' });
  const call = async (role: string, method: string, path: string, body?: unknown) => {
    const demoUser = (await findDemoUser(d1, role)) ?? undefined;
    const res = await app.fetch(new Request(`http://demo.test/api${path}`, { method, body: body ? JSON.stringify(body) : undefined }), { DB: d1, demoUser });
    return { status: res.status, data: (await res.json()) as any };
  };
  /** What happens between pages: the copy is saved, then opened again. */
  const reopen = () => {
    const bytes = db.export();
    db.close();
    db = new SQL.Database(bytes);
    db.run('PRAGMA foreign_keys = ON');
  };
  const books = async () => {
    const { data } = await call('viewer', 'GET', '/reports/financials?from=2000-01-01&to=2099-12-31');
    const rows = data.trial_balance.rows as { debit: number; credit: number }[];
    return data.balance_sheet.balanced && rows.reduce((t, r) => t + r.debit - r.credit, 0) === 0;
  };
  return { call, reopen, books };
}

describe('private demo copies', () => {
  it('takes an order from sale to payment across four roles, and the books still balance', async () => {
    const v = await visitor();
    const boot = (await v.call('manager', 'GET', '/bootstrap')).data;
    expect(boot.user).toMatchObject({ role: 'manager', is_demo: 1 });
    expect(boot.company).toMatchObject({ demo: true, currency: 'EUR' });
    const product = (await v.call('sales', 'GET', '/products')).data.find((p: any) => p.kind === 'stock' && p.sale_price > 0 && p.on_hand > 5);
    const customer = (await v.call('sales', 'GET', '/partners?kind=customer')).data[0];
    const order = (await v.call('sales', 'POST', '/orders', { kind: 'sale', partner_id: customer.id, confirm: true, lines: [{ product_id: product.id, qty: 2 }] })).data;
    v.reopen();
    expect((await v.call('sales', 'POST', `/orders/${order.id}/ship`, {})).status).toBe(403);
    expect((await v.call('warehouse', 'POST', `/orders/${order.id}/ship`, {})).status).toBe(200);
    const invoice = (await v.call('accounts', 'POST', `/orders/${order.id}/invoice`, {})).data;
    expect((await v.call('accounts', 'POST', `/invoices/${invoice.id}/pay`, {})).status).toBe(200);
    expect((await v.call('viewer', 'GET', `/invoices/${invoice.id}`)).data.invoice.status).toBe('paid');
    expect(await v.books()).toBe(true);
  });

  it("keeps one visitor's changes away from another", async () => {
    const a = await visitor(), b = await visitor();
    const count = async (v: typeof a) => (await v.call('viewer', 'GET', '/orders?kind=sale&status=all&limit=1')).data.total;
    const before = await count(b);
    const product = (await a.call('sales', 'GET', '/products')).data.find((p: any) => p.kind === 'stock' && p.sale_price > 0);
    const customer = (await a.call('sales', 'POST', '/partners', { kind: 'customer', name: 'Only in copy A' })).data;
    await a.call('sales', 'POST', '/orders', { kind: 'sale', partner_id: customer.id, lines: [{ product_id: product.id, qty: 1 }] });
    expect(await count(a)).toBe(before + 1);
    expect(await count(b)).toBe(before);
    expect((await b.call('sales', 'GET', '/partners?kind=customer')).data.some((p: any) => p.name === 'Only in copy A')).toBe(false);
  });

  it('takes a deal from enquiry to order, adding the customer on the way', async () => {
    const v = await visitor();
    const before = (await v.call('viewer', 'GET', '/deals')).data;
    expect(before.summary).toMatchObject({ open: 7, won: 6, lost: 4 });
    for (const d of before.rows.filter((r: any) => r.stage === 'won')) expect(d.order_status).toBe('done'); // real orders, not invented figures
    expect((await v.call('warehouse', 'POST', '/deals', { company: 'X', title: 'y', source: 'Website' })).status).toBe(403);
    const deal = (await v.call('sales', 'POST', '/deals', { company: 'Test Café', title: 'Beans', source: 'Website', value: 10000 })).data;
    expect((await v.call('sales', 'POST', `/deals/${deal.id}/won`)).status).toBe(400); // nothing to accept yet
    await v.call('sales', 'POST', `/deals/${deal.id}/contact`, { kind: 'call', note: 'Keen' });
    const product = (await v.call('sales', 'GET', '/products')).data.find((p: any) => p.sku === 'HB-1KG');
    const quote = (await v.call('sales', 'POST', `/deals/${deal.id}/quote`, { lines: [{ product_id: product.id, qty: 3 }] })).data;
    v.reopen();
    const quoted = (await v.call('sales', 'GET', `/deals/${deal.id}`)).data.deal;
    expect(quoted).toMatchObject({ stage: 'quoted', value: product.sale_price * 3, order_status: 'draft' });
    expect((await v.call('sales', 'POST', `/deals/${deal.id}/won`)).status).toBe(200);
    expect((await v.call('sales', 'GET', `/orders/${quote.order_id}`)).data.order).toMatchObject({ status: 'confirmed', partner_name: 'Test Café' });
    expect((await v.call('viewer', 'GET', '/deals')).data.summary.won).toBe(7);
    // Cancelling the order from the Sales side takes the win back.
    await v.call('sales', 'POST', `/orders/${quote.order_id}/cancel`);
    expect((await v.call('sales', 'GET', `/deals/${deal.id}`)).data.deal).toMatchObject({ stage: 'lost', lost_reason: 'Order cancelled' });
    expect((await v.call('sales', 'POST', `/deals/${deal.id}/reopen`)).status).toBe(200);
    expect(await v.books()).toBe(true);
  });

  it('refuses what the server refuses: owner pages, duplicates, bad references and half-saved work', async () => {
    const v = await visitor();
    for (const path of ['/users', '/activity']) expect((await v.call('manager', 'GET', path)).status).toBe(403);
    expect((await v.call('manager', 'POST', '/admin/erase', {})).status).toBe(403);
    expect((await v.call('viewer', 'POST', '/partners', { kind: 'customer', name: 'x' })).status).toBe(403);
    const [product] = (await v.call('manager', 'GET', '/products')).data;
    expect((await v.call('manager', 'POST', '/products', { sku: product.sku, name: 'Copy', kind: 'stock' })).status).toBe(409);
    v.reopen(); // foreign keys must still be checked after saving and opening
    expect((await v.call('manager', 'POST', '/products', { sku: 'NEW-1', name: 'New', kind: 'stock', supplier_id: 'nobody' })).status).toBe(400);
    expect(await v.books()).toBe(true);
  });

  it('is not signed in without a demo role', async () => {
    const v = await visitor();
    expect((await v.call('nobody', 'GET', '/products')).status).toBe(401);
  });
});

describe('a batch', () => {
  it('saves everything or nothing', async () => {
    const db: SqlDb = new SQL.Database();
    db.run('CREATE TABLE t (n INTEGER UNIQUE)');
    const d1 = asD1(() => db);
    const add = (n: number) => d1.prepare('INSERT INTO t (n) VALUES (?)').bind(n);
    await expect(d1.batch([add(1), add(2), add(1)])).rejects.toThrow('UNIQUE constraint failed: t.n');
    expect(await d1.prepare('SELECT COUNT(*) n FROM t').first()).toEqual({ n: 0 });
    await d1.batch([add(1), add(2)]);
    expect(await d1.prepare('SELECT COUNT(*) n FROM t').first()).toEqual({ n: 2 });
  });
});
