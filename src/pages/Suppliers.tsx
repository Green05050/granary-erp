// Supplier performance: a scorecard built from purchase orders, receipts and credits, and a
// price comparison that recommends who to buy each product from.
import { Fragment, useState } from 'react';
import { Link } from 'react-router-dom';
import { Empty, ExportButton, Loading, Page, api, dec, qty, useAction, useApi, useApp, useCan, useFmt } from '../lib';

const share = (n: number | null) => (n == null ? '' : `${Math.round(n * 100)}%`);

/** A supplier's score out of 100 with its letter grade, coloured by how good it is. */
export function Grade({ score, grade }: { score: number | null; grade: string }) {
  if (score == null) return <span className="muted small">No deliveries yet</span>;
  const tone = grade === 'A' || grade === 'B' ? 'green' : grade === 'C' ? 'amber' : 'red';
  return <span className={`status s-${tone}`}>{grade}, {score} out of 100</span>;
}

export function SupplierPerformance() {
  const [tab, setTab] = useState<'score' | 'price'>('score');
  return (
    <Page title="Supplier performance"
      hint={tab === 'score'
        ? <><b>Nobody types these figures in.</b> Every purchase order records the date goods were promised, every receipt records the date they arrived, and every supplier credit records what went back. The scorecard is those documents, counted.</>
        : <><b>The cheapest supplier is not always the cheapest choice.</b> A late delivery can stop production, which costs far more than a few pence a unit. The recommendation is the lowest price among suppliers whose record is good enough.</>}>
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'score'} className={tab === 'score' ? 'on' : ''} onClick={() => setTab('score')}>Scorecard</button>
        <button role="tab" aria-selected={tab === 'price'} className={tab === 'price' ? 'on' : ''} onClick={() => setTab('price')}>Price comparison</button>
      </div>
      {tab === 'score' ? <Scorecard /> : <Comparison />}
    </Page>
  );
}

function Scorecard() {
  const { data, error } = useApi<any[]>('/suppliers/scorecard');
  const { money } = useFmt();
  if (!data) return <Loading error={error} />;
  const rated = data.filter((s) => s.score != null).sort((a, b) => b.score - a.score);
  const unrated = data.filter((s) => s.score == null);
  return (
    <>
      <p className="actions">
        <ExportButton name="supplier-scorecard" rows={() => [
          ['Supplier', 'Orders delivered', 'On time', 'In one delivery', 'Average days late', 'Quoted lead time', 'Actual lead time', 'Returned', 'Spend', 'Score', 'Grade'],
          ...data.map((s) => [s.name, s.delivered, share(s.on_time), share(s.in_one_delivery), s.days_late ?? '', s.quoted_lead ?? '', s.actual_lead ?? '', `${(s.return_rate * 100).toFixed(1)}%`, dec(s.spend), s.score ?? '', s.grade]),
        ]} />
      </p>
      <div className="sheet">
        <table className="ledger">
          <thead>
            <tr>
              <th>Supplier</th><th className="r">Orders delivered</th><th className="r">On time</th><th className="r">In one delivery</th>
              <th className="r">Days late</th><th className="r">Lead time</th><th className="r">Sent back</th><th className="r">Spend</th><th>Score</th>
            </tr>
          </thead>
          <tbody>
            {[...rated, ...unrated].map((s) => (
              <tr key={s.id}>
                <td><Link to={`/partners/${s.id}`}>{s.name}</Link><div className="small muted">{s.city}</div></td>
                <td className="r">{s.delivered || ''}</td>
                <td className={'r' + (s.on_time != null && s.on_time < 0.7 ? ' neg' : '')}>{share(s.on_time)}</td>
                <td className="r">{share(s.in_one_delivery)}</td>
                <td className="r">{s.days_late == null ? '' : qty(s.days_late)}</td>
                <td className="r nowrap">{s.quoted_lead == null ? '' : <>{qty(s.actual_lead)} days <span className="muted small">(quoted {qty(s.quoted_lead)})</span></>}</td>
                <td className={'r' + (s.return_rate >= 0.03 ? ' neg' : '')}>{s.score == null ? '' : `${(s.return_rate * 100).toFixed(1)}%`}</td>
                <td className="r">{money(s.spend)}</td>
                <td className="nowrap"><Grade score={s.score} grade={s.grade} /></td>
              </tr>
            ))}
          </tbody>
        </table>
        {!data.length && <Empty title="No suppliers yet" />}
      </div>
      <div className="section">
        <h2>How the score is worked out</h2>
        <p className="lead">
          Half the score is the share of orders that arrived in full by the promised date. A fifth is the share that arrived in a single
          delivery, because a split delivery means receiving and checking twice. The rest is quality: the value sent back for credit as a
          share of what was billed, where sending back a tenth or more scores nothing. 85 and above is an A, 70 a B, 55 a C.
        </p>
        <p className="lead">
          A supplier with only one or two deliveries has a score that could change a lot with the next one. Read the number of orders
          alongside the grade.
        </p>
      </div>
    </>
  );
}

