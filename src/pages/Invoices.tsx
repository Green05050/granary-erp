// Customer invoices, supplier bills, and the credit notes that reverse them.
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  Empty, ExportButton, Field, Loading, Modal, MoneyInput, Page, SearchBox, ShowMore, Status, Trace, api, date, dec, docName, invoiceStatus, owing, pct, qty,
  useAction, useApi, useApp, useCan, useFmt, usePaged,
} from '../lib';

export function Invoices({ kind }: { kind: 'invoice' | 'bill' }) {
  const [filter, setFilter] = useState('open');
  const [search, setSearch] = useState('');
  const list = usePaged(`/invoices?kind=${kind}&status=${filter}&q=${encodeURIComponent(search)}`);
  const { money } = useFmt();
  const nav = useNavigate();
  const sale = kind === 'invoice';
  const rows = list.rows ?? [];
  const today = list.extra.today ?? '';
  return (
    <Page
      title={sale ? 'Customer invoices' : 'Supplier bills'}
      sub={filter !== 'paid' && list.total ? `${money(list.extra.outstanding)} outstanding across ${list.total} documents` : undefined}
      actions={<>
        <SearchBox onSearch={setSearch} label={`Search by number, order or ${sale ? 'customer' : 'supplier'}`} />
        <select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter" style={{ width: 'auto' }}>
          <option value="open">Unpaid</option><option value="overdue">Overdue</option><option value="paid">Paid</option>
          <option value="credits">{sale ? 'Credit notes' : 'Supplier credits'}</option><option value="all">All</option>
        </select>
        <ExportButton name={sale ? 'invoices' : 'bills'} rows={async () => [
          ['Number', 'Type', 'Date', 'Due', sale ? 'Customer' : 'Supplier', 'Order', 'Subtotal', 'Tax', 'Total', 'Owing', 'Status'],
          ...(await list.all()).map((i: any) => [i.number, docName(i), i.date, i.due_date, i.partner_name, i.order_number, dec(i.subtotal), dec(i.tax), dec(i.total), dec(i.owing), invoiceStatus(i, today)]),
        ]} />
      </>}
      hint={sale
        ? <><b>An invoice is where a sale becomes income.</b> It is created from a sales order once goods are delivered. Until it is paid, the amount sits in Accounts receivable. A posted invoice is never edited: to correct one, you issue a credit note against it.</>
        : <><b>A bill is a supplier's invoice to you.</b> It is recorded against a purchase order once goods are received. Until you pay it, the amount sits in Accounts payable. If goods go back, the supplier's credit reduces what you owe.</>}
    >
      {list.error && <div className="error">{list.error}</div>}
      <div className="sheet">
        <table className="ledger">
          <thead><tr><th>Number</th><th>Date</th><th>{sale ? 'Customer' : 'Supplier'}</th><th>Order</th><th>Due</th><th className="r">Total</th><th className="r">Owing</th><th>Status</th></tr></thead>
          <tbody>
            {rows.map((i: any) => (
              <tr key={i.id} className="click" onClick={() => nav(`/invoices/${i.id}`)}>
                <td className="nowrap"><Link to={`/invoices/${i.id}`} onClick={(e) => e.stopPropagation()}>{i.number}</Link>{!!i.is_credit && <div className="small muted">{docName(i)}</div>}</td>
                <td className="nowrap">{date(i.date)}</td>
                <td>{i.partner_name}</td>
                <td className="nowrap">{i.order_number}</td>
                <td className="nowrap">{i.is_credit ? '' : date(i.due_date)}</td>
                <td className={'r' + (i.is_credit ? ' neg' : '')}>{money(i.is_credit ? -i.total : i.total)}</td>
                <td className={'r' + (i.owing < 0 ? ' neg' : '')}>{money(i.owing)}</td>
                <td><Status value={invoiceStatus(i, today)} /></td>
              </tr>
            ))}
          </tbody>
        </table>
        {!list.rows && !list.error && <p className="muted" style={{ padding: '0 14px' }}>Loading…</p>}
        {list.rows && !rows.length && <Empty title="Nothing here">{search ? 'Nothing matches that search.' : sale ? 'Invoices are created from a delivered sales order.' : 'Bills are recorded from a received purchase order.'}</Empty>}
      </div>
      <ShowMore list={list} noun="documents" />
    </Page>
  );
}

