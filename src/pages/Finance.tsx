import { Fragment, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ACCOUNT_TYPES, Empty, Entry, ExportButton, Field, Loading, Modal, MoneyInput, Page, ROLES, api, date, dec, downloadCsv, useAction, useApi, useApp, useCan, useFmt } from '../lib';

const DEBIT_NORMAL = ['asset', 'cost_of_sales', 'expense'];
const natural = (a: any) => (DEBIT_NORMAL.includes(a.type) ? a.debit - a.credit : a.credit - a.debit);

// ---------- Chart of accounts ----------

export function Accounts() {
  const { data, error, reload } = useApi<any[]>('/accounts');
  const app = useApp();
  const [edit, setEdit] = useState<any>(null);
  const { money } = useFmt();
  const nav = useNavigate();
  const mine = useCan()('finance');
  const { run, busy, error: saveError } = useAction();
  if (!data) return <Loading error={error} />;
  const save = () => run(() => (edit.id ? api.put(`/accounts/${edit.id}`, edit) : api.post('/accounts', edit)), () => { setEdit(null); reload(); app.refresh(); app.toast('Account saved'); });
  return (
    <Page title="Chart of accounts"
      actions={<>
        <ExportButton name="chart-of-accounts" rows={() => [['Code', 'Account', 'Type', 'Balance'], ...data.map((a) => [a.code, a.name, ACCOUNT_TYPES[a.type], dec(natural(a))])]} />
        {mine && <button className="btn primary" onClick={() => setEdit({ code: '', name: '', type: 'expense' })}>New account</button>}
      </>}
      hint={<><b>The chart of accounts is the list of buckets every amount of money goes into.</b> Assets, liabilities and equity describe what the business has and owes; income, cost of sales and expenses describe how it performed. Accounts marked with a job are the ones the system posts to automatically.</>}>
      <div className="sheet">
        <table className="ledger">
          <thead><tr><th>Code</th><th>Account</th><th>Used automatically for</th><th className="r">Balance</th><th /></tr></thead>
          <tbody>
            {Object.entries(ACCOUNT_TYPES).map(([type, label]) => {
              const rows = data.filter((a) => a.type === type);
              if (!rows.length) return null;
              return (
                <Fragment key={type}>
                  <tr className="group"><td colSpan={3}>{label}</td><td className="r">{money(rows.reduce((s, a) => s + natural(a), 0))}</td><td /></tr>
                  {rows.map((a) => (
                    <tr key={a.id} className="click" onClick={() => nav(`/finance/accounts/${a.id}`)}>
                      <td>{a.code}</td>
                      <td><Link to={`/finance/accounts/${a.id}`} onClick={(e) => e.stopPropagation()}>{a.name}</Link></td>
                      <td className="small muted">{a.role ? ROLES[a.role] ?? a.role : ''}</td>
                      <td className={'r' + (natural(a) < 0 ? ' neg' : '')}>{money(natural(a))}</td>
                      <td className="r">{mine && <button className="btn link" onClick={(e) => { e.stopPropagation(); setEdit({ ...a, role: a.role ?? '' }); }}>Edit</button>}</td>
                    </tr>
                  ))}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {edit && (
        <Modal title={edit.id ? 'Edit account' : 'New account'} onClose={() => setEdit(null)}
          footer={<><button className="btn" onClick={() => setEdit(null)}>Cancel</button><button className="btn primary" disabled={busy} onClick={save}>Save account</button></>}>
          {saveError && <div className="error">{saveError}</div>}
          <div className="form-grid">
            <Field label="Code"><input value={edit.code} onChange={(e) => setEdit({ ...edit, code: e.target.value })} autoFocus /></Field>
            <Field label="Name"><input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
            {!edit.id ? (
              <Field label="Type">
                <select value={edit.type} onChange={(e) => setEdit({ ...edit, type: e.target.value })}>{Object.entries(ACCOUNT_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
              </Field>
            ) : (
              <Field label="Used automatically for">
                <select value={edit.role} onChange={(e) => setEdit({ ...edit, role: e.target.value })}>
                  <option value="">Nothing: manual entries only</option>
                  {Object.entries(ROLES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </Field>
            )}
          </div>
          {edit.id && <p className="small muted">Each job belongs to one account. Giving it to this account takes it away from the one that has it now.</p>}
        </Modal>
      )}
    </Page>
  );
}

export function AccountLedger() {
  const { id } = useParams();
  const { data, error } = useApi(`/accounts/${id}/ledger`);
  const { money } = useFmt();
  if (!data) return <Loading error={error} />;
  const a = data.account;
  const sign = DEBIT_NORMAL.includes(a.type) ? 1 : -1;
  let balance = 0;
  const rows = data.lines.map((l: any) => ({ ...l, balance: (balance += sign * (l.debit - l.credit)) })).reverse();
  return (
    <Page title={`${a.code} ${a.name}`} sub={`${ACCOUNT_TYPES[a.type]}. Balance ${money(balance)}`} back={['/finance/accounts', 'Chart of accounts']}
      actions={<ExportButton name={`ledger-${a.code}`} rows={() => [
        ['Date', 'Entry', 'Description', 'Debit', 'Credit', 'Balance'],
        ...[...rows].reverse().map((l: any) => [l.date, l.number, l.memo, dec(l.debit), dec(l.credit), dec(l.balance)]),
      ]} />}
      hint={<>This is the account's ledger: every journal line posted to it, newest first, with a running balance. {sign === 1 ? 'Debits increase this account and credits reduce it.' : 'Credits increase this account and debits reduce it.'}</>}>
      <div className="sheet">
        <table className="ledger">
          <thead><tr><th>Date</th><th>Entry</th><th>Description</th><th className="r">Debit</th><th className="r">Credit</th><th className="r">Balance</th></tr></thead>
          <tbody>
            {rows.slice(0, 400).map((l: any) => (
              <tr key={l.id}>
                <td className="nowrap">{date(l.date)}</td>
                <td className="nowrap">{l.number}</td>
                <td>
                  {l.root_type === 'order' ? <Link to={`/orders/${l.root_id}`}>{l.memo}</Link> : l.root_type === 'work_order' ? <Link to={`/production/work-orders/${l.root_id}`}>{l.memo}</Link> : l.memo}
                  {l.partner_name && <span className="muted">, {l.partner_name}</span>}
                </td>
                <td className="r">{l.debit ? money(l.debit) : ''}</td>
                <td className="r">{l.credit ? money(l.credit) : ''}</td>
                <td className={'r' + (l.balance < 0 ? ' neg' : '')}>{money(l.balance)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && <Empty title="Nothing posted to this account yet" />}
      </div>
      {rows.length > 400 && <p className="muted small">Showing the latest 400 of {rows.length} lines.</p>}
    </Page>
  );
}

// ---------- Journal ----------

type JLine = { account_id: string; debit: number; credit: number };

function JournalModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const app = useApp();
  const { money } = useFmt();
  const [f, setF] = useState({ date: app.today, memo: '' });
  const [lines, setLines] = useState<JLine[]>([{ account_id: '', debit: 0, credit: 0 }, { account_id: '', debit: 0, credit: 0 }]);
  const { run, busy, error } = useAction();
  const setLine = (i: number, patch: Partial<JLine>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const debit = lines.reduce((s, l) => s + l.debit, 0);
  const credit = lines.reduce((s, l) => s + l.credit, 0);
  const balanced = debit === credit && debit > 0;
  return (
    <Modal title="New journal entry" onClose={onClose} wide
      footer={<><button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy || !balanced} onClick={() => run(() => api.post('/journal', { ...f, lines }), (r) => { app.toast(`${r.number} posted`); onSaved(); })}>Post entry</button></>}>
      {error && <div className="error">{error}</div>}
      <p className="muted" style={{ marginTop: 0 }}>For anything that does not come from an order: rent, wages, owner's capital, corrections. Debits must equal credits before it can be posted.</p>
      <div className="form-grid" style={{ marginBottom: 12 }}>
        <Field label="Date"><input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        <Field label="Description"><input value={f.memo} onChange={(e) => setF({ ...f, memo: e.target.value })} placeholder="Rent for January" autoFocus /></Field>
      </div>
      <div className="sheet">
        <table className="ledger">
          <thead><tr><th>Account</th><th className="r" style={{ width: 130 }}>Debit</th><th className="r" style={{ width: 130 }}>Credit</th><th /></tr></thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i}>
                <td>
                  <select value={l.account_id} onChange={(e) => setLine(i, { account_id: e.target.value })} aria-label="Account">
                    <option value="">Choose an account</option>
                    {app.accounts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
                  </select>
                </td>
                <td><MoneyInput value={l.debit || null} onChange={(v) => setLine(i, { debit: v, credit: v ? 0 : l.credit })} aria-label="Debit" /></td>
                <td><MoneyInput value={l.credit || null} onChange={(v) => setLine(i, { credit: v, debit: v ? 0 : l.debit })} aria-label="Credit" /></td>
                <td className="r" style={{ paddingTop: 13 }}>{lines.length > 2 && <button className="btn link" onClick={() => setLines(lines.filter((_, j) => j !== i))}>Remove</button>}</td>
              </tr>
            ))}
            <tr><td colSpan={4}><button className="btn small" onClick={() => setLines([...lines, { account_id: '', debit: 0, credit: 0 }])}>Add line</button></td></tr>
            <tr className="total">
              <td>{balanced ? 'Balanced' : <span className="neg">Out by {money(Math.abs(debit - credit))}</span>}</td>
              <td className="r">{money(debit)}</td><td className="r">{money(credit)}</td><td />
            </tr>
          </tbody>
        </table>
      </div>
    </Modal>
  );
}

const ENTRY_TYPES: [string, string][] = [
  ['', 'All entries'], ['invoice', 'Customer invoices'], ['delivery', 'Deliveries'], ['receipt', 'Goods receipts'], ['bill', 'Supplier bills'],
  ['payment', 'Payments'], ['credit_note', 'Credit notes'], ['supplier_credit', 'Supplier credits'], ['work_order', 'Production'], ['adjustment', 'Stock adjustments'], ['manual', 'Manual journals'],
];

export function Journal() {
  const [type, setType] = useState('');
  const [limit, setLimit] = useState(40);
  const { data, error, reload } = useApi(`/journal?limit=${limit}${type ? `&type=${type}` : ''}`);
  const [add, setAdd] = useState(false);
  const app = useApp();
  const mine = useCan()('finance');
  const exportAll = async () => {
    try {
      const lines: any[] = await api.get('/export/journal');
      downloadCsv('journal.csv', [
        ['Date', 'Entry', 'Description', 'Document', 'Account code', 'Account', 'Debit', 'Credit', 'Customer or supplier'],
        ...lines.map((l) => [l.date, l.number, l.memo, l.document, l.code, l.account, dec(l.debit), dec(l.credit), l.partner]),
      ]);
    } catch (e: any) {
      app.toast(e.message, true);
    }
  };
  return (
    <Page title="Journal" sub={data ? `${data.total} entries` : undefined}
      actions={<>
        <select value={type} onChange={(e) => { setType(e.target.value); setLimit(40); }} aria-label="Type of entry" style={{ width: 'auto' }}>
          {ENTRY_TYPES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
        </select>
        <button className="btn" onClick={exportAll}>Export all as CSV</button>
        {mine && <button className="btn primary" onClick={() => setAdd(true)}>New journal entry</button>}
      </>}
      hint={<><b>The journal is the general ledger in date order.</b> Every entry has at least one debit and one credit of equal total: that is double-entry bookkeeping. Most entries here were written by the system when a document was processed. You only write one by hand for things like rent and wages.</>}>
      {!data ? <Loading error={error} /> : (
        <>
          <div className="sheet">
            {data.entries.map((e: any) => <Entry key={e.id} entry={e} />)}
            {!data.entries.length && <Empty title="No entries yet">Entries appear as you deliver, receive, invoice and pay.</Empty>}
          </div>
          {data.entries.length < data.total && <p><button className="btn" onClick={() => setLimit(limit + 60)}>Show more entries</button></p>}
        </>
      )}
      {add && <JournalModal onClose={() => setAdd(false)} onSaved={() => { setAdd(false); reload(); }} />}
    </Page>
  );
}

// ---------- Reports ----------

export function Reports() {
  const app = useApp();
  const [tab, setTab] = useState('pnl');
  const [from, setFrom] = useState(app.today.slice(0, 4) + '-01-01');
  const [to, setTo] = useState(app.today);
  const fin = useApi(`/reports/financials?from=${from}&to=${to}`);
  const aged = useApi(tab === 'ar' || tab === 'ap' ? `/reports/aged?kind=${tab === 'ar' ? 'invoice' : 'bill'}` : null);
  const { money } = useFmt();
  const tabs: [string, string][] = [['pnl', 'Profit and loss'], ['bs', 'Balance sheet'], ['tb', 'Trial balance'], ['ar', 'Owed by customers'], ['ap', 'Owed to suppliers']];
  const d = fin.data;

  const exportTab = () => {
    const section = (label: string, rows: any[], total: number) => [[label], ...rows.map((r) => [`${r.code} ${r.name}`, dec(r.balance)]), [`Total ${label.toLowerCase()}`, dec(total)], []];
    if (tab === 'pnl' && d) {
      downloadCsv(`profit-and-loss-${from}-to-${to}.csv`, [
        ['Profit and loss', `${from} to ${to}`], [], ...section('Income', d.pnl.income, d.pnl.total_income), ...section('Cost of sales', d.pnl.cost_of_sales, d.pnl.total_cost_of_sales),
        ['Gross profit', dec(d.pnl.gross_profit)], [], ...section('Expenses', d.pnl.expenses, d.pnl.total_expenses), ['Net profit', dec(d.pnl.net_profit)],
      ]);
    } else if (tab === 'bs' && d) {
      const b = d.balance_sheet;
      downloadCsv(`balance-sheet-${to}.csv`, [
        ['Balance sheet', `As at ${to}`], [], ...section('Assets', b.assets, b.total_assets), ...section('Liabilities', b.liabilities, b.total_liabilities),
        ['Equity'], ...b.equity.map((r: any) => [`${r.code} ${r.name}`, dec(r.balance)]), ['Profit to date', dec(b.profit_to_date)], ['Total equity', dec(b.total_equity)],
      ]);
    } else if (tab === 'tb' && d) {
      downloadCsv(`trial-balance-${to}.csv`, [['Code', 'Account', 'Debit', 'Credit'], ...d.trial_balance.rows.map((r: any) => [r.code, r.name, dec(r.debit), dec(r.credit)])]);
    } else if (aged.data) {
      downloadCsv(`${tab === 'ar' ? 'owed-by-customers' : 'owed-to-suppliers'}-${aged.data.as_of}.csv`, [
        ['Name', 'Document', 'Date', 'Due', 'Days overdue', 'Owing'],
        ...aged.data.rows.map((r: any) => [r.partner_name, r.number, r.date, r.is_credit ? '' : r.due_date, Math.max(0, r.days_overdue), dec(r.owing)]),
      ]);
    }
  };

  const group = (label: string, rows: any[], total: number) => (
    <>
      <tr className="group"><td colSpan={2}>{label}</td></tr>
      {rows.map((r) => <tr key={r.id}><td className="indent"><Link to={`/finance/accounts/${r.id}`}>{r.code} {r.name}</Link></td><td className="r">{money(r.balance)}</td></tr>)}
      <tr className="subtotal"><td>Total {label.toLowerCase()}</td><td className="r">{money(total)}</td></tr>
    </>
  );

  return (
    <Page title="Reports"
      actions={<>
        {tab === 'pnl' && <Field label="From"><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>}
        {tab !== 'ar' && tab !== 'ap' && <Field label={tab === 'pnl' ? 'To' : 'As at'}><input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>}
        <button className="btn" style={{ alignSelf: 'flex-end' }} onClick={exportTab}>Export CSV</button>
      </>}
      hint={<><b>Reports are just the ledger added up in different ways.</b> Profit and loss sums income and costs over a period. The balance sheet sums everything owned and owed on one date, and it must balance. Nothing is stored for these reports; they are recalculated from the journal each time.</>}>
      <div className="tabs" role="tablist">
        {tabs.map(([k, label]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{label}</button>)}
      </div>
      {(tab === 'pnl' || tab === 'bs' || tab === 'tb') && !d && <Loading error={fin.error} />}

      {tab === 'pnl' && d && (
        <div className="sheet" style={{ maxWidth: 720 }}>
          <table className="ledger">
            <tbody>
              {group('Income', d.pnl.income, d.pnl.total_income)}
              {group('Cost of sales', d.pnl.cost_of_sales, d.pnl.total_cost_of_sales)}
              <tr className="total"><td>Gross profit <span className="muted small" style={{ fontWeight: 400 }}>{d.pnl.total_income ? `${Math.round((d.pnl.gross_profit / d.pnl.total_income) * 100)}% of income` : ''}</span></td><td className="r">{money(d.pnl.gross_profit)}</td></tr>
              {group('Expenses', d.pnl.expenses, d.pnl.total_expenses)}
              <tr className="total double"><td>Net profit</td><td className={'r' + (d.pnl.net_profit < 0 ? ' neg' : '')}>{money(d.pnl.net_profit)}</td></tr>
            </tbody>
          </table>
        </div>
      )}

      {tab === 'bs' && d && (
        <div className="sheet" style={{ maxWidth: 720 }}>
          <table className="ledger">
            <tbody>
              {group('Assets', d.balance_sheet.assets, d.balance_sheet.total_assets)}
              {group('Liabilities', d.balance_sheet.liabilities, d.balance_sheet.total_liabilities)}
              <tr className="group"><td colSpan={2}>Equity</td></tr>
              {d.balance_sheet.equity.map((r: any) => <tr key={r.id}><td className="indent"><Link to={`/finance/accounts/${r.id}`}>{r.code} {r.name}</Link></td><td className="r">{money(r.balance)}</td></tr>)}
              <tr><td className="indent">Profit to date</td><td className="r">{money(d.balance_sheet.profit_to_date)}</td></tr>
              <tr className="subtotal"><td>Total equity</td><td className="r">{money(d.balance_sheet.total_equity)}</td></tr>
              <tr className="total double"><td>Liabilities plus equity</td><td className="r">{money(d.balance_sheet.total_liabilities + d.balance_sheet.total_equity)}</td></tr>
              <tr><td colSpan={2} className={'small ' + (d.balance_sheet.balanced ? 'muted' : 'neg')}>
                {d.balance_sheet.balanced ? 'Assets equal liabilities plus equity, so the books balance.' : 'The books do not balance. Something has been posted incorrectly.'}
              </td></tr>
            </tbody>
          </table>
        </div>
      )}

      {tab === 'tb' && d && (
        <div className="sheet" style={{ maxWidth: 720 }}>
          <table className="ledger">
            <thead><tr><th>Account</th><th className="r">Debit</th><th className="r">Credit</th></tr></thead>
            <tbody>
              {d.trial_balance.rows.map((r: any) => (
                <tr key={r.id}><td><Link to={`/finance/accounts/${r.id}`}>{r.code} {r.name}</Link></td><td className="r">{r.debit ? money(r.debit) : ''}</td><td className="r">{r.credit ? money(r.credit) : ''}</td></tr>
              ))}
              <tr className="total double"><td>Total</td>
                <td className="r">{money(d.trial_balance.rows.reduce((s: number, r: any) => s + r.debit, 0))}</td>
                <td className="r">{money(d.trial_balance.rows.reduce((s: number, r: any) => s + r.credit, 0))}</td></tr>
            </tbody>
          </table>
        </div>
      )}

      {(tab === 'ar' || tab === 'ap') && (!aged.data ? <Loading error={aged.error} /> : <Aged rows={aged.data.rows} />)}
    </Page>
  );
}

function Aged({ rows }: { rows: any[] }) {
  const { money } = useFmt();
  const buckets = ['Not yet due', '1 to 30 days late', '31 to 60 days late', 'Over 60 days late'];
  const bucket = (days: number) => (days <= 0 ? 0 : days <= 30 ? 1 : days <= 60 ? 2 : 3);
  const partners = new Map<string, { id: string; name: string; amounts: number[] }>();
  for (const r of rows) {
    if (!partners.has(r.partner_id)) partners.set(r.partner_id, { id: r.partner_id, name: r.partner_name, amounts: [0, 0, 0, 0] });
    partners.get(r.partner_id)!.amounts[bucket(r.days_overdue)] += r.owing;
  }
  const list = [...partners.values()].sort((a, b) => b.amounts.reduce((s, x) => s + x, 0) - a.amounts.reduce((s, x) => s + x, 0));
  const totals = [0, 1, 2, 3].map((i) => list.reduce((s, p) => s + p.amounts[i], 0));
  return (
    <div className="sheet">
      <table className="ledger">
        <thead><tr><th>Name</th>{buckets.map((b) => <th key={b} className="r">{b}</th>)}<th className="r">Total</th></tr></thead>
        <tbody>
          {list.map((p) => (
            <tr key={p.id}>
              <td><Link to={`/partners/${p.id}`}>{p.name}</Link></td>
              {p.amounts.map((a, i) => <td key={i} className={'r' + (i > 0 && a ? ' neg' : '')}>{a ? money(a) : ''}</td>)}
              <td className="r">{money(p.amounts.reduce((s, x) => s + x, 0))}</td>
            </tr>
          ))}
          <tr className="total double"><td>Total</td>{totals.map((t, i) => <td key={i} className="r">{money(t)}</td>)}<td className="r">{money(totals.reduce((s, x) => s + x, 0))}</td></tr>
        </tbody>
      </table>
      {!list.length && <Empty title="Nothing outstanding" />}
    </div>
  );
}
