// Setup, sign-in, users, settings, the activity log and CSV import.
import { Hono } from 'hono';
import {
  ROLE_LABELS, ROLE_PERMISSIONS, checkPassword, createUser, demoUserStatements, endSession, hashPassword, listUsers, login,
  startSession, throttle, verifyPassword,
} from '../auth';
import { AppError, Row, uid } from '../core/ctx';
import { adjustStock } from '../core/engine';
import { SERVICE_LEVELS } from '../core/forecast';
import { all, clip, commit, commitInChunks, dateOr, first, loadCtx, need, today } from '../db';
import { AppEnv, Ctxt, audit, body, can } from '../http';
import { BUSINESS_TABLES, Company, USER_TABLES, buildCompany } from '../seed';

export const admin = new Hono<AppEnv>();

const isSecure = (c: Ctxt) => new URL(c.req.url).protocol === 'https:';
/** Cloudflare puts the visitor's address in this header. Local development has none. */
const visitor = (c: Ctxt) => c.req.header('cf-connecting-ip') ?? 'local';
const wipe = (db: D1Database, tables: string[]) => db.batch(tables.map((t) => db.prepare(`DELETE FROM ${t}`)));
const text = (v: unknown) => (v == null ? '' : String(v).trim());

async function getCompany(db: D1Database): Promise<Company | null> {
  const row = await first(db, "SELECT value FROM settings WHERE key='company'");
  return row ? JSON.parse(row.value) : null;
}

/** Books can only be closed up to today: a lock date in the future would stop all new work. */
function lockDate(v: unknown): string {
  const d = dateOr(v);
  if (d > today()) throw new AppError('The lock date cannot be in the future.');
  return d;
}

function companyFrom(b: Row, base?: Company): Company {
  const demo = b.demo === undefined ? !!base?.demo : !!b.demo;
  const level = Number(b.service_level ?? base?.service_level ?? 0.95);
  return {
    name: need(b.name ?? base?.name, 'Company name'),
    currency: String(b.currency || base?.currency || 'GBP').toUpperCase().slice(0, 3),
    locale: String(b.locale || base?.locale || 'en-GB'),
    tax_name: String(b.tax_name || base?.tax_name || 'VAT'),
    // The demo company's details are made up.
    tax_number: clip(b.tax_number ?? base?.tax_number ?? (demo ? 'GB 000 0000 00' : ''), 'Tax number', 40),
    address: clip(b.address ?? base?.address ?? (demo ? 'Unit 4, Harbour Lane Trading Estate\nBristol' : ''), 'Address', 400),
    demo,
    lock_date: b.lock_date === undefined ? base?.lock_date ?? '' : b.lock_date ? lockDate(b.lock_date) : '',
    service_level: SERVICE_LEVELS[String(level)] ? level : 0.95,
    cover_days: Math.min(180, Math.max(7, Math.round(Number(b.cover_days ?? base?.cover_days ?? 28)) || 28)),
  };
}

/** Replaces all business data with a fresh company. Users are left alone, apart from the demo sign-ins. */
async function rebuild(db: D1Database, company: Company, standardRate: number) {
  await wipe(db, BUSINESS_TABLES);
  await db.batch([
    db.prepare('DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE is_demo = 1)'),
    db.prepare('DELETE FROM users WHERE is_demo = 1'),
  ]);
  await commitInChunks(db, buildCompany({ ...company, lock_date: '' }, standardRate, today()));
  if (company.demo) await db.batch(demoUserStatements(db));
}

/** Called nightly by the cron trigger. Does nothing unless the company is the demo. */
export async function rebuildDemo(db: D1Database) {
  const company = await getCompany(db);
  if (!company?.demo) return;
  await rebuild(db, company, 0.2);
  await db.prepare("INSERT INTO activity (at, user_name, action) VALUES (?, 'System', 'Rebuilt the demo company')").bind(new Date().toISOString()).run();
}

// ---------- Setup and sign-in ----------

