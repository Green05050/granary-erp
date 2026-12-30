// CRM: the pipeline of possible sales, who to call today, and what came of it all.
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  Empty, ExportButton, Field, Loading, Modal, MoneyInput, Page, Status, api, date, dec, pct, qty,
  useAction, useApi, useApp, useCan, useFmt,
} from '../lib';

export const STAGES: Record<string, [label: string, tone: string]> = {
  new: ['New', 'grey'], contacted: ['Contacted', 'amber'], quoted: ['Quoted', 'amber'], won: ['Won', 'green'], lost: ['Lost', 'red'],
};
const OPEN: [stage: string, meaning: string][] = [
  ['new', 'Nobody has spoken to them yet'], ['contacted', 'You are talking'], ['quoted', 'They have a price to accept'],
];
const KINDS: Record<string, string> = { call: 'Call', email: 'Email', meeting: 'Meeting', note: 'Note', stage: 'Progress' };

export function StageTag({ stage }: { stage: string }) {
  const [label, tone] = STAGES[stage] ?? [stage, 'grey'];
  return <span className={`status s-${tone}`}>{label}</span>;
}

/** The next step on a deal, in red once its date has passed. */
function NextStep({ deal, today }: { deal: any; today: string }) {
  if (!deal.next_date) return <span className="neg">No next step</span>;
  const late = deal.next_date < today;
  return <><span className={late ? 'neg' : ''}>{late ? `Was due ${date(deal.next_date)}` : deal.next_date === today ? 'Today' : date(deal.next_date)}</span>{deal.next_step && `: ${deal.next_step}`}</>;
}

// ---------- Pipeline ----------

