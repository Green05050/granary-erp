// Bring products, customers and suppliers in from a spreadsheet saved as CSV.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Page, api, downloadCsv, parseCsv, useAction, useApp, useCan } from '../lib';

type Kind = 'products' | 'customers' | 'suppliers';

const SPEC: Record<Kind, { label: string; columns: [name: string, note: string][]; sample: string[][]; endpoint: string; key: string }> = {
  products: {
    label: 'Products',
    endpoint: '/import/products',
    key: 'SKU',
    columns: [
      ['sku', 'Required. Your code for the product. Rows with a SKU that already exists update that product.'],
      ['name', 'Required.'],
      ['type', 'stock or service. Stock if left empty.'],
      ['category', ''], ['unit', 'each, kg, box… Each if left empty.'],
      ['sale_price', 'Before tax, like 12.50'], ['purchase_price', 'Before tax'],
      ['tax_rate', 'As a percentage, like 20. Must match a tax rate in Settings. The standard rate if left empty.'],
      ['supplier', 'The name of a supplier that already exists.'],
      ['reorder_point', ''], ['reorder_qty', ''], ['lead_time_days', '7 if left empty.'],
      ['opening_stock', 'New products only. Quantity you already hold.'], ['opening_cost', 'What each unit of the opening stock cost. The purchase price if left empty.'],
    ],
    sample: [
      ['TEA-GR-250', 'Green tea 250g', 'stock', 'Tea', 'bag', '6.20', '3.10', '0', '', '40', '120', '6', '80', '3.10'],
      ['SVC-GIFTWRAP', 'Gift wrapping', 'service', 'Services', 'each', '2.50', '', '20', '', '', '', '', '', ''],
    ],
  },
  customers: {
    label: 'Customers', endpoint: '/import/partners?kind=customer', key: 'name',
    columns: [['name', 'Required. Rows with a name that already exists update that customer.'], ['contact', 'Person to speak to'], ['email', ''], ['phone', ''], ['city', ''], ['terms_days', 'Days they have to pay. 30 if left empty.'], ['notes', '']],
    sample: [['The Old Mill Bakery', 'Rosa Whitfield', 'rosa@oldmillbakery.example', '01632 960123', 'Frome', '30', '']],
  },
  suppliers: {
    label: 'Suppliers', endpoint: '/import/partners?kind=supplier', key: 'name',
    columns: [['name', 'Required. Rows with a name that already exists update that supplier.'], ['contact', 'Person to speak to'], ['email', ''], ['phone', ''], ['city', ''], ['terms_days', 'Days you have to pay. 30 if left empty.'], ['notes', '']],
    sample: [['Hillside Spice Merchants', 'Dev Anand', 'dev@hillsidespice.example', '01632 960456', 'Leicester', '30', '']],
  },
};