function Comparison() {
  const { data, error, reload } = useApi<any[]>('/suppliers/sourcing');
  const { money } = useFmt();
  const app = useApp();
  const mine = useCan()('purchasing');
  const { run, busy, error: actionError } = useAction();
  if (!data) return <Loading error={error} />;
  const choices = data.filter((p) => p.options.length > 1);
  const single = data.filter((p) => p.options.length === 1);
  const toSwitch = choices.filter((p) => !p.options.find((o: any) => o.recommended)?.current);
  const use = (p: any, o: any) => run(
    () => api.post(`/products/${p.product_id}/sources/use`, { supplier_id: o.supplier_id }),
    () => { app.toast(`${p.name} will now be bought from ${o.supplier_name}`); reload(); });
  const per = (uom: string) => (uom === 'each' ? 'each' : `a ${uom}`);
  const note = (p: any) => {
    const best = p.options.find((o: any) => o.recommended);
    if (best.current) return 'Already bought from the recommended supplier.';
    if (p.saving_per_unit > 0) return `Switching saves ${money(p.saving_per_unit)} ${per(p.uom)}, or ${money(p.saving_per_unit * p.reorder_qty)} on a usual order of ${qty(p.reorder_qty)}.`;
    if (p.saving_per_unit < 0) return `Costs ${money(-p.saving_per_unit)} ${per(p.uom)} more, but the current supplier's record is too poor to rely on.`;
    return 'Same price, better record.';
  };
  return (
    <>
      {actionError && <div className="error">{actionError}</div>}
      <p className="lead muted" style={{ maxWidth: '70ch' }}>
        {choices.length} {choices.length === 1 ? 'product has' : 'products have'} more than one supplier on file.{' '}
        {toSwitch.length ? `For ${toSwitch.length} of them the recommendation differs from where you buy now.` : 'Each is already bought from the recommended supplier.'}
      </p>
      <div className="sheet">
        <table className="ledger">
          <thead><tr><th>Supplier</th><th className="r">Price</th><th className="r">Lead time</th><th>Record</th><th /><th /></tr></thead>
          <tbody>
            {choices.map((p) => (
              <Fragment key={p.product_id}>
                <tr className="group">
                  <td colSpan={6}>
                    <Link to={`/inventory/products/${p.product_id}`}><b>{p.name}</b></Link> <span className="muted small">{p.sku}</span>
                    <div className="small muted">{p.reason} {note(p)}</div>
                  </td>
                </tr>
                {p.options.map((o: any) => (
                  <tr key={o.supplier_id}>
                    <td style={{ paddingLeft: 26 }}>{o.supplier_name}</td>
                    <td className="r nowrap">{money(o.price)}</td>
                    <td className="r nowrap">{o.lead_time_days} days</td>
                    <td className="nowrap"><Grade score={o.score} grade={o.grade} /></td>
                    <td className="small nowrap">{[o.current && 'Buying here now', o.recommended && 'Recommended'].filter(Boolean).join(', ')}</td>
                    <td className="r">{o.recommended && !o.current && mine && <button className="btn link" disabled={busy} onClick={() => use(p, o)}>Buy from here</button>}</td>
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
        {!choices.length && <Empty title="Nothing to compare yet">Add a second supplier and price on a product's page to compare them here.</Empty>}
      </div>
      {single.length > 0 && (
        <p className="muted small" style={{ marginTop: 12 }}>
          With only one supplier on file: {single.map((p) => p.name).join(', ')}. A single source is a risk worth knowing about.
        </p>
      )}
    </>
  );
}
