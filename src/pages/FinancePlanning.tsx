// Financial planning: budget against actual, a cash-flow forecast, and "what if" scenarios.
// The ledger says what happened; these three screens are about what was meant to happen and what will.
import { Fragment, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ExportButton, Field, Loading, Modal, MoneyInput, Page, api, date, dec, useAction, useApi, useApp, useCan, useFmt } from '../lib';

const addMonths = (month: string, n: number) => {
  const d = new Date(month + '-01T00:00:00Z');
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 7);
};
const monthName = (m: string, long = false) =>
  new Date(m + '-01T00:00:00Z').toLocaleDateString('en-GB', { month: long ? 'long' : 'short', year: long ? 'numeric' : undefined, timeZone: 'UTC' });
const shortDate = (iso: string) => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

export function FinancePlanning() {
  const [tab, setTab] = useState<'budget' | 'cash' | 'scenario'>('budget');
  const hints = {
    budget: <><b>A budget is a plan written in money.</b> Comparing it with what actually happened shows where the business is ahead or behind, and by how much. The differences are called variances, and the point of the report is to ask why each one happened.</>,
    cash: <><b>Profit is not cash.</b> A sale counts as income on the day it is invoiced, but the money arrives weeks later, while rent and wages leave on fixed dates. This forecast lays those dates end to end so a shortfall shows up before it happens.</>,
    scenario: <><b>Scenario analysis asks "what if?"</b> Change one assumption at a time and watch what happens to profit. It shows which assumptions the business is most sensitive to, which is where management attention should go.</>,
  };
  return (
    <Page title="Budget and cash flow" hint={hints[tab]}>
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'budget'} className={tab === 'budget' ? 'on' : ''} onClick={() => setTab('budget')}>Budget against actual</button>
        <button role="tab" aria-selected={tab === 'cash'} className={tab === 'cash' ? 'on' : ''} onClick={() => setTab('cash')}>Cash-flow forecast</button>
        <button role="tab" aria-selected={tab === 'scenario'} className={tab === 'scenario' ? 'on' : ''} onClick={() => setTab('scenario')}>Scenarios</button>
      </div>
      {tab === 'budget' ? <Budget /> : tab === 'cash' ? <CashFlow /> : <Scenarios />}
    </Page>
  );
}

// ---------- Budget against actual ----------

const SECTIONS: [type: string, label: string][] = [['income', 'Income'], ['cost_of_sales', 'Cost of sales'], ['expense', 'Overheads']];

