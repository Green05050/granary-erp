import { Row, addDays } from './core/ctx';
import { all, today } from './db';

const DEBIT_NORMAL = new Set(['asset', 'cost_of_sales', 'expense']);

/** Debit and credit totals per account for entries dated within [from, to]. */
async function balances(db: D1Database, from: string, to: string) {
  const rows = await all(
    db,
    `SELECT a.id, a.code, a.name, a.type, COALESCE(SUM(x.debit),0) debit, COALESCE(SUM(x.credit),0) credit
     FROM accounts a
     LEFT JOIN (SELECT l.account_id, l.debit, l.credit FROM journal_lines l
                JOIN journal_entries e ON e.id = l.entry_id WHERE e.date BETWEEN ? AND ?) x ON x.account_id = a.id
     GROUP BY a.id ORDER BY a.code`,
    from, to,
  );
  // `balance` is signed the natural way for the account type, so a healthy account is positive.
  return rows.map((r): Row => ({ ...r, balance: DEBIT_NORMAL.has(r.type) ? r.debit - r.credit : r.credit - r.debit }));
}

const sum = (rows: Row[], type: string) => rows.filter((r) => r.type === type).reduce((s, r) => s + r.balance, 0);
const of = (rows: Row[], type: string) => rows.filter((r) => r.type === type && (r.debit || r.credit));

export async function financials(db: D1Database, from: string, to: string) {
  const [period, cumulative] = await Promise.all([balances(db, from, to), balances(db, '0000-01-01', to)]);

  const income = sum(period, 'income');
  const costOfSales = sum(period, 'cost_of_sales');
  const expenses = sum(period, 'expense');

  const profitToDate = sum(cumulative, 'income') - sum(cumulative, 'cost_of_sales') - sum(cumulative, 'expense');
  const assets = sum(cumulative, 'asset');
  const liabilities = sum(cumulative, 'liability');
  const equity = sum(cumulative, 'equity') + profitToDate;

  return {
    from, to,
    trial_balance: {
      rows: cumulative.filter((r) => r.debit || r.credit).map((r) => {
        const net = r.debit - r.credit;
        return { id: r.id, code: r.code, name: r.name, type: r.type, debit: net > 0 ? net : 0, credit: net < 0 ? -net : 0 };
      }),
    },
    pnl: {
      income: of(period, 'income'), cost_of_sales: of(period, 'cost_of_sales'), expenses: of(period, 'expense'),
      total_income: income, total_cost_of_sales: costOfSales, gross_profit: income - costOfSales,
      total_expenses: expenses, net_profit: income - costOfSales - expenses,
    },
    balance_sheet: {
      assets: of(cumulative, 'asset'), liabilities: of(cumulative, 'liability'), equity: of(cumulative, 'equity'),
      profit_to_date: profitToDate, total_assets: assets, total_liabilities: liabilities, total_equity: equity,
      balanced: assets === liabilities + equity,
    },
  };
}

export async function aged(db: D1Database, kind: 'invoice' | 'bill') {
  const rows = await all(
    db,
    // An unsettled credit note is money owed the other way, so it counts as a negative amount that is not yet due.
    `SELECT i.id, i.number, i.date, i.due_date, i.total, i.paid, i.is_credit, p.id partner_id, p.name partner_name,
            CASE WHEN i.is_credit = 1 THEN -(i.total - i.paid) ELSE i.total - i.paid - i.credited END owing,
            CASE WHEN i.is_credit = 1 THEN 0 ELSE CAST(julianday(?) - julianday(i.due_date) AS INTEGER) END days_overdue
     FROM invoices i JOIN partners p ON p.id = i.partner_id
     WHERE i.kind = ? AND i.status = 'open' ORDER BY i.due_date`,
    today(), kind,
  );
  return { as_of: today(), rows };
}