admin.get('/bootstrap', async (c) => {
  const db = c.env.DB;
  const company = await getCompany(db);
  if (!company) return c.json({ initialized: false });
  const user = c.get('user');
  if (!user) {
    const demo = company.demo ? await all(db, `SELECT role, name FROM users WHERE is_demo = 1 AND active = 1 ORDER BY CASE role WHEN 'manager' THEN 0 WHEN 'viewer' THEN 9 ELSE 1 END, name`) : [];
    return c.json({ initialized: true, user: null, company: { name: company.name, demo: company.demo }, demo_roles: demo.map((d) => ({ ...d, label: ROLE_LABELS[d.role] })) });
  }
  const [tax, accounts] = await Promise.all([
    all(db, 'SELECT * FROM tax_codes ORDER BY rate DESC'),
    all(db, 'SELECT id, code, name, type, role FROM accounts WHERE archived=0 ORDER BY code'),
  ]);
  return c.json({ initialized: true, user: { ...user, role_label: ROLE_LABELS[user.role] }, company, tax_codes: tax, accounts, today: today(), roles: ROLE_LABELS });
});

/** First run only: creates the company and the owner's account, and signs the owner in. */
admin.post('/setup', async (c) => {
  const db = c.env.DB;
  if (await getCompany(db)) throw new AppError('This system is already set up. The owner can start again from Settings.', 409);
  await throttle(db, visitor(c));
  const b = await body(c);
  const rate = Number(b.tax_rate ?? 20) / 100;
  if (!(rate >= 0 && rate < 1)) throw new AppError('Tax rate must be between 0 and 99.');
  const company = companyFrom(b);
  const owner = b.owner && typeof b.owner === 'object' ? b.owner : {};
  checkPassword(owner.password); // fail before anything is written
  await wipe(db, [...BUSINESS_TABLES, ...USER_TABLES]);
  const ownerId = await createUser(db, { ...owner, role: 'owner' });
  await rebuild(db, company, rate);
  c.header('Set-Cookie', await startSession(db, ownerId, isSecure(c)));
  c.set('user', { id: ownerId, email: owner.email, name: owner.name, role: 'owner', is_demo: 0, permissions: ROLE_PERMISSIONS.owner });
  audit(c, company.demo ? 'Set up the demo company' : 'Set up the company');
  return c.json({ ok: true });
});

admin.post('/auth/login', async (c) => {
  const b = await body(c);
  await throttle(c.env.DB, visitor(c));
  const user = await login(c.env.DB, b.email, b.password, visitor(c));
  c.header('Set-Cookie', await startSession(c.env.DB, user.id, isSecure(c)));
  c.set('user', user);
  audit(c, 'Signed in');
  return c.json({ ok: true });
});

/** The demo company lets visitors sign in as a ready-made role without a password. */
admin.post('/auth/demo', async (c) => {
  const b = await body(c);
  const company = await getCompany(c.env.DB);
  if (!company?.demo) throw new AppError('Demo sign-in is only available on the demo company.', 403);
  await throttle(c.env.DB, visitor(c));
  const row = await first(c.env.DB, 'SELECT * FROM users WHERE is_demo = 1 AND active = 1 AND role = ?', String(b.role));
  if (!row) throw new AppError('That demo role does not exist.', 404);
  c.header('Set-Cookie', await startSession(c.env.DB, row.id, isSecure(c)));
  c.set('user', { id: row.id, email: row.email, name: row.name, role: row.role, is_demo: 1, permissions: ROLE_PERMISSIONS[row.role] });
  audit(c, 'Signed in to the demo');
  return c.json({ ok: true });
});

admin.post('/auth/logout', async (c) => {
  c.header('Set-Cookie', await endSession(c.env.DB, c.req.header('cookie'), isSecure(c)));
  return c.json({ ok: true });
});

admin.post('/auth/password', async (c) => {
  const user = c.get('user')!;
  const b = await body(c);
  if (user.is_demo) throw new AppError('Demo sign-ins have no password.', 403);
  const row = await first(c.env.DB, 'SELECT password_hash FROM users WHERE id = ?', user.id);
  if (!(await verifyPassword(String(b.current ?? ''), row?.password_hash))) throw new AppError('Your current password is not right.', 403);
  await c.env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(await hashPassword(checkPassword(b.password)), user.id).run();
  audit(c, 'Changed their password');
  return c.json({ ok: true });
});

