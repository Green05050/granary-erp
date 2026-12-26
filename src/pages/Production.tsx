import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Empty, Field, Loading, Modal, Page, Status, Trace, api, date, pct, qty, useAction, useApi, useApp, useCan, useFmt } from '../lib';

type BomLine = { component_id: string; qty: string };

function BomModal({ productId, bom, products, onClose, onSaved }: { productId?: string; bom?: any; products: any[]; onClose: () => void; onSaved: () => void }) {
  const [pid, setPid] = useState(productId ?? '');
  const [output, setOutput] = useState(String(bom?.output_qty ?? 1));
  const [lines, setLines] = useState<BomLine[]>(bom?.lines.map((l: any) => ({ component_id: l.component_id, qty: String(l.qty) })) ?? [{ component_id: '', qty: '1' }]);
  const { run, busy, error } = useAction();
  const stock = products.filter((p) => p.kind === 'stock');
  const setLine = (i: number, patch: Partial<BomLine>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  return (
    <Modal title={bom ? 'Edit bill of materials' : 'New bill of materials'} onClose={onClose} wide
      footer={<><button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy || !pid} onClick={() => run(
          () => api.put(`/boms/${pid}`, { output_qty: Number(output), lines: lines.map((l) => ({ ...l, qty: Number(l.qty) })) }), onSaved)}>Save bill of materials</button></>}>
      {error && <div className="error">{error}</div>}
      <div className="form-grid" style={{ marginBottom: 14 }}>
        <Field label="Product to make">
          <select value={pid} onChange={(e) => setPid(e.target.value)} disabled={!!productId}>
            <option value="">Choose a product</option>
            {stock.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.sku})</option>)}
          </select>
        </Field>
        <Field label="This recipe makes"><input className="num" inputMode="decimal" value={output} onChange={(e) => setOutput(e.target.value)} /></Field>
      </div>
      <div className="sheet">
        <table className="ledger">
          <thead><tr><th>Component</th><th className="r" style={{ width: 130 }}>Quantity</th><th /></tr></thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i}>
                <td>
                  <select value={l.component_id} onChange={(e) => setLine(i, { component_id: e.target.value })} aria-label="Component">
                    <option value="">Choose a component</option>
                    {stock.filter((p) => p.id !== pid).map((p) => <option key={p.id} value={p.id}>{p.name} ({p.uom})</option>)}
                  </select>
                </td>
                <td><input className="num" inputMode="decimal" value={l.qty} onChange={(e) => setLine(i, { qty: e.target.value })} aria-label="Quantity" /></td>
                <td className="r" style={{ paddingTop: 13 }}>{lines.length > 1 && <button className="btn link" onClick={() => setLines(lines.filter((_, j) => j !== i))}>Remove</button>}</td>
              </tr>
            ))}
            <tr><td colSpan={3}><button className="btn small" onClick={() => setLines([...lines, { component_id: '', qty: '1' }])}>Add component</button></td></tr>
          </tbody>
        </table>
      </div>
    </Modal>
  );
}

function WorkOrderModal({ boms, productId, onClose }: { boms: any[]; productId?: string; onClose: () => void }) {
  const app = useApp();
  const nav = useNavigate();
  const [f, setF] = useState({ product_id: productId ?? boms[0]?.product.id ?? '', qty: '10', date: app.today });
  const { run, busy, error } = useAction();
  return (
    <Modal title="Plan a work order" onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy} onClick={() => run(() => api.post('/work-orders', { ...f, qty: Number(f.qty) }), (r) => nav(`/production/work-orders/${r.id}`))}>Plan work order</button></>}>
      {error && <div className="error">{error}</div>}
      <div className="form-grid">
        <Field label="Product to make" wide>
          <select value={f.product_id} onChange={(e) => setF({ ...f, product_id: e.target.value })}>{boms.map((b) => <option key={b.product.id} value={b.product.id}>{b.product.name}</option>)}</select>
        </Field>
        <Field label="Quantity"><input className="num" inputMode="decimal" value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value })} /></Field>
        <Field label="Planned for"><input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}

