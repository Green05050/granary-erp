// Small helpers shared by the route files.
import type { Context } from 'hono';
import { Permission, User, requirePermission } from './auth';
import { AppError, Row } from './core/ctx';
import { Env, all } from './db';

export type AppEnv = {
  Bindings: Env;
  Variables: { user: User | null; audit?: { action: string; ref: string; link: string } };
};
export type Ctxt = Context<AppEnv>;

export const body = async (c: Ctxt): Promise<Row> => {
  const data = await c.req.json().catch(() => ({}));
  return data && typeof data === 'object' ? (data as Row) : {};
};

export const int = (v: unknown, label: string) => {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) throw new AppError(`${label} must be a number.`);
  if (Math.abs(n) > 1e12) throw new AppError(`${label} is too large.`);
  return n;
};

/** Refuses the request unless the signed-in user holds one of these permissions. */
export const can = (c: Ctxt, ...anyOf: Permission[]) => requirePermission(c.get('user'), ...anyOf);

/** Records what this request did. The entry is written to the activity log once the request succeeds. */
export const audit = (c: Ctxt, action: string, ref = '', link = '') => c.set('audit', { action, ref: ref ?? '', link });

/** The journal entries and stock movements behind a document, for the "What this posted" panel. */
export async function trace(db: D1Database, where: string, ...args: unknown[]) {
  const [entries, lines, moves] = await Promise.all([
    all(db, `SELECT * FROM journal_entries WHERE ${where} ORDER BY date, number`, ...args),
    all(db, `SELECT l.*, a.code, a.name account_name, a.type account_type FROM journal_lines l JOIN accounts a ON a.id = l.account_id
             WHERE l.entry_id IN (SELECT id FROM journal_entries WHERE ${where}) ORDER BY l.id`, ...args),
    all(db, `SELECT m.*, p.sku, p.name product_name, p.uom FROM stock_moves m JOIN products p ON p.id = m.product_id
             WHERE ${where.replace(/\bref_id\b/g, 'm.ref_id').replace(/\broot_id\b/g, 'm.root_id')} ORDER BY m.date, m.id`, ...args),
  ]);
  return { entries: entries.map((e) => ({ ...e, lines: lines.filter((l) => l.entry_id === e.id) })), moves };
}