// ---------- Owner only: start again, users, settings, activity ----------

admin.post('/admin/rebuild', async (c) => {
  can(c, 'admin');
  const b = await body(c);
  const current = (await getCompany(c.env.DB))!;
  const demo = !!b.demo;
  // Keep the currency and planning settings; swap the identity between the made-up demo company and the real one.
  const company = demo
    ? companyFrom({ name: 'Harbour Lane Coffee Roasters Ltd', demo: true, tax_number: 'GB 000 0000 00', address: 'Unit 4, Harbour Lane Trading Estate\nBristol' }, current)
    : companyFrom({ name: b.name, demo: false, tax_number: current.demo ? '' : current.tax_number, address: current.demo ? '' : current.address }, current);
  const rate = Number(b.tax_rate ?? 20) / 100;
  if (!(rate >= 0 && rate < 1)) throw new AppError('Tax rate must be between 0 and 99.');
  await rebuild(c.env.DB, company, demo ? 0.2 : rate);
  audit(c, demo ? 'Erased everything and reloaded the demo company' : 'Erased everything and started with empty books');
  return c.json({ ok: true });
});

/** Removes everything, users included, and returns the system to its first-run screen. */
admin.post('/admin/erase', async (c) => {
  can(c, 'admin');
  await wipe(c.env.DB, [...BUSINESS_TABLES, ...USER_TABLES]);
  c.header('Set-Cookie', await endSession(c.env.DB, null, isSecure(c)));
  return c.json({ ok: true });
});

admin.get('/users', async (c) => {
  can(c, 'admin');
  return c.json(await listUsers(c.env.DB));
});

admin.post('/users', async (c) => {
  can(c, 'admin');
  const b = await body(c);
  if (b.role === 'owner') throw new AppError('There is one owner. Give this person the General manager role instead.');
  const id = await createUser(c.env.DB, b as any);
  audit(c, `Added ${b.name} as ${ROLE_LABELS[b.role]}`);
  return c.json({ id });
});

admin.put('/users/:id', async (c) => {
  can(c, 'admin');
  const db = c.env.DB;
  const b = await body(c);
  const id = c.req.param('id');
  const target = await first(db, 'SELECT * FROM users WHERE id = ?', id);
  if (!target) throw new AppError('User not found.', 404);
  if (target.is_demo) throw new AppError('Demo sign-ins cannot be changed.');
  const role = String(b.role ?? target.role);
  const active = b.active === undefined ? target.active : b.active ? 1 : 0;
  if (!ROLE_PERMISSIONS[role]) throw new AppError('Choose a role.');
  if (target.role === 'owner' && (role !== 'owner' || !active)) throw new AppError("The owner's role cannot be changed or switched off.");
  if (target.role !== 'owner' && role === 'owner') throw new AppError('There is one owner.');
  const stmts = [db.prepare('UPDATE users SET name = ?, role = ?, active = ? WHERE id = ?').bind(need(b.name ?? target.name, 'Name'), role, active, id)];
  if (b.password) stmts.push(db.prepare('UPDATE users SET password_hash = ?, failed_logins = 0, locked_until = NULL WHERE id = ?').bind(await hashPassword(checkPassword(b.password)), id));
  // Changing a password or switching someone off signs them out everywhere.
  if (b.password || !active) stmts.push(db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id));
  await db.batch(stmts);
  audit(c, `Updated the account of ${target.name}`);
  return c.json({ ok: true });
});

admin.get('/activity', async (c) => {
  can(c, 'admin');
  return c.json(await all(c.env.DB, 'SELECT * FROM activity ORDER BY id DESC LIMIT 300'));
});

admin.put('/settings/company', async (c) => {
  can(c, 'admin');
  const b = await body(c);
  const company = companyFrom(b, (await getCompany(c.env.DB))!);
  await c.env.DB.prepare("UPDATE settings SET value=? WHERE key='company'").bind(JSON.stringify(company)).run();
  audit(c, 'Changed the company settings');
  return c.json(company);
});

