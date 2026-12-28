// The production plan: what to make and buy over the coming weeks, worked out from the
// sales forecast, the bills of materials, stock on hand and what is already on order (MRP).
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Empty, ExportButton, Loading, Page, Status, api, date, qty, useAction, useApi, useApp, useCan } from '../lib';

const shortDate = (iso: string) => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const whole = (n: number) => qty(Math.round(n * 10) / 10);

export function ProductionPlan() {
  const [weeks, setWeeks] = useState(6);
  const { data, error, reload } = useApi(`/production/plan?weeks=${weeks}`);
  const app = useApp();
  const mine = useCan()('purchasing', 'stock');
  const [picked, setPicked] = useState<Record<number, boolean>>({});
  const { run, busy, error: actionError } = useAction();
  const nav = useNavigate();
  if (!data) return <Loading error={error} />;

  const actions: any[] = data.actions;
  const isPicked = (a: any, i: number) => picked[i] ?? a.start_week === 0;
  const chosen = actions.filter(isPicked);
  const when = (a: any) => (a.late ? 'Overdue' : a.start_week === 0 ? 'This week' : `Week of ${shortDate(data.weeks[a.start_week])}`);
  const create = () => {
    // One line per product, however many runs of it were ticked.
    const totals = new Map<string, number>();
    for (const a of chosen) totals.set(a.product_id, (totals.get(a.product_id) ?? 0) + a.qty);
    return run(
      () => api.post('/stock/reorder', { items: [...totals].map(([product_id, q]) => ({ product_id, qty: q })) }),
      (r) => { app.toast(`Created ${r.created.map((c: any) => c.number).join(', ')}`); setPicked({}); reload(); if (r.created.length === 1 && r.created[0].type === 'purchase') nav(`/orders/${r.created[0].id}`); });
  };
  const made = data.rows.filter((r: any) => r.manufactured);
  const bought = data.rows.filter((r: any) => !r.manufactured);

  return (
    <Page title="Production plan" sub={`From ${date(data.today)}, ${weeks} weeks ahead`}
      actions={<>
        <select value={weeks} onChange={(e) => { setWeeks(Number(e.target.value)); setPicked({}); }} aria-label="How far ahead to plan" style={{ width: 'auto' }}>
          <option value={4}>4 weeks ahead</option><option value={6}>6 weeks ahead</option><option value={8}>8 weeks ahead</option><option value={12}>12 weeks ahead</option>
        </select>
        <ExportButton name="production-plan" rows={() => [
          ['Start', 'Needed by', 'Action', 'SKU', 'Product', 'Quantity', 'Unit', 'Supplier', 'Overdue'],
          ...actions.map((a) => [data.weeks[a.start_week], data.weeks[a.due_week], a.type === 'make' ? 'Make' : 'Buy', data.rows.find((r: any) => r.id === a.product_id)?.sku, a.name, a.qty, a.uom, a.supplier_name ?? '', a.late ? 'yes' : '']),
        ]} />
      </>}
      hint={<><b>Material requirements planning.</b> Start from what customers are forecast to buy. Whenever stock of a product would fall below its safety level, plan a production run. Each run needs materials, so that need is passed down the bill of materials, and anything bought is ordered a lead time ahead. This is the calculation the letters MRP stand for.</>}>
      {actionError && <div className="error">{actionError}</div>}
      <dl className="facts">
        <div><dt>To start this week</dt><dd className="big">{actions.filter((a) => a.start_week === 0).length}</dd></div>
        <div><dt>Already overdue</dt><dd className={'big' + (actions.some((a) => a.late) ? ' neg' : '')}>{actions.filter((a) => a.late).length}<small>lead time is longer than the time left</small></dd></div>
        <div><dt>Production runs</dt><dd className="big">{actions.filter((a) => a.type === 'make').length}</dd></div>
        <div><dt>Purchases</dt><dd className="big">{actions.filter((a) => a.type === 'buy').length}</dd></div>
      </dl>

      <div className="section">
        <h2>What to do, in order</h2>
        <p className="lead">
          Tick the lines to act on. Production runs become planned work orders. Purchases become draft purchase orders, one per supplier,
          which count towards the plan once they are confirmed.
        </p>
        {mine && actions.length > 0 && (
          <p className="actions">
            <button className="btn primary" disabled={busy || !chosen.length} onClick={create}>Create orders for {chosen.length} selected</button>
          </p>
        )}
        <div className="sheet">
          {actions.length > 0 && (
            <table className="ledger">
              <thead><tr><th /><th>Start</th><th>Action</th><th className="r">Quantity</th><th>Needed by</th><th>How</th></tr></thead>
              <tbody>
                {actions.map((a, i) => (
                  <tr key={i}>
                    <td className="narrow">{mine && <input type="checkbox" checked={isPicked(a, i)} onChange={(e) => setPicked({ ...picked, [i]: e.target.checked })} aria-label={`${a.type === 'make' ? 'Make' : 'Buy'} ${a.name}`} />}</td>
                    <td className="nowrap">{a.late ? <Status value="overdue" /> : when(a)}</td>
                    <td>{a.type === 'make' ? 'Make' : 'Buy'} <Link to={`/inventory/products/${a.product_id}`}>{a.name}</Link></td>
                    <td className="r nowrap">{qty(a.qty)} {a.uom}</td>
                    <td className="nowrap">Week of {shortDate(data.weeks[a.due_week])}</td>
                    <td className="small">{a.type === 'make' ? 'Work order' : a.supplier_name ? a.supplier_name : <span className="neg">No supplier set</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {!actions.length && <Empty title="Nothing to make or buy">Stock on hand and on order covers forecast demand for the whole period.</Empty>}
        </div>
      </div>

      <div className="section">
        <h2>Week by week</h2>
        <p className="lead">
          The working behind each line above. Stock at the end of a week is last week's stock, plus what arrives, less what is sold or used.
          Open a product to see it.
        </p>
        {made.length > 0 && <h3 className="plan-group">Products you make</h3>}
        {made.map((r: any) => <PlanItem key={r.id} row={r} weeks={data.weeks} />)}
        {bought.length > 0 && <h3 className="plan-group">Materials and goods you buy</h3>}
        {bought.map((r: any) => <PlanItem key={r.id} row={r} weeks={data.weeks} />)}
      </div>
    </Page>
  );
}

function PlanItem({ row, weeks }: { row: any; weeks: string[] }) {
  const first = row.planned.findIndex((q: number) => q > 0);
  const lines: [string, number[], boolean][] = [
    ['Forecast sales to customers', row.demand, false],
    ['Needed to make other products', row.dependent, false],
    ['Already on order or planned', row.scheduled, false],
    [row.manufactured ? 'New production proposed' : 'New purchases proposed', row.planned, true],
  ];
  return (
    <details className="plan-item">
      <summary>
        <span><b>{row.name}</b> <span className="muted small">{row.sku}</span></span>
        <span className="small muted">
          {whole(row.on_hand)} {row.uom} on hand, keep at least {whole(row.safety_stock)}.{' '}
          {first < 0 ? 'Nothing needed.' : `${row.manufactured ? 'Make' : 'Buy'} ${qty(row.planned[first])} for the week of ${shortDate(weeks[first])}.`}
        </span>
      </summary>
      <div className="sheet">
        <table className="ledger">
          <thead><tr><th>Week starting</th>{weeks.map((w) => <th key={w} className="r nowrap">{shortDate(w)}</th>)}</tr></thead>
          <tbody>
            {lines.filter(([, values]) => values.some(Boolean)).map(([label, values, strong]) => (
              <tr key={label}>
                <td>{label}</td>
                {values.map((v, i) => <td key={i} className="r">{v ? (strong ? <b>{whole(v)}</b> : whole(v)) : ''}</td>)}
              </tr>
            ))}
            <tr className="total">
              <td>Stock at the end of the week</td>
              {row.projected.map((v: number, i: number) => <td key={i} className={'r' + (v < row.safety_stock ? ' neg' : '')}>{whole(v)}</td>)}
            </tr>
          </tbody>
        </table>
      </div>
      <p className="small muted" style={{ margin: '6px 0 0' }}>
        {row.manufactured ? `Made in batches of ${qty(row.lot_size)}.` : `Bought in lots of ${qty(row.lot_size)}${row.supplier_name ? ` from ${row.supplier_name}` : ''}, ${row.lead_time_days} days from order to arrival.`}{' '}
        <Link to={`/inventory/products/${row.id}`}>Open the product</Link>
      </p>
    </details>
  );
}
