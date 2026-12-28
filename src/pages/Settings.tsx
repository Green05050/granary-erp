import { useState } from 'react';
import { Field, Modal, Page, api, pct, useAction, useApp } from '../lib';
import { CompanyFields } from './Auth';

export function Settings() {
  const app = useApp();
  const [f, setF] = useState<any>(app.company);
  const save = useAction();
  const [tax, setTax] = useState<any>(null);
  const [reset, setReset] = useState(false);
  const [newName, setNewName] = useState(app.company.demo ? '' : app.company.name);
  const taxAction = useAction();
  const resetAction = useAction();
  const saveCompany = () => save.run(() => api.put('/settings/company', f).then(app.refresh), 'Settings saved');

  return (
    <Page title="Settings" hint={<>These settings are what make the system fit a particular business: its name, currency, tax rates and how cautiously it plans stock. Only the owner can change them. The chart of accounts is under Finance.</>}>
      {app.company.demo && (
        <div className="hint" style={{ borderLeftColor: 'var(--amber)', background: 'var(--amber-wash)' }}>
          <b>This is the demo company.</b> Its data is rebuilt every night at 03:00 UTC, so changes here do not last. To keep your own data, start again with empty books.
        </div>
      )}
      <div className="section" style={{ marginTop: 0 }}>
        <h2>Company</h2>
        {save.error && <div className="error">{save.error}</div>}
        <div style={{ maxWidth: 720, marginTop: 12 }}>
          <CompanyFields f={f} set={(p) => setF({ ...f, ...p })} />
          <div className="form-grid" style={{ marginTop: 14 }}>
            <Field label="Tax registration number"><input value={f.tax_number} onChange={(e) => setF({ ...f, tax_number: e.target.value })} /></Field>
            <Field label="Address, shown on invoices" wide><textarea rows={2} value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></Field>
          </div>
          <p><button className="btn primary" disabled={save.busy} onClick={saveCompany}>Save company</button></p>
        </div>
      </div>

      <div className="section">
        <h2>Stock planning</h2>
        <p className="lead">These two choices drive the suggested reorder points on the Reorder and forecast page.</p>
        <div className="form-grid" style={{ maxWidth: 720 }}>
          <Field label="Service level: how often stock should last until the next delivery">
            <select value={String(f.service_level)} onChange={(e) => setF({ ...f, service_level: Number(e.target.value) })}>
              <option value="0.9">90%: leaner stock, more stock-outs</option>
              <option value="0.95">95%: a common middle ground</option>
              <option value="0.98">98%: more safety stock</option>
              <option value="0.99">99%: rarely out, most stock held</option>
            </select>
          </Field>
          <Field label="Each reorder should cover this many days of demand">
            <input className="num" inputMode="numeric" value={f.cover_days} onChange={(e) => setF({ ...f, cover_days: e.target.value })} />
          </Field>
        </div>
        <p><button className="btn primary" disabled={save.busy} onClick={saveCompany}>Save planning settings</button></p>
      </div>

      <div className="section">
        <h2>Closing the books</h2>
        <p className="lead">
          Once a period has been reported, nothing should be posted into it. Set a lock date and the system refuses any delivery, invoice,
          payment or journal dated on or before it. Leave it empty to allow any date.
        </p>
        <div className="form-grid" style={{ maxWidth: 720 }}>
          <Field label="Lock everything up to and including">
            <input type="date" value={f.lock_date ?? ''} max={app.today} onChange={(e) => setF({ ...f, lock_date: e.target.value })} />
          </Field>
        </div>
        <p><button className="btn primary" disabled={save.busy} onClick={saveCompany}>Save lock date</button></p>
      </div>

      <div className="section">
        <h2>Tax rates</h2>
        <p className="lead">Each product carries one of these. The rate is copied onto an order line when the order is written, so later changes never alter old documents.</p>
        <div className="sheet" style={{ maxWidth: 520 }}>
          <table className="ledger">
            <thead><tr><th>Name</th><th className="r">Rate</th><th /></tr></thead>
            <tbody>
              {app.tax_codes.map((t) => (
                <tr key={t.id}><td>{t.name}</td><td className="r">{pct(t.rate)}</td><td className="r"><button className="btn link" onClick={() => setTax({ ...t, rate: String(t.rate * 100) })}>Edit</button></td></tr>
              ))}
            </tbody>
          </table>
        </div>
        <p><button className="btn" onClick={() => setTax({ name: '', rate: '' })}>Add tax rate</button></p>
      </div>

      <div className="section">
        <h2>Start again</h2>
        <p className="lead">Erase every order, product, contact and ledger entry, and begin with the demo company or with empty books. User accounts are kept.</p>
        <button className="btn danger" onClick={() => setReset(true)}>Erase all business data…</button>
      </div>

      {tax && (
        <Modal title={tax.id ? 'Edit tax rate' : 'Add tax rate'} onClose={() => setTax(null)}
          footer={<><button className="btn" onClick={() => setTax(null)}>Cancel</button>
            <button className="btn primary" disabled={taxAction.busy} onClick={() => taxAction.run(
              () => (tax.id ? api.put(`/tax-codes/${tax.id}`, { name: tax.name, rate: Number(tax.rate) / 100 }) : api.post('/tax-codes', { name: tax.name, rate: Number(tax.rate) / 100 })),
              () => { setTax(null); app.refresh(); app.toast('Tax rate saved'); })}>Save tax rate</button></>}>
          {taxAction.error && <div className="error">{taxAction.error}</div>}
          <div className="form-grid">
            <Field label="Name"><input value={tax.name} onChange={(e) => setTax({ ...tax, name: e.target.value })} autoFocus /></Field>
            <Field label="Rate, %"><input className="num" value={tax.rate} onChange={(e) => setTax({ ...tax, rate: e.target.value })} /></Field>
          </div>
        </Modal>
      )}

      {reset && (
        <Modal title="Erase all business data?" onClose={() => setReset(false)}
          footer={<><button className="btn" onClick={() => setReset(false)}>Keep my data</button>
            <button className="btn danger" disabled={resetAction.busy} onClick={() => resetAction.run(() => api.post('/admin/rebuild', { demo: true }), () => { window.location.href = '/'; })}>Erase and load the demo</button>
            <button className="btn danger" disabled={resetAction.busy || !newName.trim()} onClick={() => resetAction.run(
              () => api.post('/admin/rebuild', { demo: false, name: newName, tax_rate: (app.tax_codes[0]?.rate ?? 0.2) * 100 }), () => { window.location.href = '/'; })}>Erase and start with empty books</button></>}>
          {resetAction.error && <div className="error">{resetAction.error}</div>}
          <p>Every order, invoice, product, contact and ledger entry will be deleted. This cannot be undone. Your users stay.</p>
          <Field label="Company name, if you are starting with empty books"><input value={newName} onChange={(e) => setNewName(e.target.value)} /></Field>
        </Modal>
      )}
    </Page>
  );
}