const rateOf = (v: unknown) => {
  const rate = Number(v);
  if (!(rate >= 0 && rate < 1)) throw new AppError('Rate must be between 0% and 99%.');
  return rate;
};

admin.post('/tax-codes', async (c) => {
  can(c, 'admin');
  const b = await body(c);
  const row = { id: uid(), name: need(b.name, 'Name'), rate: rateOf(b.rate) };
  await c.env.DB.prepare('INSERT INTO tax_codes (id, name, rate) VALUES (?,?,?)').bind(row.id, row.name, row.rate).run();
  audit(c, `Added tax rate ${row.name}`);
  return c.json(row);
});

admin.put('/tax-codes/:id', async (c) => {
  can(c, 'admin');
  const b = await body(c);
  await c.env.DB.prepare('UPDATE tax_codes SET name=?, rate=? WHERE id=?').bind(need(b.name, 'Name'), rateOf(b.rate), c.req.param('id')).run();
  audit(c, `Changed tax rate ${b.name}`);
  return c.json({ ok: true });
});

// ---------- CSV import ----------
// The browser parses the file and sends rows as JSON. Every row is checked first; if any row is
// wrong nothing is saved, and the reply lists each problem with its row number.

const MAX_ROWS = 1000;
const money = (v: unknown, label: string) => {
  if (text(v) === '') return 0;
  const n = Number(text(v).replace(/[^0-9.-]/g, ''));
  if (!Number.isFinite(n) || n < 0) throw new Error(`${label} must be a number, like 12.50.`);
  return Math.round(n * 100);
};
const number = (v: unknown, label: string) => {
  if (text(v) === '') return 0;
  const n = Number(text(v));
  if (!Number.isFinite(n) || n < 0) throw new Error(`${label} must be a number of zero or more.`);
  return n;
};

function rowsOf(b: Row): Row[] {
  const rows = Array.isArray(b.rows) ? b.rows : [];
  if (!rows.length) throw new AppError('The file has no rows.');
  if (rows.length > MAX_ROWS) throw new AppError(`Import up to ${MAX_ROWS} rows at a time.`);
  return rows;
}

const failed = (c: Ctxt, errors: { row: number; message: string }[]) =>
  c.json({ error: `${errors.length} ${errors.length === 1 ? 'row has a problem' : 'rows have problems'}. Nothing was imported.`, errors }, 400);

