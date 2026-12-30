import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Empty, ExportButton, Field, Loading, Modal, Page, Status, api, date, dec, docName, invoiceStatus, owing, useAction, useApi, useCan, useFmt } from '../lib';
import { StageTag } from './Crm';

const blank = { name: '', contact: '', email: '', phone: '', city: '', terms_days: 30, notes: '' };

function PartnerModal({ kind, partner, onClose, onSaved }: { kind: string; partner: any; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<any>(partner);
  const { run, busy, error } = useAction();
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const noun = kind === 'customer' ? 'customer' : 'supplier';
  return (
    <Modal title={f.id ? `Edit ${noun}` : `New ${noun}`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy} onClick={() => run(() => (f.id ? api.put(`/partners/${f.id}`, f) : api.post('/partners', { ...f, kind })), onSaved)}>Save {noun}</button></>}>
      {error && <div className="error">{error}</div>}
      <div className="form-grid">
        <Field label="Business name" wide><input value={f.name} onChange={set('name')} autoFocus /></Field>
        <Field label="Contact person"><input value={f.contact} onChange={set('contact')} /></Field>
        <Field label="Town or city"><input value={f.city} onChange={set('city')} /></Field>
        <Field label="Email"><input type="email" value={f.email} onChange={set('email')} /></Field>
        <Field label="Phone"><input value={f.phone} onChange={set('phone')} /></Field>
        <Field label="Payment terms, days"><input className="num" inputMode="numeric" value={f.terms_days} onChange={set('terms_days')} /></Field>
        <Field label="Notes" wide><textarea rows={2} value={f.notes} onChange={set('notes')} /></Field>
      </div>
    </Modal>
  );
}

