// Chart of accounts, the journal and the reports.
import { Hono } from 'hono';
import { AppError, Row, addDays, uid } from '../core/ctx';
import { postJournal } from '../core/engine';
import { all, commit, dateOr, first, loadCtx, mustFind, need, today } from '../db';
import { AppEnv, audit, body, can, int } from '../http';
import { aged, dashboard, financials } from '../reports';

export const finance = new Hono<AppEnv>();

// The company's accounts are not for everyone. Sales, purchasing and warehouse roles can see the
// documents they work on, but not the ledger, the financial reports, budgets or cash flow.
for (const path of ['/accounts', '/accounts/*', '/journal', '/export/journal', '/reports/financials', '/reports/aged', '/finance/*']) {
  finance.use(path, async (c, next) => {
    can(c, 'accounts.read');
    await next();
  });
}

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
  const memo = need(b.memo, 'Description', 200);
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

finance.get('/reports/dashboard', async (c) => {
  const data: Row = await dashboard(c.env.DB);
  // Roles without access to the accounts still get the operational picture, without the money.
  if (!c.get('user')!.permissions.includes('accounts.read')) {
    for (const key of ['bank', 'payable', 'payable_overdue']) data[key] = null;
    data.months = data.months.map((m: Row) => ({ month: m.month, revenue: m.revenue, cost_of_sales: null, expenses: null }));
    data.recent = [];
  }
  return c.json(data);
});
finance.get('/reports/financials', async (c) => {
  const to = dateOr(c.req.query('to'));
  return c.json(await financials(c.env.DB, dateOr(c.req.query('from'), to.slice(0, 4) + '-01-01'), to));
});
finance.get('/reports/aged', async (c) => c.json(await aged(c.env.DB, c.req.query('kind') === 'bill' ? 'bill' : 'invoice')));

// ---------- Budgets ----------

const PNL_TYPES = "('income','cost_of_sales','expense')";
const monthOr = (v: unknown, fallback: string) => (typeof v === 'string' && /^\d{4}-\d{2}$/.test(v) ? v : fallback);
const nextMonth = (m: string, n = 1) => {
  const d = new Date(m + '-01T00:00:00Z');
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 7);
};

/** Actual results for each profit-and-loss account, per month, signed so that a healthy figure is positive. */
const actualsByMonth = (db: D1Database, from: string, to: string) =>
  all(db, `SELECT l.account_id, substr(e.date, 1, 7) month,
             SUM(CASE WHEN a.type = 'income' THEN l.credit - l.debit ELSE l.debit - l.credit END) amount
           FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id
           WHERE a.type IN ${PNL_TYPES} AND substr(e.date, 1, 7) BETWEEN ? AND ? GROUP BY 1, 2`, from, to);

/** Budget against actual for a range of months, with a month-by-month trend of sales and profit. */
finance.get('/finance/budget', async (c) => {
  const db = c.env.DB;
  const thisMonth = today().slice(0, 7);
  const from = monthOr(c.req.query('from'), thisMonth);
  const to = monthOr(c.req.query('to'), from);
  const range = await first(db, 'SELECT MIN(month) first, MAX(month) last FROM budgets');
  const first_ = range?.first ?? thisMonth;
  const last = range?.last ?? thisMonth;
  const [accounts, budgets, actuals] = await Promise.all([
    all(db, `SELECT id, code, name, type FROM accounts WHERE type IN ${PNL_TYPES} AND archived = 0 ORDER BY code`),
    all(db, 'SELECT account_id, month, amount FROM budgets WHERE month BETWEEN ? AND ?', first_ < from ? first_ : from, last > to ? last : to),
    actualsByMonth(db, first_ < from ? first_ : from, last > to ? last : to),
  ]);
  const sum = (rows: Row[], id: string, a: string, b: string) => rows.filter((r) => r.account_id === id && r.month >= a && r.month <= b).reduce((t, r) => t + r.amount, 0);
  // For the "fill in a month" form: what each account averaged over the last three complete months.
  const avgFrom = nextMonth(thisMonth, -3);
  const avgTo = nextMonth(thisMonth, -1);
  const rows = accounts.map((a) => ({
    ...a, budget: sum(budgets, a.id, from, to), actual: sum(actuals, a.id, from, to),
    recent_average: Math.round(sum(actuals, a.id, avgFrom, avgTo) / 3),
  }));
  const typeOf = new Map(accounts.map((a) => [a.id, a.type]));
  const months: string[] = [];
  for (let m = first_; m <= last; m = nextMonth(m)) months.push(m);
  const trend = months.map((month) => {
    const of = (src: Row[], type: string) => src.filter((r) => r.month === month && typeOf.get(r.account_id) === type).reduce((t, r) => t + r.amount, 0);
    const profit = (src: Row[]) => of(src, 'income') - of(src, 'cost_of_sales') - of(src, 'expense');
    return { month, budget_sales: of(budgets, 'income'), actual_sales: month <= thisMonth ? of(actuals, 'income') : null, budget_profit: profit(budgets), actual_profit: month <= thisMonth ? profit(actuals) : null };
  });
  return c.json({ from, to, this_month: thisMonth, first_month: first_, last_month: last, rows, trend });
});