admin.post('/import/products', async (c) => {
  can(c, 'stock', 'purchasing');
  const db = c.env.DB;
  const rows = rowsOf(await body(c));
  const ctx = await loadCtx(db);
  const [taxCodes, suppliers] = await Promise.all([all(db, 'SELECT id, rate FROM tax_codes'), all(db, "SELECT id, name FROM partners WHERE kind='supplier' AND archived=0")]);
  const bySku = new Map([...ctx.products.values()].map((p) => [p.sku, p]));
  const supplierByName = new Map(suppliers.map((s) => [s.name.toLowerCase(), s.id]));
  const errors: { row: number; message: string }[] = [];
  const seen = new Set<string>();
  let created = 0, updated = 0;

  rows.forEach((r, i) => {
    try {
      const sku = text(r.sku).toUpperCase();
      const name = text(r.name);
      if (!sku) throw new Error('SKU is missing.');
      if (!name) throw new Error('Name is missing.');
      if (seen.has(sku)) throw new Error(`SKU ${sku} appears more than once in the file.`);
      seen.add(sku);
      const kind = text(r.type).toLowerCase() === 'service' ? 'service' : 'stock';
      const rate = text(r.tax_rate) === '' ? null : Number(text(r.tax_rate).replace('%', '')) / 100;
      const tax = rate == null ? taxCodes.slice().sort((a, b) => b.rate - a.rate)[0] : taxCodes.find((t) => Math.abs(t.rate - rate) < 1e-9);
      if (!tax) throw new Error(`No tax rate of ${text(r.tax_rate)}% exists. Add it in Settings first.`);
      const supplierName = text(r.supplier);
      const supplierId = supplierName ? supplierByName.get(supplierName.toLowerCase()) : null;
      if (supplierName && !supplierId) throw new Error(`Supplier "${supplierName}" does not exist. Import suppliers first.`);
      const fields = {
        name, category: text(r.category), uom: text(r.unit) || 'each', sale_price: money(r.sale_price, 'Sale price'),
        purchase_price: money(r.purchase_price, 'Purchase price'), tax_code_id: tax.id, supplier_id: supplierId ?? null,
        reorder_point: number(r.reorder_point, 'Reorder point'), reorder_qty: number(r.reorder_qty, 'Reorder quantity'),
        lead_time_days: Math.round(number(r.lead_time_days, 'Lead time')) || 7,
      };
      const opening = number(r.opening_stock, 'Opening stock');
      const existing = bySku.get(sku);
      if (existing) {
        if (opening) throw new Error(`${sku} already exists, so opening stock cannot be set. Use a stock adjustment.`);
        ctx.update('products', existing, fields);
        updated++;
      } else {
        const p = ctx.insert('products', {
          id: uid(), sku, ...fields, kind, expense_account_id: null, manufactured: 0, on_hand: 0, stock_value: 0, archived: 0,
        });
        ctx.products.set(p.id, p);
        bySku.set(sku, p);
        if (opening) {
          if (kind !== 'stock') throw new Error('A service cannot have opening stock.');
          // Opening stock is something the owner brought into the business, so it is credited to capital.
          adjustStock(ctx, p, opening, today(), 'Opening stock', text(r.opening_cost) === '' ? fields.purchase_price : money(r.opening_cost, 'Opening cost'), 'capital');
        }
        created++;
      }
    } catch (e) {
      errors.push({ row: i + 2, message: (e as Error).message }); // +2: the header is row 1
    }
  });
  if (errors.length) return failed(c, errors);
  await commit(db, ctx);
  audit(c, `Imported products from CSV (${created} new, ${updated} updated)`);
  return c.json({ created, updated });
});

admin.post('/import/partners', async (c) => {
  const kind = c.req.query('kind') === 'supplier' ? 'supplier' : 'customer';
  can(c, kind === 'customer' ? 'sales' : 'purchasing');
  const db = c.env.DB;
  const rows = rowsOf(await body(c));
  const existing = new Map((await all(db, 'SELECT id, name FROM partners WHERE kind = ?', kind)).map((p) => [p.name.toLowerCase(), p.id]));
  const errors: { row: number; message: string }[] = [];
  const seen = new Set<string>();
  const stmts: D1PreparedStatement[] = [];
  let created = 0, updated = 0;

  rows.forEach((r, i) => {
    try {
      const name = text(r.name);
      if (!name) throw new Error('Name is missing.');
      if (seen.has(name.toLowerCase())) throw new Error(`"${name}" appears more than once in the file.`);
      seen.add(name.toLowerCase());
      const terms = text(r.terms_days) === '' ? 30 : Math.round(number(r.terms_days, 'Payment terms'));
      const email = text(r.email);
      if (email && !/^[^@\s]+@[^@\s]+$/.test(email)) throw new Error(`"${email}" is not an email address.`);
      const fields = [text(r.contact), email, text(r.phone), text(r.city), terms, text(r.notes)];
      const id = existing.get(name.toLowerCase());
      if (id) {
        stmts.push(db.prepare('UPDATE partners SET contact=?, email=?, phone=?, city=?, terms_days=?, notes=? WHERE id=?').bind(...fields, id));
        updated++;
      } else {
        stmts.push(db.prepare('INSERT INTO partners (id, kind, name, contact, email, phone, city, terms_days, notes) VALUES (?,?,?,?,?,?,?,?,?)').bind(uid(), kind, name, ...fields));
        created++;
      }
    } catch (e) {
      errors.push({ row: i + 2, message: (e as Error).message });
    }
  });
  if (errors.length) return failed(c, errors);
  for (let i = 0; i < stmts.length; i += 80) await db.batch(stmts.slice(i, i + 80));
  audit(c, `Imported ${kind}s from CSV (${created} new, ${updated} updated)`);
  return c.json({ created, updated });
});