function Budget() {
  const app = useApp();
  const thisMonth = app.today.slice(0, 7);
  const [period, setPeriod] = useState('last');
  const [first, setFirst] = useState(thisMonth);
  const [from, to] = period === 'this' ? [thisMonth, thisMonth]
    : period === 'last' ? [addMonths(thisMonth, -1), addMonths(thisMonth, -1)]
    : period === 'quarter' ? [addMonths(thisMonth, -3), addMonths(thisMonth, -1)]
    : [first, thisMonth];
  const { data, error, reload } = useApi(`/finance/budget?from=${from}&to=${to}`);
  const { money } = useFmt();
  const can = useCan();
  const [setting, setSetting] = useState(false);
  useEffect(() => { if (data) setFirst(data.first_month); }, [data]);
  if (!data) return <Loading error={error} />;

  const rows: any[] = data.rows;
  const total = (type: string, key: 'budget' | 'actual') => rows.filter((r) => r.type === type).reduce((t, r) => t + r[key], 0);
  const figure = (key: 'budget' | 'actual') => {
    const gross = total('income', key) - total('cost_of_sales', key);
    return { gross, net: gross - total('expense', key) };
  };
  const b = figure('budget'), a = figure('actual');
  // For income and profit, more than planned is good. For costs, more than planned is bad.
  const Variance = ({ budget, actual, cost }: { budget: number; actual: number; cost?: boolean }) => {
    const diff = actual - budget;
    const good = cost ? diff <= 0 : diff >= 0;
    return (
      <>
        <td className={'r nowrap' + (good ? '' : ' neg')}>{diff ? `${diff > 0 ? '+' : ''}${money(diff)}` : <span className="muted">On plan</span>}</td>
        <td className={'r nowrap small' + (good ? ' muted' : ' neg')}>{budget && diff ? `${diff > 0 ? '+' : ''}${Math.round((diff / budget) * 100)}%` : ''}</td>
        <td className="small nowrap">{!diff ? '' : good ? 'Better than plan' : 'Worse than plan'}</td>
      </>
    );
  };
  const label = from === to ? monthName(from, true) : `${monthName(from, true)} to ${monthName(to, true)}`;
  const hasBudget = rows.some((r) => r.budget);

  return (
    <>
      <p className="actions">
        <select value={period} onChange={(e) => setPeriod(e.target.value)} aria-label="Period" style={{ width: 'auto' }}>
          <option value="last">Last month</option><option value="this">This month so far</option><option value="quarter">Last three months</option><option value="all">Since the first budget</option>
        </select>
        <ExportButton name={`budget-vs-actual-${from}-to-${to}`} rows={() => [
          ['Account', 'Type', 'Budget', 'Actual', 'Difference'],
          ...rows.filter((r) => r.budget || r.actual).map((r) => [`${r.code} ${r.name}`, r.type, dec(r.budget), dec(r.actual), dec(r.actual - r.budget)]),
          ['Gross profit', '', dec(b.gross), dec(a.gross), dec(a.gross - b.gross)], ['Net profit', '', dec(b.net), dec(a.net), dec(a.net - b.net)],
        ]} />
        {can('finance') && <button className="btn primary" onClick={() => setSetting(true)}>Set a month's budget</button>}
      </p>
      <dl className="facts">
        <div><dt>Sales, {label}</dt><dd className="big">{money(total('income', 'actual'))}<small>{money(total('income', 'budget'))} planned</small></dd></div>
        <div><dt>Gross profit</dt><dd className="big">{money(a.gross)}<small>{money(b.gross)} planned</small></dd></div>
        <div><dt>Overheads</dt><dd className="big">{money(total('expense', 'actual'))}<small>{money(total('expense', 'budget'))} planned</small></dd></div>
        <div><dt>Net profit</dt><dd className={'big' + (a.net < 0 ? ' neg' : '')}>{money(a.net)}<small>{money(b.net)} planned</small></dd></div>
      </dl>
      {!hasBudget && <p className="muted" style={{ marginTop: 14 }}>No budget has been set for this period, so there is nothing to compare the actual figures with yet.</p>}

      <div className="sheet" style={{ marginTop: 18 }}>
        <table className="ledger">
          <thead><tr><th>{label}</th><th className="r">Budget</th><th className="r">Actual</th><th className="r" colSpan={2}>Difference</th><th /></tr></thead>
          <tbody>
            {SECTIONS.map(([type, name]) => (
              <Fragment key={type}>
                <tr className="group"><td colSpan={6}>{name}</td></tr>
                {rows.filter((r) => r.type === type && (r.budget || r.actual)).map((r) => (
                  <tr key={r.id}>
                    <td className="indent"><Link to={`/finance/accounts/${r.id}`}>{r.code} {r.name}</Link></td>
                    <td className="r">{money(r.budget)}</td><td className="r">{money(r.actual)}</td>
                    <Variance budget={r.budget} actual={r.actual} cost={type !== 'income'} />
                  </tr>
                ))}
                {type === 'cost_of_sales' && (
                  <tr className="subtotal"><td>Gross profit</td><td className="r">{money(b.gross)}</td><td className="r">{money(a.gross)}</td><Variance budget={b.gross} actual={a.gross} /></tr>
                )}
              </Fragment>
            ))}
            <tr className="total"><td>Net profit</td><td className="r">{money(b.net)}</td><td className="r">{money(a.net)}</td><Variance budget={b.net} actual={a.net} /></tr>
          </tbody>
        </table>
      </div>

      <div className="section">
        <h2>Sales against plan, month by month</h2>
        <div className="sheet">
          <TrendChart trend={data.trend} money={money} />
          <div className="legend">
            <span><i style={{ background: 'var(--green)' }} />Actual sales</span>
            <span><i style={{ background: 'none', borderTop: '2px solid var(--ink)', height: 0, marginBottom: 4, width: 14 }} />Budget</span>
          </div>
        </div>
      </div>
      {setting && <BudgetModal accounts={rows} month={addMonths(thisMonth, 1)} onClose={() => setSetting(false)} onSaved={() => { setSetting(false); reload(); }} />}
    </>
  );
}

function TrendChart({ trend, money }: { trend: any[]; money: (n: number) => string }) {
  const W = 640, H = 220, left = 8, bottom = 26, top = 16;
  const max = Math.max(1, ...trend.flatMap((t) => [t.budget_sales, t.actual_sales ?? 0]));
  const band = (W - left * 2) / Math.max(1, trend.length);
  const bar = Math.min(34, band * 0.5);
  const y = (v: number) => top + (H - top - bottom) * (1 - v / max);
  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Actual sales each month compared with the budget" style={{ width: '100%', display: 'block' }}>
      {[0.25, 0.5, 0.75, 1].map((f) => <line key={f} x1={left} x2={W - left} y1={y(max * f)} y2={y(max * f)} stroke="var(--rule-soft)" />)}
      <line x1={left} x2={W - left} y1={y(0)} y2={y(0)} stroke="var(--ink)" strokeWidth="1.2" />
      {trend.map((t, i) => {
        const cx = left + band * i + band / 2;
        return (
          <g key={t.month}>
            {t.actual_sales != null && (
              <rect x={cx - bar / 2} y={y(t.actual_sales)} width={bar} height={y(0) - y(t.actual_sales)} fill="var(--green)">
                <title>{`${monthName(t.month, true)}: sales ${money(t.actual_sales)}, budget ${money(t.budget_sales)}`}</title>
              </rect>
            )}
            <line x1={cx - bar / 2 - 5} x2={cx + bar / 2 + 5} y1={y(t.budget_sales)} y2={y(t.budget_sales)} stroke="var(--ink)" strokeWidth="2">
              <title>{`${monthName(t.month, true)}: budget ${money(t.budget_sales)}`}</title>
            </line>
            <text x={cx} y={H - 8} textAnchor="middle">{monthName(t.month)}</text>
          </g>
        );
      })}
    </svg>
  );
}