/** Sets the budget for one month. Lines left at zero are removed. */
finance.put('/finance/budget', async (c) => {
  can(c, 'finance');
  const db = c.env.DB;
  const b = await body(c);
  const month = monthOr(b.month, '');
  if (!month) throw new AppError('Choose a month, like 2027-01.');
  const lines: Row[] = Array.isArray(b.lines) ? b.lines : [];
  const valid = new Set((await all(db, `SELECT id FROM accounts WHERE type IN ${PNL_TYPES}`)).map((a) => a.id));
  if (lines.some((l) => !valid.has(l.account_id))) throw new AppError('Budgets can only be set on income, cost of sales and expense accounts.');
  await db.batch([
    db.prepare('DELETE FROM budgets WHERE month = ?').bind(month),
    ...lines.filter((l) => int(l.amount || 0, 'Amount') !== 0).map((l) =>
      db.prepare('INSERT INTO budgets (id, account_id, month, amount) VALUES (?,?,?,?)').bind(uid(), l.account_id, month, Math.max(0, int(l.amount, 'Amount')))),
  ]);
  audit(c, `Set the budget for ${month}`, '', '/finance/planning');
  return c.json({ ok: true });
});

// ---------- Cash-flow forecast ----------

/**
 * Bank balance week by week, from what is already known plus a forecast of new trading.
 *
 * Known: unpaid customer invoices arrive on their due date and unpaid bills leave on theirs (anything
 * overdue is assumed to move this week); refunds due move this week; goods ordered but not yet billed
 * are paid one month after they are due; overheads recur at their recent monthly average, in the week
 * that contains the 1st of the month.
 *
 * Forecast: sales continue at the last four weeks' average and are paid 30 days later, and the
 * materials to support them cost the recent ratio of cost of sales to sales, paid 30 days later.
 */