export function Pipeline() {
  const { data, error } = useApi('/deals');
  const [tab, setTab] = useState<'open' | 'closed' | 'results'>('open');
  const [adding, setAdding] = useState(false);
  const { money } = useFmt();
  const can = useCan();
  const nav = useNavigate();
  if (!data) return <Loading error={error} />;
  const { rows, summary: s, today, chance } = data;
  const closed = rows.filter((d: any) => d.stage === 'won' || d.stage === 'lost');
  const tabs: [typeof tab, string][] = [['open', 'Open deals'], ['closed', 'Won and lost'], ['results', 'Results']];
  return (
    <Page title="Pipeline" sub={`${s.open} open ${s.open === 1 ? 'deal' : 'deals'} worth ${money(s.open_value)}`}
      actions={<>
        <ExportButton name="deals" rows={() => [
          ['Number', 'Business', 'What they want', 'Stage', 'Value', 'Source', 'Enquiry', 'Closed', 'Next step', 'Next date', 'Lost because', 'Order'],
          ...rows.map((d: any) => [d.number, d.company, d.title, STAGES[d.stage][0], dec(d.value), d.source, d.created_date, d.closed_date ?? '', d.next_step, d.next_date ?? '', d.lost_reason, d.order_number ?? '']),
        ]} />
        {can('sales') && <button className="btn primary" onClick={() => setAdding(true)}>New deal</button>}
      </>}
      hint={<><b>This is the CRM: everything before the order.</b> A deal starts as an enquiry and moves right as you talk, then quote. When the customer accepts, the quote becomes a sales order and the rest of the system takes over. Nothing here touches the ledgers, because a hope of a sale is not a sale.</>}>
      <dl className="facts">
        <div><dt>Open deals</dt><dd className="big">{money(s.open_value)}<small>if every one were won</small></dd></div>
        <div><dt>Likely value</dt><dd className="big">{money(s.weighted_value)}<small>allowing for the chance at each stage</small></dd></div>
        <div><dt>Win rate</dt><dd className="big">{s.win_rate == null ? 'None closed' : pct(Math.round(s.win_rate * 100) / 100)}<small>{s.won} won, {s.lost} lost</small></dd></div>
        <div><dt>Follow-ups due</dt><dd className={'big' + (s.due ? ' neg' : '')}>{s.due}<small><Link to="/crm/follow-ups">See who to contact</Link></small></dd></div>
      </dl>
      <div className="tabs section" role="tablist">
        {tabs.map(([key, label]) => <button key={key} role="tab" aria-selected={tab === key} className={tab === key ? 'on' : ''} onClick={() => setTab(key)}>{label}</button>)}
      </div>

      {tab === 'open' && (
        <div className="board">
          {OPEN.map(([stage, meaning]) => {
            const mine = rows.filter((d: any) => d.stage === stage).sort((a: any, b: any) => (a.next_date ?? '9').localeCompare(b.next_date ?? '9'));
            return (
              <section key={stage} aria-label={STAGES[stage][0]}>
                <header>
                  <h2>{STAGES[stage][0]} <span>{mine.length}</span></h2>
                  <p>{meaning}. {pct(chance[stage])} chance.</p>
                </header>
                {mine.map((d: any) => (
                  <Link className="deal" key={d.id} to={`/crm/deals/${d.id}`}>
                    <span className="top"><b>{d.company}</b><b>{money(d.value)}</b></span>
                    <span>{d.title}</span>
                    <small><NextStep deal={d} today={today} /></small>
                  </Link>
                ))}
                {!mine.length && <p className="none">None</p>}
              </section>
            );
          })}
        </div>
      )}

      {tab === 'closed' && (
        <div className="sheet">
          <table className="ledger">
            <thead><tr><th>Business</th><th>What they wanted</th><th>Closed</th><th className="r">Value</th><th>Result</th><th>Order, or why it was lost</th></tr></thead>
            <tbody>
              {closed.map((d: any) => (
                <tr key={d.id} className="click" onClick={() => nav(`/crm/deals/${d.id}`)}>
                  <td><Link to={`/crm/deals/${d.id}`} onClick={(e) => e.stopPropagation()}>{d.company}</Link><div className="small muted">{d.number}</div></td>
                  <td>{d.title}</td>
                  <td className="nowrap">{date(d.closed_date)}</td>
                  <td className="r">{money(d.value)}</td>
                  <td><StageTag stage={d.stage} /></td>
                  <td>{d.stage === 'won' ? <Link to={`/orders/${d.order_id}`} onClick={(e) => e.stopPropagation()}>{d.order_number}</Link> : d.lost_reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!closed.length && <Empty title="No deals closed yet" />}
        </div>
      )}

      {tab === 'results' && <Results s={s} />}
      {adding && <DealModal data={data} onClose={() => setAdding(false)} onSaved={(r) => nav(`/crm/deals/${r.id}`)} />}
    </Page>
  );
}

function Results({ s }: { s: any }) {
  const { money } = useFmt();
  const most = Math.max(1, ...s.lost_reasons.map((r: any) => r.deals));
  return (
    <>
      <div className="cols wide-left">
        <div>
          <h2 className="small muted" style={{ fontWeight: 500, marginBottom: 6 }}>Where customers come from</h2>
          <div className="sheet">
            <table className="ledger">
              <thead><tr><th>Source</th><th className="r">Deals</th><th className="r">Won</th><th className="r">Lost</th><th className="r">Win rate</th><th className="r">Won value</th></tr></thead>
              <tbody>
                {s.sources.map((r: any) => (
                  <tr key={r.name}><td>{r.name}</td><td className="r">{r.deals}</td><td className="r">{r.won}</td><td className="r">{r.lost}</td>
                    <td className="r">{r.win_rate == null ? '' : `${Math.round(r.win_rate * 100)}%`}</td><td className="r">{money(r.won_value)}</td></tr>
                ))}
              </tbody>
            </table>
            {!s.sources.length && <Empty title="No deals yet" />}
          </div>
        </div>
        <div>
          <h2 className="small muted" style={{ fontWeight: 500, marginBottom: 6 }}>Why deals were lost</h2>
          <div className="sheet">
            <ul className="todo-list">
              {s.lost_reasons.map((r: any) => (
                <li key={r.name} style={{ display: 'block' }}>
                  <span style={{ display: 'flex', justifyContent: 'space-between' }}>{r.name}<b>{r.deals}</b></span>
                  <span style={{ display: 'block', height: 5, marginTop: 5, width: `${(r.deals / most) * 100}%`, background: '#c9b27a' }} />
                </li>
              ))}
              {!s.lost_reasons.length && <li className="muted">Nothing lost yet.</li>}
            </ul>
          </div>
        </div>
      </div>
      <p className="muted" style={{ maxWidth: '70ch', marginTop: 16 }}>
        {s.days_to_win != null && <>A won deal takes {s.days_to_win} days on average from enquiry to order. </>}
        The value of a won deal is its first order only, so a source that brings loyal customers is worth more than it shows here.
        With only a handful of deals in each row, treat these rates as a hint and not a finding.
      </p>
    </>
  );
}

// ---------- Follow-ups ----------

export function FollowUps() {
  const { data, error } = useApi('/deals');
  const { money } = useFmt();
  if (!data) return <Loading error={error} />;
  const today: string = data.today;
  const open: any[] = data.rows.filter((d: any) => d.stage !== 'won' && d.stage !== 'lost');
  const dated = open.filter((d) => d.next_date).sort((a, b) => a.next_date.localeCompare(b.next_date));
  const groups: [string, any[]][] = [
    ['Late', dated.filter((d) => d.next_date < today)], ['Today', dated.filter((d) => d.next_date === today)],
    ['Coming up', dated.filter((d) => d.next_date > today)], ['No next step set', open.filter((d) => !d.next_date)],
  ];
  return (
    <Page title="Follow-ups" sub="Who to contact, in order"
      hint={<><b>An enquiry nobody follows up is a sale lost by accident.</b> So every open deal should have a next step with a date. Work down this list each morning, record what was said, and set the next one.</>}>
      <div className="sheet">
        <table className="ledger">
          <thead><tr><th>Business</th><th>Next step</th><th>Date</th><th>Contact</th><th>Stage</th><th className="r">Value</th></tr></thead>
          {groups.filter(([, rows]) => rows.length).map(([label, rows]) => (
            <tbody key={label}>
              <tr className="group"><td colSpan={6}>{label}</td></tr>
              {rows.map((d) => (
                <tr key={d.id}>
                  <td><Link to={`/crm/deals/${d.id}`}>{d.company}</Link></td>
                  <td>{d.next_step || <span className="muted">Open the deal and set one</span>}</td>
                  <td className={'nowrap' + (label === 'Late' ? ' neg' : '')}>{date(d.next_date)}</td>
                  <td>{d.contact}<div className="small muted">{d.phone || d.email}</div></td>
                  <td><StageTag stage={d.stage} /></td>
                  <td className="r">{money(d.value)}</td>
                </tr>
              ))}
            </tbody>
          ))}
        </table>
        {!open.length && <Empty title="No open deals">Add a deal from the Pipeline page.</Empty>}
      </div>
    </Page>
  );
}

// ---------- One deal ----------

export function DealDetail() {
  const { id } = useParams();
  const { data, error, reload } = useApi(`/deals/${id}`);
  const app = useApp();
  const { money } = useFmt();
  const nav = useNavigate();
  const mine = useCan()('sales');
  const action = useAction();
  const [modal, setModal] = useState<'edit' | 'contact' | 'quote' | 'lost' | null>(null);
  if (!data) return <Loading error={error} />;
  const { deal: d, log, lines, today } = data;
  const open = d.stage !== 'won' && d.stage !== 'lost';
  const act = (name: string, done: (r: any) => void) => action.run(() => api.post(`/deals/${id}/${name}`), done);
  const saved = (msg: string) => () => { setModal(null); app.toast(msg); reload(); };
  const step = d.stage === 'won' ? 4 : ['new', 'contacted', 'quoted'].indexOf(d.stage) + 1;
  const chain: [string, string][] = [
    ['Enquiry', date(d.created_date)], ['Contacted', step >= 2 ? `${log.filter((l: any) => l.kind !== 'stage').length} recorded` : 'Not yet'],
    ['Quoted', d.order_number ?? 'Not yet'], [d.stage === 'lost' ? 'Lost' : 'Won', d.closed_date ? date(d.closed_date) : 'Not yet'],
  ];
  return (
    <Page back={['/crm/pipeline', 'Pipeline']}
      title={<>{d.company} <span style={{ fontSize: 15, verticalAlign: 'middle', marginLeft: 6 }}><StageTag stage={d.stage} /></span></>}
      sub={`${d.number}: ${d.title}`}
      actions={mine && <>
        <button className="btn" onClick={() => setModal('edit')}>Edit</button>
        {open && <button className="btn" onClick={() => setModal('contact')}>Record contact</button>}
        {open && !d.order_id && <button className="btn primary" onClick={() => setModal('quote')}>Create quote</button>}
        {open && d.order_id && <button className="btn primary" disabled={action.busy} onClick={() => act('won', (r) => { app.toast(`Won. ${r.order_number} is now a confirmed order.`); nav(`/orders/${r.order_id}`); })}>Mark as won</button>}
        {open && <button className="btn danger" onClick={() => setModal('lost')}>Mark as lost</button>}
        {d.stage === 'lost' && <button className="btn" disabled={action.busy} onClick={() => act('reopen', () => saved('Deal reopened')())}>Reopen</button>}
      </>}>
      {action.error && <div className="error">{action.error}</div>}
      {app.hints && (
        <div className="hint"><b>{open ? 'Next step:' : d.stage === 'won' ? 'What happened next:' : 'Learning from it:'}</b>{' '}
          {d.stage === 'new' ? 'speak to them and record it. That moves the deal to Contacted.'
            : d.stage === 'contacted' ? <>create a quote. {d.partner_id ? '' : `It also adds ${d.company} to Customers, so nothing is typed twice.`}</>
            : d.stage === 'quoted' ? 'when they accept, mark it as won. The quote becomes a confirmed sales order and its stock is promised.'
            : d.stage === 'won' ? <>the quote became <Link to={`/orders/${d.order_id}`}>{d.order_number}</Link>. Delivery, invoice and payment all follow from there.</>
            : 'the reason is recorded, so the Results tab can show what costs the business sales.'}
        </div>
      )}
      <ol className="chain">
        {chain.map(([label, sub], i) => <li key={label} className={d.stage === 'lost' ? (i === 0 || (i === 1 && log.some((l: any) => l.kind !== 'stage')) || (i === 2 && d.order_id) ? 'done' : '') : i < step ? 'done' : ''}><b>{label}</b><span>{sub}</span></li>)}
      </ol>
      <dl className="facts">
        <div><dt>Value</dt><dd className="big">{money(d.value)}<small>{d.order_number ? 'from the quote, before tax' : 'an estimate'}</small></dd></div>
        <div><dt>Next step</dt><dd>{open ? <NextStep deal={d} today={today} /> : d.stage === 'lost' ? d.lost_reason : 'Fulfil the order'}</dd></div>
        <div><dt>Contact</dt><dd>{d.contact || 'Not recorded'}<small>{[d.phone, d.email].filter(Boolean).join(', ')}</small></dd></div>
        <div><dt>Found you through</dt><dd>{d.source || 'Not recorded'}<small>{d.city}</small></dd></div>
      </dl>
      {d.notes && <p className="muted">{d.notes}</p>}
      <div className="cols wide-left section">
        <div>
          <h2 className="small muted" style={{ fontWeight: 500, marginBottom: 6 }}>History</h2>
          <div className="sheet">
            <table className="ledger">
              <tbody>
                {log.map((l: any) => (
                  <tr key={l.id}><td className="nowrap muted">{date(l.date)}</td><td className="nowrap"><b>{KINDS[l.kind]}</b></td><td>{l.note}<div className="small muted">{l.user_name}</div></td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        <div>
          <h2 className="small muted" style={{ fontWeight: 500, marginBottom: 6 }}>Quote</h2>
          <div className="sheet">
            {d.order_id ? (
              <table className="ledger">
                <tbody>
                  {lines.map((l: any) => <tr key={l.id}><td>{l.description}</td><td className="r nowrap">{qty(l.qty)} {l.uom}</td><td className="r">{money(Math.round(l.qty * l.unit_price))}</td></tr>)}
                  <tr className="total"><td colSpan={2}><Link to={`/orders/${d.order_id}`}>{d.order_number}</Link> <Status value={d.order_status === 'draft' ? 'quote' : d.order_status} /></td><td className="r">{money(d.value)}</td></tr>
                </tbody>
              </table>
            ) : <Empty title="No quote yet">{open ? 'Create one when you know what they want.' : ''}</Empty>}
          </div>
          {d.partner_id && <p className="small"><Link to={`/partners/${d.partner_id}`}>Open the customer record</Link></p>}
        </div>
      </div>
      {modal === 'edit' && <DealModal data={data} deal={d} onClose={() => setModal(null)} onSaved={saved('Deal saved')} />}
      {modal === 'contact' && <ContactModal deal={d} today={today} onClose={() => setModal(null)} onSaved={saved('Contact recorded')} />}
      {modal === 'quote' && <QuoteModal deal={d} onClose={() => setModal(null)} onSaved={saved('Quote created')} />}
      {modal === 'lost' && <LostModal deal={d} reasons={data.lost_reasons} onClose={() => setModal(null)} onSaved={saved('Deal marked as lost')} />}
    </Page>
  );
}

function DealModal({ data, deal, onClose, onSaved }: { data: any; deal?: any; onClose: () => void; onSaved: (r: any) => void }) {
  const customers = useApi<any[]>('/partners?kind=customer');
  const [f, setF] = useState<any>(deal ?? { partner_id: '', company: '', contact: '', email: '', phone: '', city: '', title: '', source: '', value: 0, next_step: 'First call', next_date: data.today, notes: '' });
  const { run, busy, error } = useAction();
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const quoted = !!deal?.order_id;
  const choose = (e: any) => {
    const p = customers.data?.find((x) => x.id === e.target.value);
    setF({ ...f, partner_id: p?.id ?? '', ...(p ? { company: p.name, contact: p.contact, email: p.email, phone: p.phone, city: p.city, source: f.source || 'Existing customer' } : {}) });
  };
  return (
    <Modal title={deal ? 'Edit deal' : 'New deal'} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy} onClick={() => run(() => (deal ? api.put(`/deals/${deal.id}`, f) : api.post('/deals', f)), onSaved)}>Save deal</button></>}>
      {error && <div className="error">{error}</div>}
      <div className="form-grid">
        {!quoted && (
          <Field label="Existing customer, if they are one" wide>
            <select value={f.partner_id ?? ''} onChange={choose}>
              <option value="">Not a customer yet</option>
              {(customers.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
        )}
        <Field label="Business name" wide><input value={f.company} onChange={set('company')} disabled={!!f.partner_id} /></Field>
        <Field label="What they want" wide><input value={f.title} onChange={set('title')} placeholder="House Blend for a new café" /></Field>
        <Field label="Contact person"><input value={f.contact} onChange={set('contact')} /></Field>
        <Field label="Town or city"><input value={f.city} onChange={set('city')} /></Field>
        <Field label="Email"><input type="email" value={f.email} onChange={set('email')} /></Field>
        <Field label="Phone"><input value={f.phone} onChange={set('phone')} /></Field>
        <Field label="How they found you">
          <select value={f.source} onChange={set('source')}><option value="">Choose one</option>{data.sources.map((s: string) => <option key={s}>{s}</option>)}</select>
        </Field>
        {!quoted && <Field label="Estimated value"><MoneyInput value={f.value} onChange={(v) => setF({ ...f, value: v })} /></Field>}
        <Field label="Next step"><input value={f.next_step} onChange={set('next_step')} /></Field>
        <Field label="Next step date"><input type="date" value={f.next_date ?? ''} onChange={set('next_date')} /></Field>
        <Field label="Notes" wide><textarea rows={2} value={f.notes} onChange={set('notes')} /></Field>
      </div>
    </Modal>
  );
}

function ContactModal({ deal, today, onClose, onSaved }: { deal: any; today: string; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ kind: 'call', date: today, note: '', next_step: '', next_date: '' });
  const { run, busy, error } = useAction();
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  return (
    <Modal title={`Contact with ${deal.company}`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy} onClick={() => run(() => api.post(`/deals/${deal.id}/contact`, f), onSaved)}>Save contact</button></>}>
      {error && <div className="error">{error}</div>}
      <div className="form-grid">
        <Field label="Type"><select value={f.kind} onChange={set('kind')}>{['call', 'email', 'meeting', 'note'].map((k) => <option key={k} value={k}>{KINDS[k]}</option>)}</select></Field>
        <Field label="Date"><input type="date" max={today} value={f.date} onChange={set('date')} /></Field>
        <Field label="What was said" wide><textarea rows={3} value={f.note} onChange={set('note')} autoFocus /></Field>
        <Field label="Next step"><input value={f.next_step} onChange={set('next_step')} placeholder="Send prices" /></Field>
        <Field label="Next step date"><input type="date" value={f.next_date} onChange={set('next_date')} /></Field>
      </div>
      <p className="small muted">The next step replaces the current one. Leave it empty if there is nothing to do.</p>
    </Modal>
  );
}

function QuoteModal({ deal, onClose, onSaved }: { deal: any; onClose: () => void; onSaved: () => void }) {
  const products = useApi<any[]>('/products');
  const [lines, setLines] = useState<any[]>([{ product_id: '', qty: '1', unit_price: 0 }]);
  const { run, busy, error } = useAction();
  const { money } = useFmt();
  const sold = (products.data ?? []).filter((p) => p.sale_price > 0);
  const set = (i: number, patch: any) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const total = lines.reduce((t, l) => t + Math.round((Number(l.qty) || 0) * l.unit_price), 0);
  return (
    <Modal title={`Quote for ${deal.company}`} wide onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy} onClick={() => run(() => api.post(`/deals/${deal.id}/quote`, { lines: lines.filter((l) => l.product_id).map((l) => ({ ...l, qty: Number(l.qty) })) }), onSaved)}>Create quote</button></>}>
      {error && <div className="error">{error}</div>}
      <div className="sheet">
        <table className="ledger">
          <thead><tr><th style={{ minWidth: 210 }}>Product</th><th className="r" style={{ width: 90 }}>Quantity</th><th className="r" style={{ width: 110 }}>Unit price</th><th className="r">Amount</th><th /></tr></thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i}>
                <td>
                  <select aria-label="Product" value={l.product_id} onChange={(e) => set(i, { product_id: e.target.value, unit_price: sold.find((p) => p.id === e.target.value)?.sale_price ?? 0 })}>
                    <option value="">Choose a product</option>
                    {sold.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </td>
                <td><input className="num" inputMode="decimal" aria-label="Quantity" value={l.qty} onChange={(e) => set(i, { qty: e.target.value })} /></td>
                <td><MoneyInput aria-label="Unit price" value={l.unit_price} onChange={(v) => set(i, { unit_price: v })} /></td>
                <td className="r nowrap">{money(Math.round((Number(l.qty) || 0) * l.unit_price))}</td>
                <td className="r">{lines.length > 1 && <button className="btn link" onClick={() => setLines(lines.filter((_, j) => j !== i))}>Remove</button>}</td>
              </tr>
            ))}
            <tr className="total"><td colSpan={3}>Total before tax</td><td className="r">{money(total)}</td><td /></tr>
          </tbody>
        </table>
      </div>
      <p><button className="btn small" onClick={() => setLines([...lines, { product_id: '', qty: '1', unit_price: 0 }])}>Add line</button></p>
    </Modal>
  );
}

function LostModal({ deal, reasons, onClose, onSaved }: { deal: any; reasons: string[]; onClose: () => void; onSaved: () => void }) {
  const [reason, setReason] = useState('');
  const { run, busy, error } = useAction();
  return (
    <Modal title="Mark as lost" onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy} onClick={() => run(() => api.post(`/deals/${deal.id}/lost`, { reason }), onSaved)}>Mark as lost</button></>}>
      {error && <div className="error">{error}</div>}
      <Field label="Why was it lost?">
        <select value={reason} onChange={(e) => setReason(e.target.value)}><option value="">Choose a reason</option>{reasons.filter((r) => r !== 'Order cancelled').map((r) => <option key={r}>{r}</option>)}</select>
      </Field>
      {deal.order_status === 'draft' && <p className="small muted">The quote {deal.order_number} will be cancelled too.</p>}
    </Modal>
  );
}
