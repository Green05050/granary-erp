import { AppError, Ctx, Row } from './core/ctx';

export type Env = { DB: D1Database; ASSETS: Fetcher };

export const all = async (db: D1Database, sql: string, ...args: unknown[]) =>
  (await db.prepare(sql).bind(...args).all<Row>()).results;

export const first = (db: D1Database, sql: string, ...args: unknown[]) => db.prepare(sql).bind(...args).first<Row>();

export async function mustFind(db: D1Database, sql: string, id: string, what: string): Promise<Row> {
  const row = await first(db, sql, id);
  if (!row) throw new AppError(`${what} not found.`, 404);
  return row;
}

/** Loads what the posting engine needs: account roles, document counters, tax rates and products. */
export async function loadCtx(db: D1Database): Promise<Ctx> {
  const [accounts, seq, tax, products] = await db.batch<Row>([
    db.prepare('SELECT id, role FROM accounts WHERE role IS NOT NULL'),
    db.prepare("SELECT value FROM settings WHERE key='sequences'"),
    db.prepare('SELECT id, rate FROM tax_codes'),
    db.prepare('SELECT * FROM products'),
  ]);
  return new Ctx(
    Object.fromEntries(accounts.results.map((a) => [a.role, a.id])),
    seq.results[0] ? JSON.parse(seq.results[0].value) : {},
    new Map(tax.results.map((t) => [t.id, t.rate])),
    new Map(products.results.map((p) => [p.id, p])),
  );
}

/** Saves everything the Ctx queued. Each batch is a transaction: all of it lands or none of it does. */
export async function commit(db: D1Database, ctx: Ctx, batchSize = 60) {
  const stmts = ctx.statements().map((s) => db.prepare(s.sql).bind(...s.args));
  for (let i = 0; i < stmts.length; i += batchSize) await db.batch(stmts.slice(i, i + batchSize));
}

export const today = () => new Date().toISOString().slice(0, 10);

export function isDate(v: unknown): v is string {
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
}

export function dateOr(v: unknown, fallback = today()): string {
  if (v == null || v === '') return fallback;
  if (!isDate(v)) throw new AppError('Dates must look like 2026-03-31.');
  return v;
}

export function need(v: unknown, label: string): string {
  if (typeof v !== 'string' || !v.trim()) throw new AppError(`${label} is required.`);
  return v.trim();
}