function BudgetModal({ accounts, month: initial, onClose, onSaved }: { accounts: any[]; month: string; onClose: () => void; onSaved: () => void }) {
  const [month, setMonth] = useState(initial);
  const existing = useApi(`/finance/budget?from=${month}&to=${month}`);
  const [amounts, setAmounts] = useState<Record<string, number>>({});
  const { run, busy, error } = useAction();
  // Show what is already budgeted for the chosen month.
  useEffect(() => {
    if (existing.data) setAmounts(Object.fromEntries(existing.data.rows.map((r: any) => [r.id, r.budget])));
  }, [existing.data]);
  return (
    <Modal title="Set a month's budget" onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy || !/^\d{4}-\d{2}$/.test(month)} onClick={() => run(
          () => api.put('/finance/budget', { month, lines: accounts.map((a) => ({ account_id: a.id, amount: amounts[a.id] ?? 0 })) }), () => onSaved())}>Save budget</button></>}>
      {error && <div className="error">{error}</div>}
      <div className="form-grid">
        <Field label="Month"><input type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></Field>
      </div>
      <p className="small muted">
        Enter what you expect for each account in the month.{' '}
        <button className="btn link" onClick={() => setAmounts(Object.fromEntries(accounts.map((a) => [a.id, Math.max(0, a.recent_average)])))}>Fill in the average of the last three months</button>
      </p>
      <table className="ledger lines">
        <tbody>
          {SECTIONS.map(([type, name]) => (
            <Fragment key={type}>
              <tr className="group"><td colSpan={2}>{name}</td></tr>
              {accounts.filter((a) => a.type === type).map((a) => (
                <tr key={a.id}>
                  <td>{a.code} {a.name}</td>
                  <td style={{ width: 150 }}><MoneyInput value={amounts[a.id] ?? 0} onChange={(v) => setAmounts({ ...amounts, [a.id]: v })} aria-label={`Budget for ${a.name}`} /></td>
                </tr>
              ))}
            </Fragment>
          ))}
        </tbody>
      </table>
    </Modal>
  );
}

// ---------- Cash-flow forecast ----------

