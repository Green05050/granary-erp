import { Link } from 'react-router-dom';
import { Loading, Page, date, qty, useApi, useApp, useFmt } from '../lib';

export function Dashboard() {
  const { data, error } = useApi('/reports/dashboard');
  const { company } = useApp();
  const { money } = useFmt();
  if (!data) return <Loading error={error} />;

  const months: any[] = data.months;
  const current = months[months.length - 1];
  const books = data.bank != null; // roles without access to the accounts see the operational figures only
  const margin = current.revenue && books ? (current.revenue - current.cost_of_sales) / current.revenue : 0;
  const t = data.todo;
  const todo: [number, string, string][] = [
    [t.follow_ups, 'Follow-ups due with possible customers', '/crm/follow-ups'],
    [t.quotes, 'Quotes waiting to be confirmed', '/sales/orders'],
    [t.to_deliver, 'Sales orders to deliver', '/sales/orders'],
    [t.invoices_overdue, 'Customer invoices overdue', '/sales/invoices'],
    [t.refunds_due, 'Refunds owed to customers', '/sales/invoices'],
    [t.to_receive, 'Purchase orders to receive', '/purchasing/orders'],
    [t.to_bill, 'Receipts waiting for a supplier bill', '/purchasing/orders'],
    [t.bills_to_pay, 'Supplier bills to pay', '/purchasing/bills'],
    [t.work_orders, 'Work orders planned', '/production/work-orders'],
    [t.low_stock, 'Products below their reorder point', '/inventory/reorder'],
  ];
  const topMax = Math.max(1, ...data.top_products.map((p: any) => p.revenue));

  return (
    <Page
      title={company.name}
      sub={`Position on ${date(data.today)}`}
      hint={
        <>
          <b>Every number here comes from two ledgers.</b> The general ledger records money (sales, costs, what you owe and are owed) and the
          stock ledger records goods. Sales, purchasing and production only ever add entries to those two. Open any order to see exactly
          what it posted.
        </>
      }
    >
      <dl className="facts">
        <div><dt>Sales this month</dt><dd className="big">{money(current.revenue)}{books && <small>{Math.round(margin * 100)}% gross margin</small>}</dd></div>
        {books && <div><dt>Bank balance</dt><dd className="big">{money(data.bank)}</dd></div>}
        <div>
          <dt>Owed by customers</dt>
          <dd className="big">{money(data.receivable)}<small className={data.receivable_overdue ? 'neg' : ''}>{money(data.receivable_overdue)} overdue</small></dd>
        </div>
        {books && <div><dt>Owed to suppliers</dt><dd className="big">{money(data.payable)}<small>{money(data.payable_overdue)} overdue</small></dd></div>}
        <div><dt>Stock on hand</dt><dd className="big">{money(data.stock_value)}<small>at average cost</small></dd></div>
      </dl>

      <div className="cols wide-left section">
        <div>
          <h2 className="small muted" style={{ fontWeight: 500, marginBottom: 6 }}>{books ? 'Sales and costs by month' : 'Sales by month'}</h2>
          <div className="sheet">
            <MonthChart months={months} money={money} />
            <div className="legend">
              <span><i style={{ background: 'var(--green)' }} />Sales</span>
              {books && <span><i style={{ background: '#9cc4b1' }} />Cost of goods sold</span>}
              {books && <span><i style={{ background: '#c9b27a' }} />Overheads</span>}
            </div>
          </div>
        </div>
        <div>
          <h2 className="small muted" style={{ fontWeight: 500, marginBottom: 6 }}>Waiting for you</h2>
          <div className="sheet">
            <ul className="todo-list">
              {todo.filter(([n]) => n > 0).map(([n, label, to]) => (
                <li key={label}><Link to={to}>{label}</Link><b>{n}</b></li>
              ))}
              {todo.every(([n]) => !n) && <li className="muted">Nothing outstanding.</li>}
            </ul>
          </div>
        </div>
      </div>

      <div className={'section cols' + (books ? ' wide-left' : '')}>
        {books && <div>
          <h2 className="small muted" style={{ fontWeight: 500, marginBottom: 6 }}>Latest ledger entries</h2>
          <div className="sheet">
            <table className="ledger">
              <tbody>
                {data.recent.map((e: any) => (
                  <tr key={e.id}>
                    <td className="nowrap muted">{date(e.date)}</td>
                    <td>
                      {e.root_type === 'order' ? <Link to={`/orders/${e.root_id}`}>{e.memo}</Link>
                        : e.root_type === 'work_order' ? <Link to={`/production/work-orders/${e.root_id}`}>{e.memo}</Link> : e.memo}
                    </td>
                    <td className="r">{money(e.amount)}</td>
                  </tr>
                ))}
                {!data.recent.length && <tr><td className="muted">No entries yet. Create a purchase order to get started.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>}
        <div>
          <h2 className="small muted" style={{ fontWeight: 500, marginBottom: 6 }}>Best sellers, last 90 days</h2>
          <div className="sheet">
            {data.top_products.map((p: any) => (
              <div className="barrow" key={p.id}>
                <Link to={`/inventory/products/${p.id}`}>{p.name}</Link>
                <span className="r" style={{ textAlign: 'right' }}>{money(p.revenue)}</span>
                <div className="bar"><i style={{ width: `${(p.revenue / topMax) * 100}%` }} /></div>
                <span className="small muted">{qty(p.qty)} sold</span>
              </div>
            ))}
            {!data.top_products.length && <div className="empty">No sales invoiced yet.</div>}
          </div>
        </div>
      </div>
    </Page>
  );
}

function MonthChart({ months, money }: { months: any[]; money: (n: number) => string }) {
  const W = 640, H = 230, left = 8, bottom = 26, top = 14;
  const max = Math.max(1, ...months.flatMap((m) => [m.revenue, (m.cost_of_sales ?? 0) + (m.expenses ?? 0)]));
  const band = (W - left * 2) / months.length;
  const bar = Math.min(34, band / 3.2);
  const y = (v: number) => top + (H - top - bottom) * (1 - v / max);
  const label = (m: string) => new Date(m + '-01T00:00:00Z').toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' });
  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Sales compared with costs for the last six months" style={{ width: '100%', display: 'block' }}>
      {[0.25, 0.5, 0.75, 1].map((f) => (
        <line key={f} x1={left} x2={W - left} y1={y(max * f)} y2={y(max * f)} stroke="var(--rule-soft)" />
      ))}
      <line x1={left} x2={W - left} y1={y(0)} y2={y(0)} stroke="var(--ink)" strokeWidth="1.2" />
      {months.map((m, i) => {
        const cx = left + band * i + band / 2;
        return (
          <g key={m.month}>
            <rect x={cx - bar - 2} y={y(m.revenue)} width={bar} height={y(0) - y(m.revenue)} fill="var(--green)">
              <title>{`${label(m.month)} sales ${money(m.revenue)}`}</title>
            </rect>
            {m.cost_of_sales != null && <>
              <rect x={cx + 2} y={y(m.cost_of_sales)} width={bar} height={y(0) - y(m.cost_of_sales)} fill="#9cc4b1">
                <title>{`${label(m.month)} cost of goods sold ${money(m.cost_of_sales)}`}</title>
              </rect>
              <rect x={cx + 2} y={y(m.cost_of_sales + m.expenses)} width={bar} height={y(0) - y(m.expenses)} fill="#c9b27a">
                <title>{`${label(m.month)} overheads ${money(m.expenses)}`}</title>
              </rect>
            </>}
            <text x={cx} y={H - 8} textAnchor="middle">{label(m.month)}</text>
          </g>
        );
      })}
    </svg>
  );
}