export function InvoiceDetail() {
  const { id } = useParams();
  const { data, error, reload } = useApi(`/invoices/${id}`);
  const app = useApp();
  const can = useCan();
  const { money } = useFmt();
  const [modal, setModal] = useState<'pay' | 'credit' | null>(null);
  useEffect(() => setModal(null), [id]); // moving from an invoice to its credit note reuses this page
  if (!data) return <Loading error={error} />;
  const inv = data.invoice;
  const sale = inv.kind === 'invoice';
  const credit = !!inv.is_credit;
  const due = owing(inv);
  const creditable = !credit && data.lines.some((l: any) => l.qty > l.qty_credited);
  const us = (
    <div>
      <b>{app.company.name}</b>
      <div className="small muted" style={{ whiteSpace: 'pre-line' }}>{app.company.address}</div>
      {app.company.tax_number && <div className="small muted">{app.company.tax_name} no. {app.company.tax_number}</div>}
    </div>
  );
  const them = (
    <div>
      <b><Link to={`/partners/${inv.partner_id}`}>{inv.partner_name}</Link></b>
      <div className="small muted">{inv.partner_city}</div>
      <div className="small muted">{inv.partner_email}</div>
    </div>
  );
  const payLabel = credit ? (sale ? 'Record refund paid' : 'Record refund received') : sale ? 'Record payment received' : 'Pay this bill';
  return (
    <Page
      title={<>{inv.number} <span style={{ fontSize: 15, verticalAlign: 'middle', marginLeft: 6 }}><Status value={invoiceStatus(inv, data.today)} /></span></>}
      sub={credit
        ? <>{docName(inv)} {sale ? 'to' : 'from'} {inv.partner_name} against <Link to={`/invoices/${inv.credit_of}`}>{inv.credit_of_number}</Link>. Reason: {inv.reason}</>
        : <>{sale ? 'Invoice to' : 'Bill from'} {inv.partner_name} for <Link to={`/orders/${inv.order_id}`}>{inv.order_number}</Link></>}
      back={[sale ? '/sales/invoices' : '/purchasing/bills', sale ? 'Customer invoices' : 'Supplier bills']}
      actions={<>
        <button className="btn" onClick={() => window.print()}>Print</button>
        {creditable && can('finance') && <button className="btn" onClick={() => setModal('credit')}>{sale ? 'Credit or return' : 'Record supplier credit'}</button>}
        {due > 0 && can('finance') && <button className="btn primary" onClick={() => setModal('pay')}>{payLabel}</button>}
      </>}
    >
      <div className="paper">
        <div className="top">
          <div>
            <h2>{docName(inv)}</h2>
            <div className="muted">{inv.number}{inv.partner_ref && `, their reference ${inv.partner_ref}`}</div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div>Dated {date(inv.date)}</div>
            {!credit && <div className={inv.status === 'open' && inv.due_date < data.today ? 'neg' : ''}>Due {date(inv.due_date)}</div>}
          </div>
        </div>
        <div className="top">
          <div><div className="small muted">From</div>{sale ? us : them}</div>
          <div><div className="small muted">To</div>{sale ? them : us}</div>
        </div>
        <table className="ledger">
          <thead><tr><th>Description</th><th className="r">Quantity</th><th className="r">Unit price</th><th className="r">{app.company.tax_name}</th><th className="r">Amount</th></tr></thead>
          <tbody>
            {data.lines.map((l: any) => (
              <tr key={l.id}>
                <td>{l.description}
                  <div className="small muted">
                    {l.sku}
                    {credit && l.product_kind === 'stock' && (l.restocked ? (sale ? ', goods returned to stock' : ', goods sent back') : ', goods not returned')}
                    {!credit && l.qty_credited > 0 && `, ${qty(l.qty_credited)} credited`}
                  </div>
                </td>
                <td className="r nowrap">{qty(l.qty)} {l.uom}</td><td className="r">{money(l.unit_price)}</td><td className="r">{pct(l.tax_rate)}</td><td className="r">{money(l.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="totals">
          <div><span>Subtotal</span><span>{money(inv.subtotal)}</span></div>
          <div><span>{app.company.tax_name}</span><span>{money(inv.tax)}</span></div>
          <div className="grand"><span>{credit ? 'Total credit' : 'Total'}</span><span>{money(inv.total)}</span></div>
          {!credit && data.credits.map((c: any) => (
            <div key={c.id} className="muted"><span>Credit <Link to={`/invoices/${c.id}`}>{c.number}</Link></span><span>{money(-Math.min(c.total, c.paid))}</span></div>
          ))}
          {credit && inv.paid - data.payments.reduce((s: number, p: any) => s + p.amount, 0) > 0 && (
            <div className="muted"><span>Set against {inv.credit_of_number}</span><span>{money(-(inv.paid - data.payments.reduce((s: number, p: any) => s + p.amount, 0)))}</span></div>
          )}
          {data.payments.map((p: any) => <div key={p.id} className="muted"><span>{credit ? 'Refunded' : 'Paid'} {date(p.date)}</span><span>{money(-p.amount)}</span></div>)}
          {(inv.paid > 0 || inv.credited > 0 || credit) && <div style={{ fontWeight: 600 }}><span>{credit ? 'Still to refund' : 'Balance due'}</span><span>{money(due)}</span></div>}
        </div>
      </div>

      {!credit && data.credits.length > 0 && (
        <div className="section">
          <h2>{sale ? 'Credit notes' : 'Supplier credits'}</h2>
          <div className="sheet" style={{ marginTop: 12, maxWidth: 820 }}>
            <table className="ledger">
              <tbody>
                {data.credits.map((c: any) => (
                  <tr key={c.id}><td><Link to={`/invoices/${c.id}`}>{c.number}</Link></td><td className="nowrap">{date(c.date)}</td><td>{c.reason}</td><td className="r">{money(c.total)}</td>
                    <td><Status value={c.status === 'paid' ? 'settled' : 'refund'} /></td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <Trace trace={data.trace} />
      {modal === 'pay' && <PayModal invoice={inv} today={data.today} title={payLabel} onClose={() => setModal(null)} onDone={() => { setModal(null); reload(); }} />}
      {modal === 'credit' && <CreditModal invoice={inv} lines={data.lines} today={data.today} onClose={() => setModal(null)} />}
    </Page>
  );
}

function PayModal({ invoice, today, title, onClose, onDone }: any) {
  const app = useApp();
  const sale = invoice.kind === 'invoice';
  const moneyIn = sale !== !!invoice.is_credit;
  const [f, setF] = useState({ date: today, amount: owing(invoice), method: 'Bank transfer' });
  const { run, busy, error } = useAction();
  return (
    <Modal title={`${title}: ${invoice.number}`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy} onClick={() => run(() => api.post(`/invoices/${invoice.id}/pay`, f), (r) => { app.toast(`Payment ${r.number} recorded`); onDone(); })}>Record payment</button></>}>
      {error && <div className="error">{error}</div>}
      <p className="muted" style={{ marginTop: 0 }}>
        {moneyIn ? 'Money arrives in the bank, and the amount is no longer owed to you.' : 'Money leaves the bank, and you no longer owe it.'} Enter less than the full amount to part-pay.
      </p>
      <div className="form-grid">
        <Field label="Date"><input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        <Field label="Amount"><MoneyInput value={f.amount} onChange={(v) => setF({ ...f, amount: v })} /></Field>
        <Field label="Method">
          <select value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}><option>Bank transfer</option><option>Card</option><option>Cash</option><option>Cheque</option></select>
        </Field>
      </div>
    </Modal>
  );
}

const REASONS = ['Damaged in transit', 'Wrong item sent', 'Ordered too many', 'Faulty or short-dated', 'Price correction', 'Goodwill'];

function CreditModal({ invoice, lines, today, onClose }: any) {
  const app = useApp();
  const nav = useNavigate();
  const { money } = useFmt();
  const sale = invoice.kind === 'invoice';
  const [f, setF] = useState({ date: today, reason: REASONS[0], restock: true });
  const [qtys, setQtys] = useState<Record<number, string>>({});
  const { run, busy, error } = useAction();
  const open = lines.filter((l: any) => l.qty > l.qty_credited);
  const hasStock = open.some((l: any) => l.product_kind === 'stock');
  let subtotal = 0, tax = 0;
  for (const l of open) {
    const amount = Math.round((Number(qtys[l.id]) || 0) * l.unit_price);
    subtotal += amount;
    tax += Math.round(amount * l.tax_rate);
  }
  const total = subtotal + tax;
  const unpaid = owing(invoice);
  const refund = Math.max(0, total - unpaid);
  return (
    <Modal title={sale ? `Credit or return on ${invoice.number}` : `Supplier credit against ${invoice.number}`} onClose={onClose} wide
      footer={<><button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy || !total} onClick={() => run(
          () => api.post(`/invoices/${invoice.id}/credit`, { ...f, lines: open.map((l: any) => ({ line_id: l.id, qty: Number(qtys[l.id]) || 0 })) }),
          (r) => { app.toast(`${r.number} created`); onClose(); nav(`/invoices/${r.id}`); })}>{sale ? 'Issue credit note' : 'Record supplier credit'}</button></>}>
      {error && <div className="error">{error}</div>}
      <p className="muted" style={{ marginTop: 0 }}>
        {sale
          ? 'A posted invoice is never changed. A credit note reverses part or all of it: the sale and its tax come back out, and the customer owes less.'
          : 'A supplier credit reverses part or all of a bill, so you owe the supplier less.'}
      </p>
      <div className="form-grid" style={{ marginBottom: 12 }}>
        <Field label="Date"><input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        <Field label="Reason">
          <select value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })}>{REASONS.map((r) => <option key={r}>{r}</option>)}</select>
        </Field>
      </div>
      {hasStock && (
        <p>
          <label>
            <input type="checkbox" checked={f.restock} onChange={(e) => setF({ ...f, restock: e.target.checked })}/>{' '}
            {sale ? 'The goods are coming back into stock' : 'The goods are going back to the supplier'}
          </label>
          <span className="small muted" style={{ display: 'block', marginLeft: 22 }}>
            {f.restock
              ? (sale ? 'Stock goes up, at what the goods cost when they left. Untick this if they are being written off.' : 'Stock goes down. Untick this for a price reduction with nothing sent back.')
              : (sale ? 'Stock is not touched: the goods are lost or scrapped, so their cost stays in Cost of goods sold.' : 'Stock is not touched. The credit is treated as a reduction in cost.')}
          </span>
        </p>
      )}
      <div className="sheet">
        <table className="ledger">
          <thead><tr><th>Product</th><th className="r">{sale ? 'Invoiced' : 'Billed'}</th><th className="r">Already credited</th><th className="r" style={{ width: 120 }}>Credit now</th><th className="r">Amount</th></tr></thead>
          <tbody>
            {open.map((l: any) => (
              <tr key={l.id}>
                <td>{l.description}</td>
                <td className="r">{qty(l.qty)}</td>
                <td className="r">{l.qty_credited ? qty(l.qty_credited) : ''}</td>
                <td><input className="num" inputMode="decimal" placeholder="0" value={qtys[l.id] ?? ''} onChange={(e) => setQtys({ ...qtys, [l.id]: e.target.value })} aria-label={`Quantity of ${l.description} to credit`} /></td>
                <td className="r">{money(Math.round((Number(qtys[l.id]) || 0) * l.unit_price))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="totals">
        <div><span>{app.company.tax_name}</span><span>{money(tax)}</span></div>
        <div className="grand"><span>Total credit</span><span>{money(total)}</span></div>
      </div>
      {total > 0 && (
        <p className="small muted">
          {refund === 0 ? `All of it comes off the ${money(unpaid)} still unpaid.`
            : unpaid > 0 ? `${money(total - refund)} comes off what is unpaid. The other ${money(refund)} becomes a refund ${sale ? 'you owe the customer' : 'the supplier owes you'}.`
            : `This document is already settled, so the ${money(refund)} becomes a refund ${sale ? 'you owe the customer' : 'the supplier owes you'}.`}
        </p>
      )}
    </Modal>
  );
}