function CashFlow() {
  const [weeks, setWeeks] = useState(8);
  const { data, error } = useApi(`/finance/cashflow?weeks=${weeks}`);
  const { money } = useFmt();
  if (!data) return <Loading error={error} />;
  const rows: any[] = data.rows;
  const lowest = rows.reduce((a, b) => (b.balance_with_forecast < a.balance_with_forecast ? b : a));
  const last = rows[rows.length - 1];
  return (
    <>
      <p className="actions">
        <select value={weeks} onChange={(e) => setWeeks(Number(e.target.value))} aria-label="How far ahead" style={{ width: 'auto' }}>
          <option value={4}>4 weeks ahead</option><option value={8}>8 weeks ahead</option><option value={13}>13 weeks ahead</option>
        </select>
        <ExportButton name="cash-flow-forecast" rows={() => [
          ['Week starting', 'Customers due to pay', 'Bills due', 'Goods on order', 'Overheads', 'Forecast receipts', 'Forecast payments', 'Balance, known items', 'Balance, with forecast'],
          ...rows.map((r) => [r.start, dec(r.receipts), dec(r.payments), dec(r.ordered), dec(r.overheads), dec(r.forecast_receipts), dec(r.forecast_payments), dec(r.balance), dec(r.balance_with_forecast)]),
        ]} />
      </p>
      <dl className="facts">
        <div><dt>In the bank today</dt><dd className="big">{money(data.opening)}</dd></div>
        <div><dt>Lowest point</dt><dd className={'big' + (lowest.balance_with_forecast < 0 ? ' neg' : '')}>{money(lowest.balance_with_forecast)}<small>week of {shortDate(lowest.start)}</small></dd></div>
        <div><dt>In {weeks} weeks, known items only</dt><dd className={'big' + (last.balance < 0 ? ' neg' : '')}>{money(last.balance)}</dd></div>
        <div><dt>In {weeks} weeks, with forecast trading</dt><dd className={'big' + (last.balance_with_forecast < 0 ? ' neg' : '')}>{money(last.balance_with_forecast)}</dd></div>
      </dl>

      <div className="section">
        <h2>Bank balance, week by week</h2>
        <div className="sheet">
          <CashChart rows={rows} opening={data.opening} money={money} />
          <div className="legend">
            <span><i style={{ background: 'var(--green)' }} />With forecast trading</span>
            <span><i style={{ background: '#c9b27a' }} />Known items only</span>
          </div>
        </div>
      </div>

      <div className="section">
        <h2>What moves the balance</h2>
        <div className="sheet">
          <table className="ledger">
            <thead>
              <tr><th>Week starting</th><th className="r">Customers pay</th><th className="r">Bills to pay</th><th className="r">Goods on order</th><th className="r">Overheads</th><th className="r">Forecast in</th><th className="r">Forecast out</th><th className="r">Balance</th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.start}>
                  <td className="nowrap">{shortDate(r.start)}</td>
                  <td className="r">{r.receipts ? money(r.receipts) : ''}</td>
                  <td className="r">{r.payments ? money(-r.payments) : ''}</td>
                  <td className="r">{r.ordered ? money(-r.ordered) : ''}</td>
                  <td className="r">{r.overheads ? money(-r.overheads) : ''}</td>
                  <td className="r muted">{r.forecast_receipts ? money(r.forecast_receipts) : ''}</td>
                  <td className="r muted">{r.forecast_payments ? money(-r.forecast_payments) : ''}</td>
                  <td className={'r' + (r.balance_with_forecast < 0 ? ' neg' : '')}><b>{money(r.balance_with_forecast)}</b></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="section">
        <h2>What this assumes</h2>
        <p className="lead">
          <b>Known items</b> come from documents already in the system. Unpaid invoices and bills move on their due dates, and anything
          already overdue is assumed to move this week. Goods on order are paid for on the supplier's terms after they arrive. Overheads
          repeat at their recent monthly average of {money(data.monthly_overheads)}, on the 1st.
        </p>
        <p className="lead">
          <b>Forecast trading</b> is a guess, shown in grey: sales carry on at the last four weeks' rate of {money(data.weekly_sales)} a
          week and are paid a month later, and the materials to support them cost {Math.round(data.cost_ratio * 100)}% of sales. Tax
          payments to the government are left out. Customers who usually pay late will pay later than this shows.
        </p>
      </div>
    </>
  );
}

