// Chart of accounts, the journal and the reports.
import { Hono } from 'hono';
import { AppError, Row, uid } from '../core/ctx';
import { postJournal } from '../core/engine';
import { all, commit, dateOr, first, loadCtx, mustFind, need } from '../db';
import { AppEnv, audit, body, can, int } from '../http';
import { aged, dashboard, financials } from '../reports';

export const finance = new Hono<AppEnv>();

finance.get('/accounts', async (c) =>
  c.json(
    await all(
      c.env.DB,
      `SELECT a.*, COALESCE(SUM(l.debit),0) debit, COALESCE(SUM(l.credit),0) credit, COUNT(l.id) line_count
       FROM accounts a LEFT JOIN journal_lines l ON l.account_id = a.id GROUP BY a.id ORDER BY a.code`,
    ),
  ),
);

const ACCOUNT_TYPES = ['asset', 'liability', 'equity', 'income', 'cost_of_sales', 'expense'];

finance.post('/accounts', async (c) => {
  can(c, 'finance');
  const b = await body(c);
  if (!ACCOUNT_TYPES.includes(b.type)) throw new AppError('Choose an account type.');
  const id = uid();
  await c.env.DB.prepare('INSERT INTO accounts (id, code, name, type) VALUES (?,?,?,?)').bind(id, need(b.code, 'Code'), need(b.name, 'Name'), b.type).run();
  audit(c, `Added account ${b.code} ${b.name}`, '', `/finance/accounts/${id}`);
  return c.json({ id });
});

finance.put('/accounts/:id', async (c) => {
  can(c, 'finance');
  const db = c.env.DB;
  const b = await body(c);
  const id = c.req.param('id');
  const role = b.role || null;
  const stmts = [db.prepare('UPDATE accounts SET code=?, name=?, role=? WHERE id=?').bind(need(b.code, 'Code'), need(b.name, 'Name'), role, id)];
  if (role) stmts.unshift(db.prepare('UPDATE accounts SET role=NULL WHERE role=? AND id<>?').bind(role, id)); // one account per role
  await db.batch(stmts);
  audit(c, `Edited account ${b.code} ${b.name}`, '', `/finance/accounts/${id}`);
  return c.json({ ok: true });
});

finance.get('/accounts/:id/ledger', async (c) => {
  const db = c.env.DB;
  const id = c.req.param('id');
  const account = await mustFind(db, 'SELECT * FROM accounts WHERE id=?', id, 'Account');
  const lines = await all(
    db,
    `SELECT l.id, l.debit, l.credit, e.date, e.number, e.memo, e.ref_type, e.ref_number, e.root_type, e.root_id, p.name partner_name
     FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id LEFT JOIN partners p ON p.id = l.partner_id
     WHERE l.account_id = ? ORDER BY e.date, e.number, l.id`,
    id,
  );
  return c.json({ account, lines });
});

finance.get('/journal', async (c) => {
  const db = c.env.DB;
  const limit = Math.min(200, Number(c.req.query('limit')) || 60);
  const offset = Math.max(0, Number(c.req.query('offset')) || 0);
  const type = c.req.query('type');
  const where = type ? 'WHERE ref_type = ?' : '';
  const args = type ? [type] : [];
  const page = `SELECT id FROM journal_entries ${where} ORDER BY date DESC, number DESC LIMIT ? OFFSET ?`;
  const [entries, lines, count] = await Promise.all([
    all(db, `SELECT * FROM journal_entries ${where} ORDER BY date DESC, number DESC LIMIT ? OFFSET ?`, ...args, limit, offset),
    all(db, `SELECT l.*, a.code, a.name account_name, a.type account_type FROM journal_lines l JOIN accounts a ON a.id = l.account_id
             WHERE l.entry_id IN (${page}) ORDER BY l.id`, ...args, limit, offset),
    first(db, `SELECT COUNT(*) n FROM journal_entries ${where}`, ...args),
  ]);
  return c.json({ total: count?.n ?? 0, entries: entries.map((e) => ({ ...e, lines: lines.filter((l) => l.entry_id === e.id) })) });
});

finance.post('/journal', async (c) => {
  can(c, 'finance');
  const b = await body(c);
  const lines = (Array.isArray(b.lines) ? b.lines : []).filter((l: Row) => l.account_id && (Number(l.debit) || Number(l.credit)));
  if (lines.length < 2) throw new AppError('An entry needs at least two lines.');
  const known = new Set((await all(c.env.DB, 'SELECT id FROM accounts')).map((a) => a.id));
  if (lines.some((l: Row) => !known.has(l.account_id))) throw new AppError('One of the accounts on this entry does not exist.');
  const ctx = await loadCtx(c.env.DB);
  const memo = need(b.memo, 'Description');
  const entry = postJournal(ctx, dateOr(b.date), memo, { ref_type: 'manual', ref_id: null, ref_number: null },
    lines.map((l: Row) => ({ account_id: l.account_id, debit: int(l.debit || 0, 'Debit'), credit: int(l.credit || 0, 'Credit') })));
  await commit(c.env.DB, ctx);
  audit(c, `Posted journal entry: ${memo}`, entry?.number ?? '', '/finance/journal');
  return c.json({ id: entry?.id, number: entry?.number });
});

/** Every journal line, flat, for the accountant's spreadsheet. */
finance.get('/export/journal', async (c) =>
  c.json(
    await all(
      c.env.DB,
      `SELECT e.date, e.number, e.memo, COALESCE(e.ref_number, '') document, a.code, a.name account, l.debit, l.credit, COALESCE(p.name, '') partner
       FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id
       LEFT JOIN partners p ON p.id = l.partner_id ORDER BY e.date, e.number, l.id LIMIT 50000`,
    ),
  ),
);

finance.get('/reports/dashboard', async (c) => c.json(await dashboard(c.env.DB)));
finance.get('/reports/financials', async (c) => {
  const to = dateOr(c.req.query('to'));
  return c.json(await financials(c.env.DB, dateOr(c.req.query('from'), to.slice(0, 4) + '-01-01'), to));
});
finance.get('/reports/aged', async (c) => c.json(await aged(c.env.DB, c.req.query('kind') === 'bill' ? 'bill' : 'invoice')));
