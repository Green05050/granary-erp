// Sales orders and purchase orders share these pages; `kind` switches the wording.
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  Empty, ExportButton, Field, Loading, Modal, MoneyInput, Page, SearchBox, ShowMore, Status, Trace, api, date, dec, docName, invoiceStatus, pct, qty,
  useAction, useApi, useApp, useCan, useFmt, usePaged,
} from '../lib';

type Kind = 'sale' | 'purchase';
const words = (kind: Kind) =>
  kind === 'sale'
    ? { list: '/sales/orders', title: 'Sales orders', one: 'sales order', partner: 'Customer', partners: 'customer', move: 'Deliver', moved: 'Delivered', bill: 'Invoice', billed: 'Invoiced', draft: 'quote' }
    : { list: '/purchasing/orders', title: 'Purchase orders', one: 'purchase order', partner: 'Supplier', partners: 'supplier', move: 'Receive', moved: 'Received', bill: 'Bill', billed: 'Billed', draft: 'draft' };

const orderStatus = (o: any) => (o.status === 'draft' && o.kind === 'sale' ? 'quote' : o.status);

export function Orders({ kind }: { kind: Kind }) {
  const [filter, setFilter] = useState('open');
  const [search, setSearch] = useState('');
  const list = usePaged(`/orders?kind=${kind}&status=${filter}&q=${encodeURIComponent(search)}`);
  const { money } = useFmt();
  const nav = useNavigate();
  const can = useCan();
  const w = words(kind);
  const rows = list.rows ?? [];
  const progress = (o: any) => {
    if (o.status !== 'confirmed') return '';
    const moved = o.qty_stock ? o.qty_moved / o.qty_stock : 1;
    const billed = o.qty_total ? o.qty_invoiced / o.qty_total : 0;
    return `${w.moved} ${Math.round(moved * 100)}%, ${w.billed.toLowerCase()} ${Math.round(billed * 100)}%`;
  };
  return (
    <Page
      title={w.title}
      actions={<>
        <SearchBox onSearch={setSearch} label={`Search by number or ${w.partners}`} />
        <select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter" style={{ width: 'auto' }}>
          <option value="open">In progress</option><option value="done">Complete</option><option value="cancelled">Cancelled</option><option value="all">All</option>
        </select>
        <ExportButton name={kind === 'sale' ? 'sales-orders' : 'purchase-orders'} rows={async () => [
          ['Number', 'Date', w.partner, 'Status', 'Subtotal', 'Tax', 'Total'],
          ...(await list.all()).map((o) => [o.number, o.date, o.partner_name, orderStatus(o), dec(o.subtotal), dec(o.tax), dec(o.total)]),
        ]} />
        {can(kind === 'sale' ? 'sales' : 'purchasing') && <Link className="btn primary" to={`${w.list}/new`}>New {w.one}</Link>}
      </>}
      hint={kind === 'sale'
        ? <><b>Order to cash.</b> A quote becomes a confirmed order, the goods are delivered, the customer is invoiced, and the invoice is paid. Confirming an order promises stock but posts nothing; delivery and invoicing are what reach the ledgers.</>
        : <><b>Procure to pay.</b> A purchase order is confirmed, the goods are received into stock, the supplier's bill is matched against what arrived, and the bill is paid. You can only be billed for what you received: the three-way match.</>}
    >
      {list.error && <div className="error">{list.error}</div>}
      <div className="sheet">
        <table className="ledger">
          <thead><tr><th>Number</th><th>Date</th><th>{w.partner}</th><th>Progress</th><th className="r">Total</th><th>Status</th></tr></thead>
          <tbody>
            {rows.map((o) => (
              <tr key={o.id} className="click" onClick={() => nav(`/orders/${o.id}`)}>
                <td className="nowrap"><Link to={`/orders/${o.id}`} onClick={(e) => e.stopPropagation()}>{o.number}</Link></td>
                <td className="nowrap">{date(o.date)}</td>
                <td>{o.partner_name}</td>
                <td className="small muted">{progress(o)}</td>
                <td className="r">{money(o.total)}</td>
                <td><Status value={orderStatus(o)} /></td>
              </tr>
            ))}
          </tbody>
        </table>
        {!list.rows && !list.error && <p className="muted" style={{ padding: '0 14px' }}>Loading…</p>}
        {list.rows && !rows.length && <Empty title={`No ${w.title.toLowerCase()} here`}>{search ? 'Nothing matches that search.' : `Change the filter, or create a new ${w.one}.`}</Empty>}
      </div>
      <ShowMore list={list} noun="orders" />
    </Page>
  );
}

function Totals({ subtotal, tax }: { subtotal: number; tax: number }) {
  const { company } = useApp();
  const { money } = useFmt();
  return (
    <div className="totals">
      <div><span>Subtotal</span><span>{money(subtotal)}</span></div>
      <div><span>{company.tax_name}</span><span>{money(tax)}</span></div>
      <div className="grand"><span>Total</span><span>{money(subtotal + tax)}</span></div>
    </div>
  );
}

// ---------- Create or edit ----------

type Line = { product_id: string; qty: string; unit_price: number; description: string };

export function OrderForm({ kind: kindProp }: { kind?: Kind }) {
  const { id } = useParams();
  const [params] = useSearchParams();
  const app = useApp();
  const nav = useNavigate();
  const { money } = useFmt();
  const existing = useApi(id ? `/orders/${id}` : null);
  const kind: Kind | undefined = kindProp ?? existing.data?.order.kind;
  const partners = useApi<any[]>(kind ? `/partners?kind=${kind === 'sale' ? 'customer' : 'supplier'}` : null);
  const products = useApi<any[]>('/products');
  const [f, setF] = useState({ partner_id: params.get('partner') ?? '', date: app.today, due_date: '', notes: '' });
  const [lines, setLines] = useState<Line[]>([{ product_id: '', qty: '1', unit_price: 0, description: '' }]);
  const { run, busy, error } = useAction();

  useEffect(() => {
    const d = existing.data;
    if (!d) return;
    setF({ partner_id: d.order.partner_id, date: d.order.date, due_date: d.order.due_date ?? '', notes: d.order.notes });
    setLines(d.lines.map((l: any) => ({ product_id: l.product_id, qty: String(l.qty), unit_price: l.unit_price, description: l.description })));
  }, [existing.data]);

  if (!kind || !partners.data || !products.data) return <Loading error={existing.error || partners.error || products.error} />;
  const w = words(kind);
  const byId = new Map(products.data.map((p) => [p.id, p]));
  const options = products.data.filter((p) => (kind === 'sale' ? p.sale_price > 0 : !p.manufactured && (p.kind === 'stock' || p.purchase_price > 0)));
  const setLine = (i: number, patch: Partial<Line>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const pickProduct = (i: number, pid: string) => {
    const p = byId.get(pid);
    setLine(i, { product_id: pid, unit_price: p ? (kind === 'sale' ? p.sale_price : p.purchase_price) : 0, description: p?.name ?? '' });
  };

  let subtotal = 0, tax = 0;
  for (const l of lines) {
    const amount = Math.round((Number(l.qty) || 0) * l.unit_price);
    subtotal += amount;
    tax += Math.round(amount * (byId.get(l.product_id)?.tax_rate ?? 0));
  }

  const save = (confirm: boolean) =>
    run(async () => {
      const payload = { ...f, kind, confirm, lines: lines.filter((l) => l.product_id).map((l) => ({ ...l, qty: Number(l.qty) })) };
      const res = id ? await api.put(`/orders/${id}`, payload) : await api.post('/orders', payload);
      if (id && confirm) await api.post(`/orders/${id}/confirm`);
      return res;
    }, (res) => nav(`/orders/${res.id}`));

  return (
    <Page title={id ? `Edit ${existing.data.order.number}` : `New ${w.one}`} back={id ? [`/orders/${id}`, existing.data.order.number] : [w.list, w.title]}>
      {error && <div className="error">{error}</div>}
      <div className="form-grid" style={{ maxWidth: 900 }}>
        <Field label={w.partner}>
          <select value={f.partner_id} onChange={(e) => setF({ ...f, partner_id: e.target.value })}>
            <option value="">Choose a {w.partners}</option>
            {partners.data.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </Field>
        <Field label="Order date"><input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        <Field label={kind === 'sale' ? 'Wanted by' : 'Expected delivery'}><input type="date" value={f.due_date} onChange={(e) => setF({ ...f, due_date: e.target.value })} /></Field>
        <Field label="Notes" wide><input value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      </div>

      <div className="sheet" style={{ marginTop: 20 }}>
        <table className="ledger">
          <thead><tr><th style={{ minWidth: 240 }}>Product</th><th className="r" style={{ width: 110 }}>Quantity</th><th className="r" style={{ width: 130 }}>Unit price</th><th className="r">Tax</th><th className="r">Amount</th><th /></tr></thead>
          <tbody>
            {lines.map((l, i) => {
              const p = byId.get(l.product_id);
              return (
                <tr key={i}>
                  <td>
                    <select value={l.product_id} onChange={(e) => pickProduct(i, e.target.value)} aria-label="Product">
                      <option value="">Choose a product</option>
                      {options.map((o) => <option key={o.id} value={o.id}>{o.name} ({o.sku})</option>)}
                    </select>
                    {p?.kind === 'stock' && kind === 'sale' && (
                      <div className={'small ' + (p.on_hand - p.committed < Number(l.qty) ? 'neg' : 'muted')} style={{ marginTop: 3 }}>
                        {qty(p.on_hand)} in stock, {qty(Math.max(0, p.on_hand - p.committed))} not yet promised
                      </div>
                    )}
                  </td>
                  <td><input className="num" inputMode="decimal" value={l.qty} onChange={(e) => setLine(i, { qty: e.target.value })} aria-label="Quantity" /></td>
                  <td><MoneyInput value={l.unit_price} onChange={(v) => setLine(i, { unit_price: v })} aria-label="Unit price" /></td>
                  <td className="r nowrap" style={{ paddingTop: 15 }}>{p ? pct(p.tax_rate ?? 0) : ''}</td>
                  <td className="r nowrap" style={{ paddingTop: 15 }}>{money(Math.round((Number(l.qty) || 0) * l.unit_price))}</td>
                  <td className="r" style={{ paddingTop: 13 }}>{lines.length > 1 && <button className="btn link" onClick={() => setLines(lines.filter((_, j) => j !== i))}>Remove</button>}</td>
                </tr>
              );
            })}
            <tr><td colSpan={6}><button className="btn small" onClick={() => setLines([...lines, { product_id: '', qty: '1', unit_price: 0, description: '' }])}>Add line</button></td></tr>
          </tbody>
        </table>
      </div>
      <Totals subtotal={subtotal} tax={tax} />
      <p className="actions" style={{ marginTop: 18 }}>
        <button className="btn primary" disabled={busy} onClick={() => save(true)}>Save and confirm</button>
        <button className="btn" disabled={busy} onClick={() => save(false)}>Save as {w.draft}</button>
      </p>
    </Page>
  );
}

// ---------- Detail ----------

export function OrderDetail() {
  const { id } = useParams();
  const { data, error, reload } = useApi(`/orders/${id}`);
  const app = useApp();
  const { money } = useFmt();
  const [modal, setModal] = useState<'ship' | 'invoice' | null>(null);
  const action = useAction();
  const can = useCan();
  if (!data) return <Loading error={error} />;

  const o = data.order;
  const kind: Kind = o.kind;
  const w = words(kind);
  const lines: any[] = data.lines;
  const stockLines = lines.filter((l) => l.product_kind === 'stock');
  const toMove = stockLines.filter((l) => l.qty_moved < l.qty);
  const billable = lines.filter((l) => (l.product_kind === 'stock' ? l.qty_moved : l.qty) > l.qty_invoiced);
  const confirmed = o.status === 'confirmed';
  const act = (name: string, done: string) => action.run(() => api.post(`/orders/${id}/${name}`), () => { app.toast(done); reload(); });

  const frac = (num: number, den: number) => (den <= 0 ? 'done' : num >= den ? 'done' : num > 0 ? 'part' : 'todo');
  const movedState = o.status === 'draft' || o.status === 'cancelled' ? 'todo' : frac(stockLines.reduce((s, l) => s + l.qty_moved, 0), stockLines.reduce((s, l) => s + l.qty, 0));
  const billedState = o.status === 'draft' || o.status === 'cancelled' ? 'todo' : frac(lines.reduce((s, l) => s + l.qty_invoiced, 0), lines.reduce((s, l) => s + l.qty, 0));
  const desk = can(kind === 'sale' ? 'sales' : 'purchasing'); // the role that owns the order itself
  const originals = data.invoices.filter((i: any) => !i.is_credit);
  const invoiced = originals.reduce((s: number, i: any) => s + i.total, 0);
  const paid = originals.reduce((s: number, i: any) => s + i.paid, 0);
  const settled = originals.reduce((s: number, i: any) => s + i.paid + i.credited, 0); // paid, or cancelled by a credit note
  const paidState = billedState === 'done' && invoiced > 0 && settled >= invoiced ? 'done' : settled > 0 ? 'part' : 'todo';
  const steps: [string, string, string][] = [
    [kind === 'sale' ? 'Quote' : 'Draft', 'done', date(o.date)],
    ['Confirmed', o.status === 'draft' || o.status === 'cancelled' ? 'todo' : 'done', o.status === 'cancelled' ? 'Cancelled' : o.status === 'draft' ? 'Not yet' : kind === 'sale' ? 'Stock promised' : 'Sent to supplier'],
    [w.moved, movedState, data.shipments.length ? `${data.shipments.length} ${kind === 'sale' ? 'delivery' : 'receipt'}${data.shipments.length > 1 ? ' notes' : ' note'}` : 'Not yet'],
    [w.billed, billedState, originals.length ? money(invoiced) : 'Not yet'],
    ['Paid', paidState, settled ? (settled > paid ? `${money(paid)} paid, ${money(settled - paid)} credited` : money(paid)) : 'Not yet'],
  ];

  return (
    <Page
      title={<>{o.number} <span style={{ fontSize: 15, verticalAlign: 'middle', marginLeft: 6 }}><Status value={orderStatus(o)} /></span></>}
      sub={<><Link to={`/partners/${o.partner_id}`}>{o.partner_name}</Link>{o.due_date && <>, {kind === 'sale' ? 'wanted by' : 'expected'} {date(o.due_date)}</>}{o.notes && <>. {o.notes}</>}{data.deal && <>. From deal <Link to={`/crm/deals/${data.deal.id}`}>{data.deal.number}</Link></>}</>}
      back={[w.list, w.title]}
      actions={<>
        {o.status === 'draft' && desk && <Link className="btn" to={`/orders/${id}/edit`}>Edit</Link>}
        {o.status === 'draft' && desk && <button className="btn primary" disabled={action.busy} onClick={() => act('confirm', 'Order confirmed')}>Confirm order</button>}
        {confirmed && toMove.length > 0 && can('stock') && <button className="btn primary" onClick={() => setModal('ship')}>{w.move} goods</button>}
        {confirmed && billable.length > 0 && can('finance') && <button className={'btn' + (toMove.length && can('stock') ? '' : ' primary')} onClick={() => setModal('invoice')}>{kind === 'sale' ? 'Create invoice' : 'Record bill'}</button>}
        {desk && (o.status === 'draft' || confirmed) && !lines.some((l) => l.qty_moved > 0 || l.qty_invoiced > 0) && (
          <button className="btn danger" disabled={action.busy} onClick={() => act('cancel', 'Order cancelled')}>Cancel order</button>
        )}
      </>}
    >
      {action.error && <div className="error">{action.error}</div>}
      {app.hints && confirmed && (
        <div className="hint">
          <b>Next step:</b>{' '}
          {toMove.length > 0
            ? <>{kind === 'sale' ? 'the warehouse delivers the goods' : 'the warehouse receives the goods'}{can('stock') ? '.' : `. Your role (${app.user.role_label}) cannot do this, which is deliberate: sign in as Warehouse or General manager to continue.`}</>
            : billable.length > 0
              ? <>{kind === 'sale' ? 'accounts raises the invoice' : "accounts records the supplier's bill"}{can('finance') ? '.' : `. Your role (${app.user.role_label}) cannot do this: sign in as Accounts or General manager to continue.`}</>
              : 'nothing is waiting on this order.'}
        </div>
      )}
      <ol className="chain">
        {steps.map(([label, state, note]) => <li key={label} className={state}><b>{label}</b><span>{note}</span></li>)}
      </ol>

      <div className="sheet">
        <table className="ledger">
          <thead><tr><th>Product</th><th className="r">Ordered</th><th className="r">{w.moved}</th><th className="r">{w.billed}</th><th className="r">Unit price</th><th className="r">Tax</th><th className="r">Amount</th></tr></thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.id}>
                <td><Link to={`/inventory/products/${l.product_id}`}>{l.description}</Link><div className="small muted">{l.sku}</div></td>
                <td className="r nowrap">{qty(l.qty)} {l.uom}</td>
                <td className="r">{l.product_kind === 'stock' ? qty(l.qty_moved) : <span className="muted">n/a</span>}</td>
                <td className="r">{qty(l.qty_invoiced)}</td>
                <td className="r">{money(l.unit_price)}</td>
                <td className="r">{pct(l.tax_rate)}</td>
                <td className="r">{money(Math.round(l.qty * l.unit_price))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Totals subtotal={o.subtotal} tax={o.tax} />

      {(data.shipments.length > 0 || data.invoices.length > 0) && (
        <div className="cols section">
          <div>
            <h2 className="small muted" style={{ fontWeight: 500, marginBottom: 6 }}>{kind === 'sale' ? 'Deliveries' : 'Receipts'}</h2>
            <div className="sheet">
              <table className="ledger">
                <tbody>
                  {data.shipments.map((s: any) => (
                    <tr key={s.id}><td>{s.number}</td><td className="nowrap">{date(s.date)}</td><td className="r">{qty(s.qty)} units</td><td className="r">{money(s.value)} <span className="muted small">{kind === 'sale' ? 'cost' : 'value'}</span></td></tr>
                  ))}
                  {!data.shipments.length && <tr><td className="muted">None yet</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
          <div>
            <h2 className="small muted" style={{ fontWeight: 500, marginBottom: 6 }}>{kind === 'sale' ? 'Invoices' : 'Bills'}</h2>
            <div className="sheet">
              <table className="ledger">
                <tbody>
                  {data.invoices.map((i: any) => (
                    <tr key={i.id}>
                      <td><Link to={`/invoices/${i.id}`}>{i.number}</Link>{!!i.is_credit && <div className="small muted">{docName(i)}</div>}</td>
                      <td className="nowrap">{i.is_credit ? date(i.date) : `due ${date(i.due_date)}`}</td>
                      <td className={'r' + (i.is_credit ? ' neg' : '')}>{money(i.is_credit ? -i.total : i.total)}</td>
                      <td><Status value={invoiceStatus(i, data.today)} /></td>
                    </tr>
                  ))}
                  {!data.invoices.length && <tr><td className="muted">None yet</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      <Trace trace={data.trace} />

      {modal === 'ship' && <ShipModal kind={kind} order={o} lines={toMove} today={data.today} onClose={() => setModal(null)} onDone={() => { setModal(null); reload(); }} />}
      {modal === 'invoice' && <InvoiceModal kind={kind} order={o} lines={billable} today={data.today} onClose={() => setModal(null)} onDone={() => { setModal(null); reload(); }} />}
    </Page>
  );
}

function ShipModal({ kind, order, lines, today, onClose, onDone }: any) {
  const sale = kind === 'sale';
  const app = useApp();
  const [when, setWhen] = useState(today);
  const [qtys, setQtys] = useState<Record<string, string>>(() =>
    Object.fromEntries(lines.map((l: any) => [l.id, String(sale ? Math.max(0, Math.min(l.qty - l.qty_moved, Math.floor(l.on_hand))) : l.qty - l.qty_moved)])));
  const { run, busy, error } = useAction();
  const short = sale && lines.some((l: any) => l.on_hand < l.qty - l.qty_moved);
  return (
    <Modal title={sale ? `Deliver ${order.number}` : `Receive ${order.number}`} onClose={onClose} wide
      footer={<><button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy} onClick={() => run(
          () => api.post(`/orders/${order.id}/ship`, { date: when, qtys: Object.fromEntries(Object.entries(qtys).map(([k, v]) => [k, Number(v) || 0])) }),
          (r) => { app.toast(sale ? `Delivered on ${r.number}` : `Received on ${r.number}`); onDone(); })}>{sale ? 'Deliver goods' : 'Receive goods'}</button></>}>
      {error && <div className="error">{error}</div>}
      <p className="muted" style={{ marginTop: 0 }}>
        {sale
          ? 'Stock leaves the warehouse at its average cost. That cost moves from Inventory to Cost of goods sold.'
          : 'Stock arrives at the order price. Its value goes into Inventory, with a matching amount in Goods received not invoiced until the bill comes.'}
      </p>
      {short && <div className="hint" style={{ borderLeftColor: 'var(--amber)', background: 'var(--amber-wash)' }}>Some lines are short of stock. You can deliver what you have now and the rest later.</div>}
      <div className="form-grid" style={{ marginBottom: 12 }}><Field label="Date"><input type="date" value={when} onChange={(e) => setWhen(e.target.value)} /></Field></div>
      <div className="sheet">
        <table className="ledger">
          <thead><tr><th>Product</th><th className="r">Outstanding</th>{sale && <th className="r">In stock</th>}<th className="r" style={{ width: 120 }}>{sale ? 'Deliver now' : 'Receive now'}</th></tr></thead>
          <tbody>
            {lines.map((l: any) => (
              <tr key={l.id}>
                <td>{l.description}</td>
                <td className="r">{qty(l.qty - l.qty_moved)}</td>
                {sale && <td className={'r' + (l.on_hand < l.qty - l.qty_moved ? ' neg' : '')}>{qty(l.on_hand)}</td>}
                <td><input className="num" inputMode="decimal" value={qtys[l.id]} onChange={(e) => setQtys({ ...qtys, [l.id]: e.target.value })} aria-label={`Quantity of ${l.description}`} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Modal>
  );
}

function InvoiceModal({ kind, order, lines, today, onClose, onDone }: any) {
  const sale = kind === 'sale';
  const app = useApp();
  const { money } = useFmt();
  const nav = useNavigate();
  const [when, setWhen] = useState(today);
  const [ref, setRef] = useState('');
  const { run, busy, error } = useAction();
  let subtotal = 0, tax = 0;
  const rows = lines.map((l: any) => {
    const q = (l.product_kind === 'stock' ? l.qty_moved : l.qty) - l.qty_invoiced;
    const amount = Math.round(q * l.unit_price);
    subtotal += amount;
    tax += Math.round(amount * l.tax_rate);
    return { ...l, q, amount };
  });
  return (
    <Modal title={sale ? `Invoice ${order.number}` : `Record bill for ${order.number}`} onClose={onClose} wide
      footer={<><button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy} onClick={() => run(
          () => api.post(`/orders/${order.id}/invoice`, { date: when, partner_ref: ref }),
          (r) => { app.toast(`${r.number} created`); onDone(); nav(`/invoices/${r.id}`); })}>{sale ? 'Create invoice' : 'Record bill'}</button></>}>
      {error && <div className="error">{error}</div>}
      <p className="muted" style={{ marginTop: 0 }}>
        {sale
          ? 'Only goods already delivered are invoiced. The invoice records the sale and what the customer owes.'
          : "Only goods already received can be billed. The bill clears Goods received not invoiced and records what you owe the supplier."}
      </p>
      <div className="form-grid" style={{ marginBottom: 12 }}>
        <Field label={sale ? 'Invoice date' : 'Bill date'}><input type="date" value={when} onChange={(e) => setWhen(e.target.value)} /></Field>
        {!sale && <Field label="Supplier's invoice number"><input value={ref} onChange={(e) => setRef(e.target.value)} /></Field>}
        <Field label="Payment due"><input disabled value={`${order.terms_days} days after the date`} /></Field>
      </div>
      <div className="sheet">
        <table className="ledger">
          <thead><tr><th>Product</th><th className="r">Quantity</th><th className="r">Unit price</th><th className="r">Amount</th></tr></thead>
          <tbody>
            {rows.map((l: any) => <tr key={l.id}><td>{l.description}</td><td className="r">{qty(l.q)}</td><td className="r">{money(l.unit_price)}</td><td className="r">{money(l.amount)}</td></tr>)}
          </tbody>
        </table>
      </div>
      <Totals subtotal={subtotal} tax={tax} />
    </Modal>
  );
}