function CashChart({ rows, opening, money }: { rows: any[]; opening: number; money: (n: number) => string }) {
  const W = 640, H = 230, left = 10, right = 10, bottom = 26, top = 18;
  const known = [opening, ...rows.map((r) => r.balance)];
  const full = [opening, ...rows.map((r) => r.balance_with_forecast)];
  const hi = Math.max(1, ...known, ...full);
  const lo = Math.min(0, ...known, ...full);
  const x = (i: number) => left + ((W - left - right) * i) / (known.length - 1);
  const y = (v: number) => top + (H - top - bottom) * (1 - (v - lo) / (hi - lo));
  const path = (values: number[]) => values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const end = full.length - 1;
  const low = full.indexOf(Math.min(...full));
  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Forecast bank balance, from ${money(opening)} today to ${money(full[end])}`} style={{ width: '100%', display: 'block' }}>
      {[0.25, 0.5, 0.75, 1].map((f) => <line key={f} x1={left} x2={W - right} y1={y(lo + (hi - lo) * f)} y2={y(lo + (hi - lo) * f)} stroke="var(--rule-soft)" />)}
      <line x1={left} x2={W - right} y1={y(0)} y2={y(0)} stroke="var(--ink)" strokeWidth="1.2" />
      <path d={path(known)} fill="none" stroke="#c9b27a" strokeWidth="2" />
      <path d={path(full)} fill="none" stroke="var(--green)" strokeWidth="2.5" />
      {full.map((v, i) => <circle key={i} cx={x(i)} cy={y(v)} r="3" fill="var(--green)"><title>{`${i ? 'End of week ' + i : 'Today'}: ${money(v)}`}</title></circle>)}
      <text x={x(0)} y={y(full[0]) - 8}>{money(full[0])}</text>
      {low > 0 && low < end && <text x={x(low)} y={y(full[low]) + 16} textAnchor="middle">{money(full[low])}</text>}
      <text x={x(end)} y={y(full[end]) - 8} textAnchor="end">{money(full[end])}</text>
      <text x={left} y={H - 8}>Today</text>
      {rows.map((r, i) => (i % 2 === 1 && i < rows.length - 1 ? <text key={r.start} x={x(i + 1)} y={H - 8} textAnchor="middle">{shortDate(r.start)}</text> : null))}
    </svg>
  );
}

// ---------- Scenarios ----------

const PRESETS: [string, { volume: number; price: number; materials: number; overheads: number }][] = [
  ['As things are', { volume: 0, price: 0, materials: 0, overheads: 0 }],
  ['Cautious: fewer sales, dearer coffee', { volume: -15, price: 0, materials: 10, overheads: 0 }],
  ['Price rise of 5%', { volume: -5, price: 5, materials: 0, overheads: 0 }],
  ['Growth: more sales, one more salary', { volume: 30, price: 0, materials: 0, overheads: 25 }],
];

function Scenarios() {
  const base = useApi('/finance/baseline');
  const cash = useApi('/finance/cashflow?weeks=4');
  const { money } = useFmt();
  const [s, setS] = useState(PRESETS[0][1]);
  if (!base.data || !cash.data) return <Loading error={base.error || cash.error} />;
  const b = base.data;
  const calc = (x: typeof s) => {
    const sales = b.sales * (1 + x.volume / 100) * (1 + x.price / 100);
    const cost = b.cost_of_sales * (1 + x.volume / 100) * (1 + x.materials / 100);
    const overheads = b.overheads * (1 + x.overheads / 100);
    const gross = sales - cost;
    const margin = sales ? gross / sales : 0;
    return { sales, cost, gross, margin, overheads, net: gross - overheads, breakeven: margin > 0 ? overheads / margin : null };
  };
  const now = calc(PRESETS[0][1]);
  const then = calc(s);
  const slider = (key: keyof typeof s, label: string, note: string) => (
    <label className="slider">
      <span><b>{label}</b> <output>{s[key] > 0 ? '+' : ''}{s[key]}%</output></span>
      <input type="range" min={-50} max={50} step={5} value={s[key]} onChange={(e) => setS({ ...s, [key]: Number(e.target.value) })} />
      <small className="muted">{note}</small>
    </label>
  );
  const row = (label: string, a: number, c: number, cost = false, strong = false) => {
    const diff = c - a;
    const good = cost ? diff <= 0 : diff >= 0;
    return (
      <tr className={strong ? 'total' : ''}>
        <td>{label}</td><td className="r">{money(Math.round(a))}</td><td className={'r' + (c < 0 ? ' neg' : '')}>{money(Math.round(c))}</td>
        <td className={'r nowrap' + (good ? '' : ' neg')}>{Math.round(diff) ? `${diff > 0 ? '+' : ''}${money(Math.round(diff))}` : ''}</td>
      </tr>
    );
  };
  const runway = then.net < 0 ? cash.data.opening / -then.net : null;
  return (
    <>
      <p className="lead muted" style={{ maxWidth: '70ch' }}>
        The starting point is the monthly average of {monthName(b.from, true)} to {monthName(b.to, true)}. Move a slider, or pick a ready-made case.
      </p>
      <p className="actions">
        {PRESETS.map(([name, values]) => (
          <button key={name} className={'btn' + (JSON.stringify(values) === JSON.stringify(s) ? ' primary' : '')} onClick={() => setS(values)}>{name}</button>
        ))}
      </p>
      <div className="cols section" style={{ marginTop: 16 }}>
        <div className="sliders">
          {slider('volume', 'Sales volume', 'How many units are sold. Material costs rise and fall with it.')}
          {slider('price', 'Selling prices', 'Changes income without changing what the goods cost.')}
          {slider('materials', 'Material costs', 'Green coffee and packaging, per unit.')}
          {slider('overheads', 'Overheads', 'Rent, wages, energy and other fixed costs.')}
        </div>
        <div>
          <div className="sheet">
            <table className="ledger">
              <thead><tr><th>A typical month</th><th className="r">Now</th><th className="r">Scenario</th><th className="r">Change</th></tr></thead>
              <tbody>
                {row('Sales', now.sales, then.sales)}
                {row('Cost of sales', now.cost, then.cost, true)}
                {row('Gross profit', now.gross, then.gross)}
                {row('Overheads', now.overheads, then.overheads, true)}
                {row('Net profit', now.net, then.net, false, true)}
              </tbody>
            </table>
          </div>
          <dl className="facts" style={{ marginTop: 14, gridTemplateColumns: '1fr 1fr' }}>
            <div><dt>Gross margin</dt><dd className="big">{Math.round(then.margin * 100)}%<small>{Math.round(now.margin * 100)}% now</small></dd></div>
            <div>
              <dt>Sales needed to break even</dt>
              <dd className="big">{then.breakeven == null ? 'Never' : money(Math.round(then.breakeven))}<small>{then.breakeven == null ? 'each sale loses money' : then.sales >= then.breakeven ? 'a month; sales are above this' : 'a month; sales are below this'}</small></dd>
            </div>
          </dl>
          <p className="lead" style={{ marginTop: 12, color: 'var(--ink-soft)', fontSize: 14.5 }}>
            {runway == null
              ? `At this rate the business adds about ${money(Math.round(then.net))} a month before tax.`
              : `At this rate the business loses about ${money(Math.round(-then.net))} a month, and the ${money(cash.data.opening)} in the bank on ${date(cash.data.today)} would last ${runway < 1 ? 'less than a month' : runway > 24 ? 'more than two years' : 'roughly ' + Math.floor(runway) + (Math.floor(runway) === 1 ? ' month' : ' months')}.`}
          </p>
        </div>
      </div>
      <div className="section">
        <h2>How the scenario is worked out</h2>
        <p className="lead">
          Sales are the recent average, scaled by the change in volume and then the change in price. Cost of sales scales with volume and
          with material costs, because every unit sold has to be made. Overheads do not move with volume at all, which is why a small rise
          in sales can change profit by much more than the same percentage: that effect is called operating leverage.
          Break-even sales are overheads divided by the gross margin.
        </p>
      </div>
    </>
  );
}
