import { Fragment, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  Empty, ExportButton, Field, Loading, Modal, MoneyInput, Page, SearchBox, ShowMore, Status, api, date, dec, pct, qty,
  useAction, useApi, useApp, useCan, useFmt, usePaged,
} from '../lib';
import { Grade } from './Suppliers';

const avgCost = (p: any) => (p.on_hand > 0 ? p.stock_value / p.on_hand : p.purchase_price);
const isLow = (p: any) => p.kind === 'stock' && p.reorder_point > 0 && p.on_hand + p.on_order < p.reorder_point;
const moveLabel: Record<string, string> = {
  delivery: 'Delivered to customer', receipt: 'Received from supplier', work_order: 'Production', adjustment: 'Adjustment',
  sale_return: 'Returned by customer', purchase_return: 'Sent back to supplier',
};

const blank = { sku: '', name: '', kind: 'stock', category: '', uom: 'each', sale_price: 0, purchase_price: 0, tax_code_id: '', supplier_id: '', expense_account_id: '', reorder_point: 0, reorder_qty: 0, lead_time_days: 7 };

function ProductModal({ product, onClose, onSaved }: { product: any; onClose: () => void; onSaved: (id?: string) => void }) {
  const app = useApp();
  const suppliers = useApi<any[]>('/partners?kind=supplier');
  const [f, setF] = useState<any>({ ...product, tax_code_id: product.tax_code_id || app.tax_codes[0]?.id || '' });
  const { run, busy, error } = useAction();
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const stock = f.kind === 'stock';
  return (
    <Modal title={f.id ? 'Edit product' : 'New product'} onClose={onClose} wide
      footer={<><button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy} onClick={() => run(() => (f.id ? api.put(`/products/${f.id}`, f) : api.post('/products', f)), (r) => onSaved(r.id))}>Save product</button></>}>
      {error && <div className="error">{error}</div>}
      <div className="form-grid">
        <Field label="Name" wide><input value={f.name} onChange={set('name')} autoFocus /></Field>
        <Field label="SKU (your code for it)"><input value={f.sku} onChange={set('sku')} /></Field>
        <Field label="Type">
          <select value={f.kind} onChange={set('kind')} disabled={!!f.id}>
            <option value="stock">Stock item: counted in the warehouse</option>
            <option value="service">Service: not stocked</option>
          </select>
        </Field>
        <Field label="Category"><input value={f.category} onChange={set('category')} /></Field>
        <Field label="Unit"><input value={f.uom} onChange={set('uom')} placeholder="each, kg, box…" /></Field>
        <Field label="Sale price, before tax"><MoneyInput value={f.sale_price} onChange={(v) => setF({ ...f, sale_price: v })} /></Field>
        <Field label="Purchase price, before tax"><MoneyInput value={f.purchase_price} onChange={(v) => setF({ ...f, purchase_price: v })} /></Field>
        <Field label={`${app.company.tax_name} rate`}>
          <select value={f.tax_code_id} onChange={set('tax_code_id')}>{app.tax_codes.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
        </Field>
        <Field label="Usual supplier">
          <select value={f.supplier_id ?? ''} onChange={set('supplier_id')}><option value="">None</option>{suppliers.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
        </Field>
        {stock ? (
          <>
            <Field label="Reorder when stock falls below"><input className="num" inputMode="decimal" value={f.reorder_point} onChange={set('reorder_point')} /></Field>
            <Field label="Usual reorder quantity"><input className="num" inputMode="decimal" value={f.reorder_qty} onChange={set('reorder_qty')} /></Field>
            <Field label="Days from ordering to arrival"><input className="num" inputMode="numeric" value={f.lead_time_days} onChange={set('lead_time_days')} /></Field>
          </>
        ) : (
          <Field label="Expense account when bought">
            <select value={f.expense_account_id ?? ''} onChange={set('expense_account_id')}>
              <option value="">Default expense account</option>
              {app.accounts.filter((a) => a.type === 'expense').map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
            </select>
          </Field>
        )}
      </div>
    </Modal>
  );
}

export function Products() {
  const { data, error, reload } = useApi<any[]>('/products');
  const [search, setSearch] = useState('');
  const [edit, setEdit] = useState<any>(null);
  const { money } = useFmt();
  const nav = useNavigate();
  const mine = useCan()('stock', 'purchasing');
  if (!data) return <Loading error={error} />;
  const rows = data.filter((p) => (p.name + p.sku + p.category).toLowerCase().includes(search.toLowerCase()));
  const categories = [...new Set(rows.map((p) => p.category || 'Uncategorised'))];
  const total = rows.reduce((s, p) => s + p.stock_value, 0);
  return (
    <Page
      title="Products"
      sub={`${rows.length} items, ${money(total)} of stock at average cost`}
      actions={<>
        <input className="search" placeholder="Search name or SKU" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search" />
        <ExportButton name="products" rows={() => [
          ['sku', 'name', 'type', 'category', 'unit', 'sale_price', 'purchase_price', 'tax_rate', 'supplier', 'reorder_point', 'reorder_qty', 'lead_time_days', 'on_hand', 'average_cost', 'stock_value'],
          ...rows.map((p) => [p.sku, p.name, p.kind, p.category, p.uom, dec(p.sale_price), dec(p.purchase_price), (p.tax_rate ?? 0) * 100, p.supplier_name ?? '',
            p.reorder_point, p.reorder_qty, p.lead_time_days, p.on_hand, dec(Math.round(avgCost(p))), dec(p.stock_value)]),
        ]} />
        {mine && <Link className="btn" to="/import">Import CSV</Link>}
        {mine && <button className="btn primary" onClick={() => setEdit(blank)}>New product</button>}
      </>}
      hint={<><b>The product list is master data for everything you buy, make and sell.</b> On hand is what is physically in the warehouse. Available subtracts what confirmed sales orders have promised. Average cost is recalculated every time stock is received, and it is the cost used when goods are sold.</>}
    >
      <div className="sheet">
        <table className="ledger">
          <thead><tr><th>Product</th><th className="r">On hand</th><th className="r">Available</th><th className="r">On order</th><th className="r">Avg cost</th><th className="r">Stock value</th><th className="r">Sale price</th><th className="r">Margin</th></tr></thead>
          <tbody>
            {categories.map((cat) => (
              <Fragment key={cat}>
                <tr className="group"><td colSpan={8}>{cat}</td></tr>
                {rows.filter((p) => (p.category || 'Uncategorised') === cat).map((p) => {
                  const cost = avgCost(p);
                  return (
                    <tr key={p.id} className="click" onClick={() => nav(`/inventory/products/${p.id}`)}>
                      <td><Link to={`/inventory/products/${p.id}`} onClick={(e) => e.stopPropagation()}>{p.name}</Link><div className="small muted">{p.sku}{p.manufactured ? ', made in-house' : ''}</div></td>
                      {p.kind === 'stock' ? (
                        <>
                          <td className="r nowrap">{qty(p.on_hand)} {isLow(p) && <Status value="low" />}</td>
                          <td className={'r' + (p.on_hand - p.committed < 0 ? ' neg' : '')}>{qty(p.on_hand - p.committed)}</td>
                          <td className="r">{p.on_order ? qty(p.on_order) : ''}</td>
                          <td className="r">{cost ? money(Math.round(cost)) : <span className="muted">—</span>}</td>
                          <td className="r">{money(p.stock_value)}</td>
                        </>
                      ) : <td colSpan={5} className="muted">Service, not stocked</td>}
                      <td className="r">{p.sale_price ? money(p.sale_price) : ''}</td>
                      <td className="r">{p.sale_price && p.kind === 'stock' && cost ? pct(Math.round(((p.sale_price - cost) / p.sale_price) * 100) / 100) : ''}</td>
                    </tr>
                  );
                })}
              </Fragment>
            ))}
          </tbody>
        </table>
        {!rows.length && <Empty title="No products yet">Add the things you buy, make and sell.</Empty>}
      </div>
      {edit && <ProductModal product={edit} onClose={() => setEdit(null)} onSaved={(id) => { setEdit(null); id ? nav(`/inventory/products/${id}`) : reload(); }} />}
    </Page>
  );
}

export function ProductDetail() {
  const { id } = useParams();
  const { data, error, reload } = useApi(`/products/${id}`);
  const [edit, setEdit] = useState(false);
  const [adjust, setAdjust] = useState(false);
  const { money } = useFmt();
  const can = useCan();
  if (!data) return <Loading error={error} />;
  const p = data.product;
  const stock = p.kind === 'stock';
  let running = p.on_hand;
  const moves = data.moves.map((m: any) => {
    const after = running;
    running = Math.round((running - m.qty) * 1000) / 1000;
    return { ...m, after };
  });
  return (
    <Page title={p.name} sub={`${p.sku}${p.category ? ', ' + p.category : ''}${p.supplier_name ? ', supplied by ' + p.supplier_name : ''}`} back={['/inventory/products', 'Products']}
      actions={<>
        {stock && can('stock') && <button className="btn" onClick={() => setAdjust(true)}>Adjust stock</button>}
        {can('stock', 'purchasing') && <button className="btn" onClick={() => setEdit(true)}>Edit</button>}
      </>}>
      <dl className="facts">
        {stock && <div><dt>On hand</dt><dd className="big">{qty(p.on_hand)} <small>{p.uom}</small></dd></div>}
        {stock && <div><dt>Promised to customers</dt><dd className="big">{qty(p.committed)}</dd></div>}
        {stock && <div><dt>On order</dt><dd className="big">{qty(p.on_order)}</dd></div>}
        {stock && <div><dt>Average cost</dt><dd className="big">{money(Math.round(avgCost(p)))}<small>{money(p.stock_value)} in total</small></dd></div>}
        <div><dt>Sale price</dt><dd className="big">{p.sale_price ? money(p.sale_price) : '—'}<small>{p.tax_name}</small></dd></div>
        {stock && <div><dt>Reorder point</dt><dd className="big">{qty(p.reorder_point)}<small>then order {qty(p.reorder_qty)}</small></dd></div>}
      </dl>

      {(data.bom || data.used_in.length > 0) && (
        <div className="cols section">
          {data.bom && (
            <div>
              <h2 className="small muted" style={{ fontWeight: 500, marginBottom: 6 }}>Made from (per {qty(data.bom.output_qty)} {p.uom})</h2>
              <div className="sheet">
                <table className="ledger">
                  <tbody>
                    {data.bom.lines.map((l: any) => (
                      <tr key={l.id}><td><Link to={`/inventory/products/${l.component_id}`}>{l.name}</Link></td><td className="r nowrap">{qty(l.qty)} {l.uom}</td><td className="r">{money(Math.round(l.unit_cost * l.qty))}</td></tr>
                    ))}
                    <tr className="total"><td colSpan={2}>Cost to make one</td><td className="r">{money(Math.round(data.bom.unit_cost))}</td></tr>
                  </tbody>
                </table>
              </div>
            </div>
          )}
          {data.used_in.length > 0 && (
            <div>
              <h2 className="small muted" style={{ fontWeight: 500, marginBottom: 6 }}>Used in</h2>
              <div className="sheet">
                <table className="ledger"><tbody>
                  {data.used_in.map((u: any) => <tr key={u.id}><td><Link to={`/inventory/products/${u.id}`}>{u.name}</Link></td><td className="r nowrap">{qty(u.qty)} {p.uom} each</td></tr>)}
                </tbody></table>
              </div>
            </div>
          )}
        </div>
      )}

      {data.plan && <DemandPanel plan={data.plan} />}

      {!p.manufactured && (data.sourcing || can('purchasing', 'stock')) && (
        <Sources product={p} sourcing={data.sourcing} onChanged={reload} />
      )}

      {stock && (
        <div className="section">
          <h2>Stock card</h2>
          <p className="lead">Every movement of this product, newest first. Quantity on hand is simply the sum of these lines.</p>
          <div className="sheet">
            <table className="ledger">
              <thead><tr><th>Date</th><th>What happened</th><th>Document</th><th className="r">Quantity</th><th className="r">Value</th><th className="r">On hand after</th></tr></thead>
              <tbody>
                {moves.map((m: any) => (
                  <tr key={m.id}>
                    <td className="nowrap">{date(m.date)}</td>
                    <td>{moveLabel[m.ref_type] ?? m.ref_type}{m.note && <span className="muted">, {m.note}</span>}</td>
                    <td className="nowrap">{m.root_type === 'order' ? <Link to={`/orders/${m.root_id}`}>{m.ref_number}</Link> : m.root_type === 'work_order' ? <Link to={`/production/work-orders/${m.root_id}`}>{m.ref_number}</Link> : m.ref_number}</td>
                    <td className={'r' + (m.qty < 0 ? ' neg' : '')}>{m.qty > 0 ? '+' : ''}{qty(m.qty)}</td>
                    <td className="r">{money(m.value)}</td>
                    <td className="r">{qty(m.after)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!moves.length && <Empty title="No movements yet">Receive a purchase order or adjust stock to bring this product in.</Empty>}
          </div>
        </div>
      )}
      {edit && <ProductModal product={p} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); reload(); }} />}
      {adjust && <AdjustModal product={p} onClose={() => setAdjust(false)} onDone={() => { setAdjust(false); reload(); }} />}
    </Page>
  );
}

function AdjustModal({ product, onClose, onDone }: any) {
  const app = useApp();
  const [counted, setCounted] = useState(String(product.on_hand));
  const [reason, setReason] = useState('Stock count');
  const [cost, setCost] = useState<number>(Math.round(avgCost(product)));
  const { run, busy, error } = useAction();
  const delta = Math.round((Number(counted) - product.on_hand) * 1000) / 1000;
  return (
    <Modal title={`Adjust stock of ${product.name}`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy || !delta} onClick={() => run(
          () => api.post('/stock/adjust', { product_id: product.id, qty: delta, reason, date: app.today, unit_cost: delta > 0 ? cost : undefined }),
          () => { app.toast('Stock adjusted'); onDone(); })}>Post adjustment</button></>}>
      {error && <div className="error">{error}</div>}
      <p className="muted" style={{ marginTop: 0 }}>Use this after a stock count, or for breakages and samples. The difference in value is posted to the Stock adjustments account.</p>
      <div className="form-grid">
        <Field label={`Counted quantity (system says ${qty(product.on_hand)})`}><input className="num" inputMode="decimal" value={counted} onChange={(e) => setCounted(e.target.value)} autoFocus /></Field>
        <Field label="Reason"><input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        {delta > 0 && <Field label="Cost per unit for the extra stock"><MoneyInput value={cost} onChange={setCost} /></Field>}
      </div>
      <p>{delta ? <>This will {delta > 0 ? 'add' : 'remove'} <b>{qty(Math.abs(delta))} {product.uom}</b>.</> : 'No change.'}</p>
    </Modal>
  );
}

export function Movements() {
  const [search, setSearch] = useState('');
  const list = usePaged(`/stock/moves?q=${encodeURIComponent(search)}`, 100);
  const { money } = useFmt();
  const rows = list.rows ?? [];
  return (
    <Page title="Stock movements" sub={list.rows ? `${list.total} lines in the stock ledger${search ? ' match' : ''}` : undefined}
      actions={<>
        <SearchBox onSearch={setSearch} label="Search by product or document" />
        <ExportButton name="stock-movements" rows={async () => [
          ['Date', 'SKU', 'Product', 'What happened', 'Document', 'Quantity', 'Value'],
          ...(await list.all()).map((m) => [m.date, m.sku, m.product_name, moveLabel[m.ref_type] ?? m.ref_type, m.ref_number, m.qty, dec(m.value)]),
        ]} />
      </>}
      hint={<><b>This is the stock ledger.</b> Stock never changes by someone typing a new number. It changes only by a movement, and each movement names the document that caused it, so the quantity on hand can always be explained.</>}>
      {list.error && <div className="error">{list.error}</div>}
      <div className="sheet">
        <table className="ledger">
          <thead><tr><th>Date</th><th>Product</th><th>What happened</th><th>Document</th><th className="r">Quantity</th><th className="r">Value</th></tr></thead>
          <tbody>
            {rows.map((m) => (
              <tr key={m.id}>
                <td className="nowrap">{date(m.date)}</td>
                <td><Link to={`/inventory/products/${m.product_id}`}>{m.product_name}</Link></td>
                <td>{moveLabel[m.ref_type] ?? m.ref_type}</td>
                <td className="nowrap">{m.root_type === 'order' ? <Link to={`/orders/${m.root_id}`}>{m.ref_number}</Link> : m.root_type === 'work_order' ? <Link to={`/production/work-orders/${m.root_id}`}>{m.ref_number}</Link> : m.ref_number}</td>
                <td className={'r nowrap' + (m.qty < 0 ? ' neg' : '')}>{m.qty > 0 ? '+' : ''}{qty(m.qty)} {m.uom}</td>
                <td className="r">{money(m.value)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {list.rows && !rows.length && <Empty title={search ? 'Nothing matches that search' : 'No stock has moved yet'} />}
      </div>
      <ShowMore list={list} noun="movements" />
    </Page>
  );
}

// ---------- Demand forecast ----------

function Spark({ weekly, forecast }: { weekly: number[]; forecast: number }) {
  const max = Math.max(1, forecast, ...weekly);
  return (
    <svg viewBox={`0 0 ${weekly.length * 6 + 10} 24`} width={weekly.length * 6 + 10} height="24" role="img" aria-label={`Weekly demand, most recent ${weekly[weekly.length - 1]}`} style={{ display: 'block' }}>
      {weekly.map((d, i) => <rect key={i} x={i * 6} y={24 - (d / max) * 22} width="4" height={Math.max(d ? 1 : 0, (d / max) * 22)} fill="#9cc4b1" />)}
      <rect x={weekly.length * 6 + 3} y={24 - (forecast / max) * 22} width="5" height={Math.max(forecast ? 1 : 0, (forecast / max) * 22)} fill="var(--green)" />
    </svg>
  );
}

const METHOD_NOTES: Record<string, string> = {
  naive: 'Next week will be the same as last week',
  moving_average: 'The average of the last four weeks',
  smoothing: 'A weighted average where recent weeks count for more',
  holt: 'Smoothing that also follows a trend up or down',
};

const coverText = (days: number | null) => (days == null ? 'No demand' : days > 365 ? 'Over a year' : `${days} days`);

/** On a product page: twelve weeks of demand, the forecast, and how the suggested reorder point is worked out. */
function DemandPanel({ plan }: { plan: any }) {
  const W = 640, H = 190, bottom = 24, top = 16;
  const bars = [...plan.weekly, plan.forecast];
  const max = Math.max(1, ...bars);
  const band = (W - 16) / bars.length;
  const y = (v: number) => top + (H - top - bottom) * (1 - v / max);
  const s = plan.suggested;
  const leadDemand = s.reorder_point - s.safety_stock;
  return (
    <div className="section">
      <h2>Demand and forecast</h2>
      <p className="lead">
        Demand is what was delivered to customers or used in production each week, less anything returned. Four forecasting methods
        are tested on this history, and the one that would have predicted it best is used. Here that is <b>{plan.method_label.toLowerCase()}</b>.
      </p>
      <div className="cols wide-left">
        <div className="sheet">
          <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Weekly demand for the last twelve weeks and the forecast for next week" style={{ width: '100%', display: 'block' }}>
            <line x1="8" x2={W - 8} y1={y(0)} y2={y(0)} stroke="var(--ink)" strokeWidth="1.2" />
            {bars.map((d: number, i: number) => {
              const isForecast = i === bars.length - 1;
              const x = 8 + band * i + band * 0.18;
              return (
                <g key={i}>
                  <rect x={x} y={y(d)} width={band * 0.64} height={y(0) - y(d)} fill={isForecast ? 'var(--green)' : '#9cc4b1'}>
                    <title>{isForecast ? `Forecast for next week: ${qty(d)}` : `${bars.length - 1 - i} weeks ago: ${qty(d)}`}</title>
                  </rect>
                  {(isForecast || d === Math.max(...plan.weekly)) && d > 0 && <text x={x + band * 0.32} y={y(d) - 4} textAnchor="middle">{qty(Math.round(d))}</text>}
                </g>
              );
            })}
            <text x="8" y={H - 7}>12 weeks ago</text>
            <text x={W - 8 - band * 1.5} y={H - 7} textAnchor="end">Last week</text>
            <text x={W - 8} y={H - 7} textAnchor="end">Forecast</text>
          </svg>
        </div>
        <dl className="facts" style={{ gridTemplateColumns: '1fr 1fr' }}>
          <div><dt>Forecast</dt><dd className="big">{qty(plan.forecast)}<small>{plan.uom} a week, give or take {qty(plan.error)}</small></dd></div>
          <div><dt>Stock will last</dt><dd className="big">{coverText(s.cover_days)}</dd></div>
          <div><dt>Lead time</dt><dd className="big">{plan.lead_time_days}<small>days from order to arrival</small></dd></div>
          <div><dt>Suggested reorder point</dt><dd className="big">{qty(s.reorder_point)}<small>now set to {qty(plan.reorder_point)}</small></dd></div>
        </dl>
      </div>
      <div className="sheet" style={{ marginTop: 12, maxWidth: 640 }}>
        <table className="ledger">
          <thead><tr><th>Method</th><th className="r">Typical miss a week</th><th className="r">Its forecast</th><th /></tr></thead>
          <tbody>
            {plan.scores.map((m: any) => (
              <tr key={m.method} className={m.method === plan.method ? 'total' : ''}>
                <td>{m.label}<div className="small muted">{METHOD_NOTES[m.method]}</div></td>
                <td className="r">{qty(m.error)}</td>
                <td className="r">{qty(m.forecast)}</td>
                <td>{m.method === plan.method && <Status value="ok" label="Used" />}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="lead" style={{ marginTop: 12 }}>
        The miss is measured by forecasting each past week from the weeks before it and comparing with what happened. A more complicated
        method has to beat a simpler one by a clear margin to be chosen, because with only twelve weeks of history a small win is usually luck.
      </p>
      <p className="lead" style={{ marginTop: 12 }}>
        <b>How the suggestion is worked out:</b> about {qty(leadDemand)} {plan.uom} will sell during the {plan.lead_time_days}-day wait for a delivery.
        Add {qty(s.safety_stock)} of safety stock, sized so stock lasts in {Math.round(plan.service_level * 100)}% of order cycles given how much demand
        varies, and you should reorder when stock falls to {qty(s.reorder_point)}. Ordering {qty(s.reorder_qty)} covers {plan.cover_days} days.{' '}
        <Link to="/inventory/reorder">Review all products</Link>
      </p>
    </div>
  );
}

export function Reorder() {
  const [tab, setTab] = useState<'now' | 'plan'>('now');
  return (
    <Page title="Reorder and forecast"
      hint={tab === 'now'
        ? <><b>Replenishment planning.</b> A product appears here when stock on hand plus stock already on its way is below its reorder point. Bought items become draft purchase orders, one per supplier. Items you make become planned work orders. Larger systems call this MRP.</>
        : <><b>Where reorder points should come from.</b> A reorder point typed in once goes stale as demand changes. Here each one is recalculated from the last twelve weeks of demand, the supplier's lead time, and a safety margin for how unpredictable the product is.</>}>
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'now'} className={tab === 'now' ? 'on' : ''} onClick={() => setTab('now')}>To order now</button>
        <button role="tab" aria-selected={tab === 'plan'} className={tab === 'plan' ? 'on' : ''} onClick={() => setTab('plan')}>Forecast and reorder points</button>
      </div>
      {tab === 'now' ? <OrderNow /> : <Planning />}
    </Page>
  );
}

function OrderNow() {
  const { data, error, reload } = useApi<any[]>('/products');
  const app = useApp();
  const mine = useCan()('purchasing', 'stock');
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const { run, busy, error: actionError } = useAction();
  const nav = useNavigate();
  if (!data) return <Loading error={error} />;
  const low = data.filter(isLow);
  const suggested = (p: any) => Math.max(p.reorder_qty, Math.ceil(p.reorder_point - p.on_hand - p.on_order));
  const amount = (p: any) => Number(amounts[p.id] ?? suggested(p));
  const chosen = low.filter((p) => picked[p.id] ?? true);
  return (
    <>
      {actionError && <div className="error">{actionError}</div>}
      {low.length > 0 && mine && (
        <p className="actions">
          <button className="btn primary" disabled={busy || !chosen.length} onClick={() => run(
            () => api.post('/stock/reorder', { items: chosen.map((p) => ({ product_id: p.id, qty: amount(p) })) }),
            (r) => { app.toast(`Created ${r.created.map((c: any) => c.number).join(', ')}`); reload(); if (r.created.length === 1 && r.created[0].type === 'purchase') nav(`/orders/${r.created[0].id}`); })}>
            Create orders for {chosen.length} selected
          </button>
          <span className="muted small">{low.length} {low.length === 1 ? 'product is' : 'products are'} below the reorder point.</span>
        </p>
      )}
      <div className="sheet">
        {low.length > 0 && (
          <table className="ledger">
            <thead><tr><th /><th>Product</th><th className="r">On hand</th><th className="r">Promised</th><th className="r">On its way</th><th className="r">Reorder point</th><th className="r" style={{ width: 120 }}>Order</th><th>How</th></tr></thead>
            <tbody>
              {low.map((p) => (
                <tr key={p.id}>
                  <td className="narrow"><input type="checkbox" checked={picked[p.id] ?? true} onChange={(e) => setPicked({ ...picked, [p.id]: e.target.checked })} aria-label={`Reorder ${p.name}`} /></td>
                  <td><Link to={`/inventory/products/${p.id}`}>{p.name}</Link><div className="small muted">{p.sku}</div></td>
                  <td className="r neg">{qty(p.on_hand)}</td>
                  <td className="r">{qty(p.committed)}</td>
                  <td className="r">{qty(p.on_order)}</td>
                  <td className="r">{qty(p.reorder_point)}</td>
                  <td><input className="num" inputMode="decimal" value={amounts[p.id] ?? String(suggested(p))} onChange={(e) => setAmounts({ ...amounts, [p.id]: e.target.value })} aria-label="Quantity to order" /></td>
                  <td className="small">{p.manufactured ? 'Make it: work order' : p.supplier_name ? `Buy from ${p.supplier_name}` : <span className="neg">No supplier set</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {!low.length && <Empty title="Nothing needs reordering">Every product is above its reorder point, counting what is already on its way.</Empty>}
      </div>
    </>
  );
}

function Planning() {
  const { data, error, reload } = useApi<any[]>('/stock/forecast');
  const app = useApp();
  const mine = useCan()('stock', 'purchasing');
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const { run, busy, error: actionError } = useAction();
  if (!data) return <Loading error={error} />;
  const differs = (r: any) => r.suggested.reorder_point !== r.reorder_point || r.suggested.reorder_qty !== r.reorder_qty;
  const chosen = data.filter((r) => picked[r.id]);
  const changed = data.filter(differs);
  return (
    <>
      {actionError && <div className="error">{actionError}</div>}
      <p className="actions">
        {mine && (
          <button className="btn primary" disabled={busy || !chosen.length} onClick={() => run(
            () => api.post('/stock/forecast/apply', { product_ids: chosen.map((r) => r.id) }),
            (r) => { app.toast(`Reorder points updated for ${r.updated} ${r.updated === 1 ? 'product' : 'products'}`); setPicked({}); reload(); })}>
            Use suggested reorder points for {chosen.length} selected
          </button>
        )}
        {mine && <button className="btn" onClick={() => setPicked(Object.fromEntries(changed.map((r) => [r.id, true])))}>Select the {changed.length} that differ</button>}
        <ExportButton name="demand-forecast" rows={() => [
          ['SKU', 'Product', 'Forecast per week', 'Forecast error', 'Method', 'Lead time days', 'Safety stock', 'Current reorder point', 'Suggested reorder point', 'Suggested order quantity', 'Days of cover', ...data[0].weekly.map((_: number, i: number) => `Week -${12 - i}`)],
          ...data.map((r) => [r.sku, r.name, r.forecast, r.error, r.method_label, r.lead_time_days, r.suggested.safety_stock, r.reorder_point, r.suggested.reorder_point, r.suggested.reorder_qty, r.suggested.cover_days ?? '', ...r.weekly]),
        ]} />
        <span className="muted small">Planned for a {Math.round((data[0]?.service_level ?? 0.95) * 100)}% service level, ordering {data[0]?.cover_days ?? 28} days of demand at a time.</span>
      </p>
      <div className="sheet">
        <table className="ledger">
          <thead><tr><th /><th>Product</th><th>Last 12 weeks</th><th className="r">Forecast a week</th><th>Method</th><th className="r">Lead time</th><th className="r">Safety stock</th><th className="r">Reorder point</th><th className="r">Order quantity</th><th className="r">Stock will last</th></tr></thead>
          <tbody>
            {data.map((r) => (
              <tr key={r.id}>
                <td className="narrow">{mine && <input type="checkbox" checked={!!picked[r.id]} onChange={(e) => setPicked({ ...picked, [r.id]: e.target.checked })} aria-label={`Use the suggestion for ${r.name}`} />}</td>
                <td><Link to={`/inventory/products/${r.id}`}>{r.name}</Link><div className="small muted">{r.sku}</div></td>
                <td><Spark weekly={r.weekly} forecast={r.forecast} /></td>
                <td className="r nowrap">{qty(r.forecast)} <span className="muted small">± {qty(r.error)}</span></td>
                <td className="small">{r.method_label}</td>
                <td className="r nowrap">{r.lead_time_days} days</td>
                <td className="r">{qty(r.suggested.safety_stock)}</td>
                <td className="r nowrap">{r.suggested.reorder_point === r.reorder_point ? qty(r.reorder_point) : <><span className="muted">{qty(r.reorder_point)} to</span> <b>{qty(r.suggested.reorder_point)}</b></>}</td>
                <td className="r nowrap">{r.suggested.reorder_qty === r.reorder_qty ? qty(r.reorder_qty) : <><span className="muted">{qty(r.reorder_qty)} to</span> <b>{qty(r.suggested.reorder_qty)}</b></>}</td>
                <td className={'r nowrap' + (r.suggested.cover_days != null && r.suggested.cover_days < r.lead_time_days ? ' neg' : '')}>{coverText(r.suggested.cover_days)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!data.length && <Empty title="No stock products yet" />}
      </div>
    </>
  );
}

// ---------- Suppliers and prices for one product ----------

function Sources({ product, sourcing, onChanged }: { product: any; sourcing: any; onChanged: () => void }) {
  const { money } = useFmt();
  const can = useCan();
  const app = useApp();
  const [edit, setEdit] = useState(false);
  const { run, busy, error } = useAction();
  const options: any[] = sourcing?.options ?? [];
  const use = (o: any) => run(() => api.post(`/products/${product.id}/sources/use`, { supplier_id: o.supplier_id }), () => { app.toast(`${product.name} will now be bought from ${o.supplier_name}`); onChanged(); });
  return (
    <div className="section">
      <h2>Suppliers and prices</h2>
      <p className="lead">
        Who can supply this, at what price and how quickly. The score comes from each supplier's delivery record.{' '}
        {sourcing && options.length > 1 && <>Recommended: <b>{options.find((o) => o.recommended)?.supplier_name}</b>. {sourcing.reason}</>}
      </p>
      {error && <div className="error">{error}</div>}
      <div className="sheet" style={{ maxWidth: 760 }}>
        {options.length > 0 && (
          <table className="ledger">
            <thead><tr><th>Supplier</th><th className="r">Price</th><th className="r">Lead time</th><th>Record</th><th /></tr></thead>
            <tbody>
              {options.map((o) => (
                <tr key={o.supplier_id}>
                  <td><Link to={`/partners/${o.supplier_id}`}>{o.supplier_name}</Link>{o.current && <div className="small muted">Bought from here now</div>}</td>
                  <td className="r nowrap">{money(o.price)}</td>
                  <td className="r nowrap">{o.lead_time_days} days</td>
                  <td className="nowrap"><Grade score={o.score} grade={o.grade} /></td>
                  <td className="r">{!o.current && can('purchasing') && <button className="btn link" disabled={busy} onClick={() => use(o)}>Buy from here</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {!options.length && <Empty title="No supplier prices on file">Add the suppliers that can provide this product to compare them.</Empty>}
      </div>
      {can('purchasing', 'stock') && <p><button className="btn" onClick={() => setEdit(true)}>Edit suppliers and prices</button></p>}
      {edit && <SourcesModal product={product} options={options} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); onChanged(); }} />}
    </div>
  );
}

function SourcesModal({ product, options, onClose, onSaved }: { product: any; options: any[]; onClose: () => void; onSaved: () => void }) {
  const { data: suppliers } = useApi<any[]>('/partners?kind=supplier');
  const [rows, setRows] = useState<any[]>(options.length ? options.map((o) => ({ supplier_id: o.supplier_id, price: o.price, lead_time_days: String(o.lead_time_days) })) : [{ supplier_id: '', price: product.purchase_price, lead_time_days: String(product.lead_time_days ?? 7) }]);
  const { run, busy, error } = useAction();
  const set = (i: number, patch: any) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <Modal title={`Suppliers for ${product.name}`} wide onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy} onClick={() => run(() => api.put(`/products/${product.id}/sources`, { sources: rows.filter((r) => r.supplier_id) }), () => onSaved())}>Save suppliers</button></>}>
      {error && <div className="error">{error}</div>}
      <table className="ledger lines">
        <thead><tr><th>Supplier</th><th className="r" style={{ width: 120 }}>Price per {product.uom}</th><th className="r" style={{ width: 110 }}>Lead time, days</th><th /></tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              <td>
                <select value={r.supplier_id} onChange={(e) => set(i, { supplier_id: e.target.value })} aria-label="Supplier">
                  <option value="">Choose a supplier</option>
                  {(suppliers ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </td>
              <td><MoneyInput value={r.price} onChange={(v) => set(i, { price: v })} aria-label="Price" /></td>
              <td><input className="num" inputMode="numeric" value={r.lead_time_days} onChange={(e) => set(i, { lead_time_days: e.target.value })} aria-label="Lead time in days" /></td>
              <td className="r"><button className="btn link" onClick={() => setRows(rows.filter((_, j) => j !== i))}>Remove</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <p><button className="btn" onClick={() => setRows([...rows, { supplier_id: '', price: 0, lead_time_days: '7' }])}>Add a supplier</button></p>
    </Modal>
  );
}