export async function dashboard(db: D1Database) {
  const now = today();
  const monthStart = now.slice(0, 8) + '01';
  const sixMonthsAgo = addDays(monthStart, -140).slice(0, 8) + '01'; // first day of the month five months back
  const q = (sql: string, ...args: unknown[]) => db.prepare(sql).bind(...args);

  const [monthly, money, stock, todo, top, recent, lowStock, roles] = await db.batch<Row>([
    q(`SELECT substr(e.date,1,7) month, a.type, SUM(l.credit - l.debit) amount
       FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id
       WHERE a.type IN ('income','cost_of_sales','expense') AND e.date >= ? GROUP BY 1, 2 ORDER BY 1`, sixMonthsAgo),
    q(`SELECT
         COALESCE(SUM(CASE WHEN kind='invoice' THEN owed END),0) receivable,
         COALESCE(SUM(CASE WHEN kind='invoice' AND is_credit=0 AND due_date < ? THEN owed END),0) receivable_overdue,
         COALESCE(SUM(CASE WHEN kind='bill' THEN owed END),0) payable,
         COALESCE(SUM(CASE WHEN kind='bill' AND is_credit=0 AND due_date < ? THEN owed END),0) payable_overdue
       FROM (SELECT kind, is_credit, due_date,
               CASE WHEN is_credit = 1 THEN -(total - paid) ELSE total - paid - credited END owed
             FROM invoices WHERE status='open')`, now, now),
    q(`SELECT COALESCE(SUM(stock_value),0) value FROM products`),
    q(`SELECT
         (SELECT COUNT(*) FROM deals WHERE stage NOT IN ('won','lost') AND next_date <= ?) follow_ups,
         (SELECT COUNT(*) FROM orders WHERE kind='sale' AND status='draft') quotes,
         (SELECT COUNT(*) FROM orders o WHERE kind='sale' AND status='confirmed' AND EXISTS (
            SELECT 1 FROM order_lines l JOIN products p ON p.id=l.product_id WHERE l.order_id=o.id AND p.kind='stock' AND l.qty_moved < l.qty)) to_deliver,
         (SELECT COUNT(*) FROM orders o WHERE kind='purchase' AND status='confirmed' AND EXISTS (
            SELECT 1 FROM order_lines l JOIN products p ON p.id=l.product_id WHERE l.order_id=o.id AND p.kind='stock' AND l.qty_moved < l.qty)) to_receive,
         (SELECT COUNT(*) FROM orders o WHERE kind='purchase' AND status='confirmed' AND EXISTS (
            SELECT 1 FROM order_lines l JOIN products p ON p.id=l.product_id WHERE l.order_id=o.id
              AND (CASE WHEN p.kind='stock' THEN l.qty_moved ELSE l.qty END) > l.qty_invoiced)) to_bill,
         (SELECT COUNT(*) FROM invoices WHERE kind='bill' AND is_credit=0 AND status='open') bills_to_pay,
         (SELECT COUNT(*) FROM invoices WHERE kind='invoice' AND is_credit=0 AND status='open' AND due_date < ?) invoices_overdue,
         (SELECT COUNT(*) FROM invoices WHERE kind='invoice' AND is_credit=1 AND status='open') refunds_due,
         (SELECT COUNT(*) FROM work_orders WHERE status='planned') work_orders`, now, now),
    q(`SELECT p.id, p.name, SUM(CASE WHEN i.is_credit = 1 THEN -il.amount ELSE il.amount END) revenue,
              SUM(CASE WHEN i.is_credit = 1 THEN -il.qty ELSE il.qty END) qty
       FROM invoice_lines il JOIN invoices i ON i.id = il.invoice_id JOIN products p ON p.id = il.product_id
       WHERE i.kind='invoice' AND i.date >= ? GROUP BY p.id ORDER BY revenue DESC LIMIT 6`, addDays(now, -90)),
    q(`SELECT id, number, date, memo, ref_type, ref_number, root_type, root_id,
              (SELECT SUM(debit) FROM journal_lines WHERE entry_id = e.id) amount
       FROM journal_entries e ORDER BY date DESC, number DESC LIMIT 8`),
    q(`SELECT COUNT(*) n FROM products p WHERE p.kind='stock' AND p.archived=0 AND p.reorder_point > 0 AND
         p.on_hand + COALESCE((SELECT SUM(l.qty - l.qty_moved) FROM order_lines l JOIN orders o ON o.id=l.order_id
           WHERE l.product_id=p.id AND o.kind='purchase' AND o.status IN ('draft','confirmed') AND l.qty > l.qty_moved),0)
         + COALESCE((SELECT SUM(w.qty) FROM work_orders w WHERE w.product_id=p.id AND w.status='planned'),0) < p.reorder_point`),
    q(`SELECT a.role, COALESCE(SUM(l.debit - l.credit),0) balance FROM accounts a
       LEFT JOIN journal_lines l ON l.account_id = a.id WHERE a.role = 'bank' GROUP BY a.id`),
  ]);

  const months: Record<string, { month: string; revenue: number; cost_of_sales: number; expenses: number }> = {};
  for (let m = sixMonthsAgo; m <= now; m = addDays(m, 32).slice(0, 8) + '01') {
    months[m.slice(0, 7)] = { month: m.slice(0, 7), revenue: 0, cost_of_sales: 0, expenses: 0 };
  }
  for (const r of monthly.results) {
    const m = months[r.month];
    if (!m) continue;
    if (r.type === 'income') m.revenue = r.amount;
    else if (r.type === 'cost_of_sales') m.cost_of_sales = -r.amount;
    else m.expenses = -r.amount;
  }

  return {
    today: now,
    months: Object.values(months),
    bank: roles.results[0]?.balance ?? 0,
    stock_value: stock.results[0].value,
    ...money.results[0],
    todo: { ...todo.results[0], low_stock: lowStock.results[0].n },
    top_products: top.results,
    recent: recent.results,
  };
}