export function Partners({ kind }: { kind: 'customer' | 'supplier' }) {
  const { data, error, reload } = useApi<any[]>(`/partners?kind=${kind}`);
  const [edit, setEdit] = useState<any>(null);
  const [search, setSearch] = useState('');
  const { money } = useFmt();
  const nav = useNavigate();
  const can = useCan();
  const customer = kind === 'customer';
  const mine = can(customer ? 'sales' : 'purchasing');
  if (!data) return <Loading error={error} />;
  const rows = data.filter((p) => (p.name + p.city + p.contact).toLowerCase().includes(search.toLowerCase()));
  return (
    <Page
      title={customer ? 'Customers' : 'Suppliers'}
      actions={<>
        <input className="search" placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search" />
        <ExportButton name={kind + 's'} rows={() => [
          ['name', 'contact', 'email', 'phone', 'city', 'terms_days', 'notes', 'balance', 'overdue'],
          ...rows.map((p) => [p.name, p.contact, p.email, p.phone, p.city, p.terms_days, p.notes, dec(p.balance), dec(p.overdue)]),
        ]} />
        {mine && <Link className="btn" to="/import">Import CSV</Link>}
        {mine && <button className="btn primary" onClick={() => setEdit(blank)}>New {kind}</button>}
      </>}
      hint={customer
        ? <><b>Customers are master data:</b> set up once, used on every order. The balance is the total of their unpaid invoices, which together make up accounts receivable. Payment terms set each invoice's due date.</>
        : <><b>Suppliers are master data</b> too. The balance is what you owe on unpaid bills, which together make up accounts payable.</>}
    >
      <div className="sheet">
        <table className="ledger">
          <thead><tr><th>Name</th><th>Contact</th><th>Town</th><th className="r">Terms</th><th className="r">Orders</th><th className="r">{customer ? 'Sales to date' : 'Bought to date'}</th><th className="r">{customer ? 'Owes you' : 'You owe'}</th></tr></thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.id} className="click" onClick={() => nav(`/partners/${p.id}`)}>
                <td><Link to={`/partners/${p.id}`} onClick={(e) => e.stopPropagation()}>{p.name}</Link></td>
                <td>{p.contact}<div className="small muted">{p.email}</div></td>
                <td>{p.city}</td>
                <td className="r nowrap">{p.terms_days} days</td>
                <td className="r">{p.order_count}</td>
                <td className="r">{money(p.lifetime)}</td>
                <td className={'r' + (p.balance < 0 ? ' neg' : '')}>{money(p.balance)}{p.overdue > 0 && <div className="small neg">{money(p.overdue)} overdue</div>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && <Empty title={`No ${kind}s yet`}>Add your first {kind} to start writing orders.</Empty>}
      </div>
      {edit && <PartnerModal kind={kind} partner={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
    </Page>
  );
}

export function PartnerDetail() {
  const { id } = useParams();
  const { data, error, reload } = useApi(`/partners/${id}`);
  const [edit, setEdit] = useState(false);
  const { money } = useFmt();
  const can = useCan();
  if (!data) return <Loading error={error} />;
  const p = data.partner;
  const customer = p.kind === 'customer';
  const mine = can(customer ? 'sales' : 'purchasing');
  const signed = (i: any) => (i.is_credit ? -owing(i) : owing(i)); // an unsettled credit note counts against the balance
  const balance = data.invoices.filter((i: any) => i.status === 'open').reduce((s: number, i: any) => s + signed(i), 0);
  return (
    <Page title={p.name} sub={[p.contact, p.city].filter(Boolean).join(', ')}
      back={[customer ? '/sales/customers' : '/purchasing/suppliers', customer ? 'Customers' : 'Suppliers']}
      actions={<>
        {mine && <button className="btn" onClick={() => setEdit(true)}>Edit</button>}
        {mine && <Link className="btn primary" to={`/${customer ? 'sales' : 'purchasing'}/orders/new?partner=${p.id}`}>New {customer ? 'sales' : 'purchase'} order</Link>}
      </>}>
      <dl className="facts">
        <div><dt>{customer ? 'Owes you' : 'You owe'}</dt><dd className="big">{money(balance)}</dd></div>
        <div><dt>Payment terms</dt><dd>{p.terms_days} days</dd></div>
        <div><dt>Email</dt><dd>{p.email || '—'}</dd></div>
        <div><dt>Phone</dt><dd>{p.phone || '—'}</dd></div>
      </dl>
      {p.notes && <p className="muted">{p.notes}</p>}
      <div className="cols section">
        <div>
          <h2 className="small muted" style={{ fontWeight: 500, marginBottom: 6 }}>{customer ? 'Invoices' : 'Bills'}</h2>
          <div className="sheet">
            <table className="ledger">
              <thead><tr><th>Number</th><th>Due</th><th className="r">Total</th><th className="r">Owing</th><th /></tr></thead>
              <tbody>
                {data.invoices.map((i: any) => (
                  <tr key={i.id}><td><Link to={`/invoices/${i.id}`}>{i.number}</Link>{!!i.is_credit && <div className="small muted">{docName(i)}</div>}</td>
                    <td className="nowrap">{i.is_credit ? '' : date(i.due_date)}</td>
                    <td className={'r' + (i.is_credit ? ' neg' : '')}>{money(i.is_credit ? -i.total : i.total)}</td>
                    <td className={'r' + (signed(i) < 0 ? ' neg' : '')}>{money(signed(i))}</td><td><Status value={invoiceStatus(i, data.today)} /></td></tr>
                ))}
              </tbody>
            </table>
            {!data.invoices.length && <Empty title="Nothing invoiced yet" />}
          </div>
        </div>
        <div>
          <h2 className="small muted" style={{ fontWeight: 500, marginBottom: 6 }}>Orders</h2>
          <div className="sheet">
            <table className="ledger">
              <thead><tr><th>Number</th><th>Date</th><th className="r">Total</th><th /></tr></thead>
              <tbody>
                {data.orders.map((o: any) => (
                  <tr key={o.id}><td><Link to={`/orders/${o.id}`}>{o.number}</Link></td><td className="nowrap">{date(o.date)}</td>
                    <td className="r">{money(o.total)}</td><td><Status value={o.status === 'draft' && customer ? 'quote' : o.status} /></td></tr>
                ))}
              </tbody>
            </table>
            {!data.orders.length && <Empty title="No orders yet" />}
          </div>
        </div>
      </div>
      {data.deals.length > 0 && (
        <div className="section">
          <h2>Deals</h2>
          <div className="sheet">
            <table className="ledger">
              <thead><tr><th>Number</th><th>What they wanted</th><th>Enquiry</th><th className="r">Value</th><th /></tr></thead>
              <tbody>
                {data.deals.map((d: any) => (
                  <tr key={d.id}><td className="nowrap"><Link to={`/crm/deals/${d.id}`}>{d.number}</Link></td><td>{d.title}</td><td className="nowrap">{date(d.created_date)}</td>
                    <td className="r">{money(d.value)}</td><td><StageTag stage={d.stage} /></td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {edit && <PartnerModal kind={p.kind} partner={p} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); reload(); }} />}
    </Page>
  );
}