export function Boms() {
  const { data, error, reload } = useApi<any[]>('/boms');
  const products = useApi<any[]>('/products');
  const [edit, setEdit] = useState<any>(null);
  const [plan, setPlan] = useState<string | null>(null);
  const { money } = useFmt();
  const mine = useCan()('stock');
  if (!data || !products.data) return <Loading error={error || products.error} />;
  return (
    <Page title="Bills of materials"
      actions={mine && <button className="btn primary" onClick={() => setEdit({})}>New bill of materials</button>}
      hint={<><b>A bill of materials is a recipe:</b> the components and quantities needed to make a product. It tells production what to take from stock, and it gives the cost of the finished item, which is simply the cost of what goes in.</>}>
      {data.map(({ product, bom }) => {
        const marginRate = product.sale_price ? (product.sale_price - bom.unit_cost) / product.sale_price : 0;
        return (
          <div className="section" key={product.id} style={{ marginTop: 0, marginBottom: 28 }}>
            <div className="head" style={{ marginBottom: 10 }}>
              <div>
                <h2 style={{ font: '500 22px/1.2 var(--serif)' }}><Link to={`/inventory/products/${product.id}`}>{product.name}</Link></h2>
                <div className="sub">
                  Costs {money(Math.round(bom.unit_cost))} to make, sells for {money(product.sale_price)} ({pct(Math.round(marginRate * 100) / 100)} margin). {qty(product.on_hand)} in stock.
                </div>
              </div>
              {mine && (
                <div className="actions">
                  <button className="btn small" onClick={() => setEdit({ productId: product.id, bom })}>Edit recipe</button>
                  <button className="btn small" onClick={() => setPlan(product.id)}>Plan work order</button>
                </div>
              )}
            </div>
            <div className="sheet">
              <table className="ledger">
                <thead><tr><th>Component</th><th className="r">Per {qty(bom.output_qty)} made</th><th className="r">In stock</th><th className="r">Unit cost</th><th className="r">Cost</th></tr></thead>
                <tbody>
                  {bom.lines.map((l: any) => (
                    <tr key={l.id}>
                      <td><Link to={`/inventory/products/${l.component_id}`}>{l.name}</Link></td>
                      <td className="r nowrap">{qty(l.qty)} {l.uom}</td>
                      <td className={'r' + (l.on_hand < l.qty ? ' neg' : '')}>{qty(l.on_hand)}</td>
                      <td className="r">{money(Math.round(l.unit_cost))}</td>
                      <td className="r">{money(Math.round(l.unit_cost * l.qty))}</td>
                    </tr>
                  ))}
                  <tr className="total"><td colSpan={4}>Cost of components</td><td className="r">{money(Math.round(bom.unit_cost * bom.output_qty))}</td></tr>
                </tbody>
              </table>
            </div>
          </div>
        );
      })}
      {!data.length && <div className="sheet"><Empty title="No bills of materials yet">Create one for anything you assemble, blend, pack or manufacture.</Empty></div>}
      {edit && <BomModal productId={edit.productId} bom={edit.bom} products={products.data} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); products.reload(); }} />}
      {plan && <WorkOrderModal boms={data} productId={plan} onClose={() => setPlan(null)} />}
    </Page>
  );
}