finance.get('/finance/cashflow', async (c) => {
  const db = c.env.DB;
  const weeks = Math.min(13, Math.max(4, Number(c.req.query('weeks')) || 8));
  const now = today();
  const month = now.slice(0, 7);
  const q = (sql: string, ...args: unknown[]) => db.prepare(sql).bind(...args);
  const [bank, open, ordered, overheads, recent] = await db.batch<Row>([
    q(`SELECT COALESCE(SUM(l.debit - l.credit), 0) balance FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE a.role = 'bank'`),
    q(`SELECT kind, is_credit, due_date, total - paid - (CASE WHEN is_credit = 1 THEN 0 ELSE credited END) owing FROM invoices WHERE status = 'open'`),
    q(`SELECT o.due_date, pa.terms_days,
         SUM(ROUND((l.qty - l.qty_invoiced) * l.unit_price * (1 + l.tax_rate))) value
       FROM order_lines l JOIN orders o ON o.id = l.order_id JOIN partners pa ON pa.id = o.partner_id
       WHERE o.kind = 'purchase' AND o.status = 'confirmed' AND l.qty > l.qty_invoiced GROUP BY o.id`),
    q(`SELECT COALESCE(SUM(l.debit - l.credit), 0) total FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
       JOIN accounts a ON a.id = l.account_id WHERE a.type = 'expense' AND substr(e.date, 1, 7) BETWEEN ? AND ?`, nextMonth(month, -3), nextMonth(month, -1)),
    q(`SELECT COALESCE(SUM(CASE WHEN is_credit = 1 THEN -total ELSE total END), 0) billed,
         COALESCE(SUM(CASE WHEN is_credit = 1 THEN -subtotal ELSE subtotal END), 0) net FROM invoices WHERE kind = 'invoice' AND date > ?`, addDays(now, -28)),
  ]);
  const ratio = await first(db, `SELECT
      COALESCE(SUM(CASE WHEN a.type = 'cost_of_sales' THEN l.debit - l.credit END), 0) cost,
      COALESCE(SUM(CASE WHEN a.type = 'income' THEN l.credit - l.debit END), 0) sales
    FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id WHERE e.date > ?`, addDays(now, -90));

  const weekOf = (date: string) => Math.max(0, Math.floor((Date.parse(date) - Date.parse(now)) / (7 * 86_400_000)));
  const rows = Array.from({ length: weeks }, (_, i) => ({
    start: addDays(now, i * 7), receipts: 0, payments: 0, ordered: 0, overheads: 0, forecast_receipts: 0, forecast_payments: 0, balance: 0, balance_with_forecast: 0,
  }));
  for (const inv of open.results) {
    const w = inv.is_credit ? 0 : weekOf(inv.due_date);
    if (w >= weeks) continue;
    const moneyIn = (inv.kind === 'invoice') !== !!inv.is_credit;
    if (moneyIn) rows[w].receipts += inv.owing;
    else rows[w].payments += inv.owing;
  }
  for (const o of ordered.results) {
    const w = weekOf(addDays(o.due_date ?? now, o.terms_days ?? 30));
    if (w < weeks) rows[w].ordered += o.value;
  }
  const monthlyOverheads = Math.round(overheads.results[0].total / 3);
  const weeklySales = Math.round(recent.results[0].billed / 4);
  const costRatio = ratio && ratio.sales > 0 ? ratio.cost / ratio.sales : 0;
  const weeklyMaterials = Math.round((recent.results[0].net / 4) * costRatio * 1.1); // 1.1 allows roughly for tax on purchases
  rows.forEach((r, i) => {
    // Does the 1st of a month fall inside this week?
    for (let d = 0; d < 7; d++) if (addDays(r.start, d).slice(8) === '01' && !(i === 0 && d === 0 && now.slice(8) === '01')) r.overheads += monthlyOverheads;
    if (i >= 4) {
      r.forecast_receipts = weeklySales;   // sales made from this week on, paid about 30 days later
      r.forecast_payments = weeklyMaterials;
    }
  });
  let known = bank.results[0].balance;
  let all_ = known;
  for (const r of rows) {
    known += r.receipts - r.payments - r.ordered - r.overheads;
    all_ += r.receipts - r.payments - r.ordered - r.overheads + r.forecast_receipts - r.forecast_payments;
    r.balance = known;
    r.balance_with_forecast = all_;
  }
  return c.json({ today: now, opening: bank.results[0].balance, monthly_overheads: monthlyOverheads, weekly_sales: weeklySales, cost_ratio: costRatio, rows });
});

/** The recent monthly average of sales, cost of sales and overheads: the starting point for "what if" scenarios. */
finance.get('/finance/baseline', async (c) => {
  const month = today().slice(0, 7);
  const from = nextMonth(month, -3);
  const to = nextMonth(month, -1);
  const rows = await all(c.env.DB, `SELECT a.type, SUM(CASE WHEN a.type = 'income' THEN l.credit - l.debit ELSE l.debit - l.credit END) amount
    FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id
    WHERE a.type IN ${PNL_TYPES} AND substr(e.date, 1, 7) BETWEEN ? AND ? GROUP BY a.type`, from, to);
  const of = (type: string) => Math.round((rows.find((r) => r.type === type)?.amount ?? 0) / 3);
  return c.json({ from, to, sales: of('income'), cost_of_sales: of('cost_of_sales'), overheads: of('expense') });
});