export function Import() {
  const app = useApp();
  const can = useCan();
  const allowed = (['products', 'customers', 'suppliers'] as Kind[]).filter((k) => (k === 'products' ? can('stock', 'purchasing') : can(k === 'customers' ? 'sales' : 'purchasing')));
  const [kind, setKind] = useState<Kind>(allowed[0] ?? 'products');
  const [file, setFile] = useState<{ name: string; headers: string[]; rows: Record<string, string>[] } | null>(null);
  const [problems, setProblems] = useState<{ row: number; message: string }[]>([]);
  const [result, setResult] = useState<{ created: number; updated: number } | null>(null);
  const { run, busy, error, setError } = useAction();
  const spec = SPEC[kind];
  const known = spec.columns.map(([c]) => c);
  const unknown = file ? file.headers.filter((h) => !known.includes(h)) : [];
  const missing = file ? known.filter((c) => spec.columns.find(([n]) => n === c)![1].startsWith('Required') && !file.headers.includes(c)) : [];

  const [picker, setPicker] = useState(0); // remounts the file box, so choosing the same file again after fixing it still registers
  const reset = () => { setFile(null); setProblems([]); setResult(null); setError(''); };
  const read = async (f: File | undefined) => {
    reset();
    if (!f) return;
    const parsed = parseCsv(await f.text());
    if (!parsed.rows.length) return setError('That file has a header row but no data rows.');
    setFile({ name: f.name, ...parsed });
  };
  const submit = () => {
    setProblems([]);
    run(async () => {
      try {
        return await api.post(spec.endpoint, { rows: file!.rows });
      } catch (e: any) {
        if (e.details) setProblems(e.details);
        throw e;
      }
    }, (r) => { setResult(r); setFile(null); setPicker((n) => n + 1); app.toast('Import finished'); });
  };

  if (!allowed.length) return <Page title="Import from CSV"><p>Your role cannot import data.</p></Page>;
  return (
    <Page title="Import from CSV"
      hint={<><b>Moving into an ERP starts with master data.</b> Export your product and contact lists from wherever they live now, save them as CSV, and load them here. Every row is checked before anything is saved, so a file either goes in whole or not at all.</>}>
      <div className="tabs" role="tablist">
        {allowed.map((k) => <button key={k} role="tab" aria-selected={kind === k} className={kind === k ? 'on' : ''} onClick={() => { setKind(k); reset(); }}>{SPEC[k].label}</button>)}
      </div>

      <div className="cols wide-left">
        <div>
          <ol className="steps">
            <li>
              <b>Get the template.</b> It has the right column names and an example row.
              <p><button className="btn small" onClick={() => downloadCsv(`${kind}-template.csv`, [known, ...spec.sample])}>Download {spec.label.toLowerCase()} template</button></p>
            </li>
            <li>
              <b>Fill it in</b> with a spreadsheet app and save it as CSV. Rows whose {spec.key} already exists are updated; the rest are added.
            </li>
            <li>
              <b>Choose your file.</b>
              <p><input type="file" accept=".csv,text/csv" onChange={(e) => read(e.target.files?.[0])} key={kind + picker} aria-label="CSV file" /></p>
            </li>
          </ol>

          {error && <div className="error">{error}</div>}
          {problems.length > 0 && (
            <div className="sheet" style={{ marginBottom: 16 }}>
              <table className="ledger">
                <thead><tr><th>Row in the file</th><th>Problem</th></tr></thead>
                <tbody>{problems.map((p, i) => <tr key={i}><td>{p.row}</td><td>{p.message}</td></tr>)}</tbody>
              </table>
            </div>
          )}
          {result && (
            <div className="hint">
              <b>Imported.</b> {result.created} added and {result.updated} updated.{' '}
              <Link to={kind === 'products' ? '/inventory/products' : kind === 'customers' ? '/sales/customers' : '/purchasing/suppliers'}>See the {spec.label.toLowerCase()}</Link>
            </div>
          )}

          {file && (
            <>
              <h2 className="small muted" style={{ fontWeight: 500, margin: '4px 0 6px' }}>{file.name}: {file.rows.length} rows. Showing the first {Math.min(8, file.rows.length)}.</h2>
              {missing.length > 0 && <div className="error">The file has no column called {missing.join(' or ')}. Check the header row against the template.</div>}
              {unknown.length > 0 && <p className="small muted">These columns are not recognised and will be ignored: {unknown.join(', ')}.</p>}
              <div className="sheet">
                <table className="ledger">
                  <thead><tr>{file.headers.filter((h) => known.includes(h)).map((h) => <th key={h}>{h}</th>)}</tr></thead>
                  <tbody>
                    {file.rows.slice(0, 8).map((r, i) => <tr key={i}>{file.headers.filter((h) => known.includes(h)).map((h) => <td key={h} className="nowrap">{r[h]}</td>)}</tr>)}
                  </tbody>
                </table>
              </div>
              <p className="actions" style={{ marginTop: 14 }}>
                <button className="btn primary" disabled={busy || missing.length > 0} onClick={submit}>{busy ? 'Importing…' : `Import ${file.rows.length} ${file.rows.length === 1 ? 'row' : 'rows'}`}</button>
                <button className="btn" onClick={() => { reset(); setPicker((n) => n + 1); }}>Choose a different file</button>
              </p>
            </>
          )}
        </div>

        <div>
          <h2 className="small muted" style={{ fontWeight: 500, marginBottom: 6 }}>Columns</h2>
          <div className="sheet">
            <table className="ledger">
              <tbody>{spec.columns.map(([name, note]) => <tr key={name}><td style={{ minWidth: 0 }}><b>{name}</b></td><td className="small muted" style={{ whiteSpace: 'normal' }}>{note}</td></tr>)}</tbody>
            </table>
          </div>
        </div>
      </div>
    </Page>
  );
}