export function WorkOrders() {
  const { data, error } = useApi<any[]>('/work-orders');
  const boms = useApi<any[]>('/boms');
  const [plan, setPlan] = useState(false);
  const { money } = useFmt();
  const nav = useNavigate();
  const mine = useCan()('stock');
  if (!data || !boms.data) return <Loading error={error || boms.error} />;
  return (
    <Page title="Work orders"
      actions={mine && <button className="btn primary" disabled={!boms.data.length} onClick={() => setPlan(true)}>Plan work order</button>}
      hint={<><b>A work order is an instruction to make something.</b> Completing it takes the components out of stock and puts the finished product in, carrying the components' cost with it. No profit or loss is recorded: value only changes form.</>}>
      <div className="sheet">
        <table className="ledger">
          <thead><tr><th>Number</th><th>Product</th><th className="r">Quantity</th><th>Planned</th><th>Completed</th><th className="r">Cost</th><th>Status</th></tr></thead>
          <tbody>
            {data.map((w) => (
              <tr key={w.id} className="click" onClick={() => nav(`/production/work-orders/${w.id}`)}>
                <td className="nowrap"><Link to={`/production/work-orders/${w.id}`} onClick={(e) => e.stopPropagation()}>{w.number}</Link></td>
                <td>{w.product_name}</td>
                <td className="r nowrap">{qty(w.qty)} {w.uom}</td>
                <td className="nowrap">{date(w.date)}</td>
                <td className="nowrap">{date(w.completed_date)}</td>
                <td className="r">{w.cost ? money(w.cost) : ''}</td>
                <td><Status value={w.status} /></td>
              </tr>
            ))}
          </tbody>
        </table>
        {!data.length && <Empty title="No work orders yet">{boms.data.length ? 'Plan one to turn components into finished goods.' : 'Create a bill of materials first.'}</Empty>}
      </div>
      {plan && <WorkOrderModal boms={boms.data} onClose={() => setPlan(false)} />}
    </Page>
  );
}

export function WorkOrderDetail() {
  const { id } = useParams();
  const { data, error, reload } = useApi(`/work-orders/${id}`);
  const app = useApp();
  const { money } = useFmt();
  const action = useAction();
  const mine = useCan()('stock');
  if (!data) return <Loading error={error} />;
  const w = data.work_order;
  const planned = w.status === 'planned';
  const short = data.needs.filter((n: any) => n.short > 0);
  const estimate = data.needs.reduce((s: number, n: any) => s + n.est_cost, 0);
  const act = (name: string, done: string) => action.run(() => api.post(`/work-orders/${id}/${name}`, { date: app.today }), () => { app.toast(done); reload(); });
  return (
    <Page
      title={<>{w.number} <span style={{ fontSize: 15, verticalAlign: 'middle', marginLeft: 6 }}><Status value={w.status} /></span></>}
      sub={<>Make {qty(w.qty)} × <Link to={`/inventory/products/${w.product_id}`}>{w.product_name}</Link>, planned for {date(w.date)}</>}
      back={['/production/work-orders', 'Work orders']}
      actions={planned && mine && <>
        <button className="btn primary" disabled={action.busy || short.length > 0} onClick={() => act('complete', 'Work order completed')}>Complete production</button>
        <button className="btn danger" disabled={action.busy} onClick={() => act('cancel', 'Work order cancelled')}>Cancel</button>
      </>}
    >
      {action.error && <div className="error">{action.error}</div>}
      {planned && short.length > 0 && (
        <div className="error">Short of {short.map((n: any) => `${n.name} (need ${qty(n.short)} more)`).join(', ')}. Receive more stock before completing. <Link to="/inventory/reorder">Go to Reorder</Link></div>
      )}
      <dl className="facts">
        <div><dt>{planned ? 'Estimated cost' : 'Actual cost'}</dt><dd className="big">{money(planned ? estimate : w.cost)}</dd></div>
        <div><dt>Cost per unit</dt><dd className="big">{money(Math.round((planned ? estimate : w.cost) / w.qty))}</dd></div>
        <div><dt>{planned ? 'Planned for' : 'Completed'}</dt><dd>{date(planned ? w.date : w.completed_date) || '—'}</dd></div>
      </dl>
      {w.status !== 'done' && (
        <div className="section">
          <h2>Components needed</h2>
          <div className="sheet" style={{ marginTop: 12 }}>
            <table className="ledger">
              <thead><tr><th>Component</th><th className="r">Needed</th><th className="r">In stock</th><th className="r">Estimated cost</th><th /></tr></thead>
              <tbody>
                {data.needs.map((n: any) => (
                  <tr key={n.component_id}>
                    <td><Link to={`/inventory/products/${n.component_id}`}>{n.name}</Link></td>
                    <td className="r nowrap">{qty(n.need)} {n.uom}</td>
                    <td className={'r' + (n.short > 0 ? ' neg' : '')}>{qty(n.on_hand)}</td>
                    <td className="r">{money(n.est_cost)}</td>
                    <td>{n.short > 0 ? <Status value="low" label="Short" /> : <Status value="ok" label="Available" />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <Trace trace={data.trace} />
    </Page>
  );
}
