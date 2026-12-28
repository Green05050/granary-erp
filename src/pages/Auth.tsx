// First-run setup, sign-in, and changing your password.
import { useState } from 'react';
import { setDemoRole } from '../demo/role';
import { Field, Modal, api, useAction, useApp } from '../lib';

export const CURRENCIES = ['GBP', 'EUR', 'USD', 'TRY', 'AED', 'SAR', 'CAD', 'AUD'];

export function CompanyFields({ f, set }: { f: any; set: (patch: any) => void }) {
  return (
    <div className="form-grid">
      <Field label="Company name" wide><input value={f.name} onChange={(e) => set({ name: e.target.value })} /></Field>
      <Field label="Currency">
        <select value={f.currency} onChange={(e) => set({ currency: e.target.value })}>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</select>
      </Field>
      <Field label="Name of your sales tax"><input value={f.tax_name} onChange={(e) => set({ tax_name: e.target.value })} placeholder="VAT, GST, KDV…" /></Field>
    </div>
  );
}

/** First-run screen: choose demo data or empty books, and create the owner's sign-in. */
export function Setup({ onDone }: { onDone: () => void }) {
  const [f, setF] = useState({ name: 'Harbour Lane Coffee Roasters Ltd', currency: 'GBP', tax_name: 'VAT', tax_rate: '20', demo: true });
  const [owner, setOwner] = useState({ name: '', email: '', password: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (patch: any) => setF((x) => ({ ...x, ...patch }));
  const ready = f.name.trim() && owner.name.trim() && owner.email.includes('@') && owner.password.length >= 10;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.post('/setup', { ...f, owner });
      onDone();
    } catch (err: any) {
      setError(err.message);
      setBusy(false);
    }
  };
  return (
    <form className="setup" onSubmit={submit}>
      <h1>Set up your books</h1>
      <p className="lead">
        Granary keeps sales, purchasing, stock, production and accounts in one place. Start with a demo company that has six months of
        trading behind it, or with empty books for your own business.
      </p>
      {error && <div className="error">{error}</div>}
      <div className="choice">
        <label>
          <input type="radio" name="demo" checked={f.demo} onChange={() => set({ demo: true, name: 'Harbour Lane Coffee Roasters Ltd' })} />
          <b>Demo company</b>
          <span>A fictional coffee roastery with customers, suppliers, stock, recipes and a full ledger. Visitors can sign in as ready-made roles.</span>
        </label>
        <label>
          <input type="radio" name="demo" checked={!f.demo} onChange={() => set({ demo: false, name: '' })} />
          <b>Empty books</b>
          <span>A standard chart of accounts and nothing else. Add or import your own products, customers and suppliers.</span>
        </label>
      </div>
      <CompanyFields f={f} set={set} />
      <div className="form-grid" style={{ marginTop: 14 }}>
        <Field label="Standard tax rate, %"><input className="num" inputMode="decimal" value={f.tax_rate} onChange={(e) => set({ tax_rate: e.target.value })} /></Field>
      </div>

      <h2 style={{ font: '500 24px/1.2 var(--serif)', margin: '30px 0 4px' }}>Your sign-in</h2>
      <p className="muted" style={{ margin: '0 0 12px' }}>You will be the owner: the one account that can add users, change settings and erase data.</p>
      <div className="form-grid">
        <Field label="Your name"><input value={owner.name} onChange={(e) => setOwner({ ...owner, name: e.target.value })} autoComplete="name" /></Field>
        <Field label="Email"><input type="email" value={owner.email} onChange={(e) => setOwner({ ...owner, email: e.target.value })} autoComplete="username" /></Field>
        <Field label="Password, at least 10 characters" wide>
          <input type="password" value={owner.password} onChange={(e) => setOwner({ ...owner, password: e.target.value })} autoComplete="new-password" />
        </Field>
      </div>
      <p style={{ marginTop: 22 }}>
        <button className="btn primary" disabled={busy || !ready}>{busy ? 'Building the books…' : 'Create company'}</button>
      </p>
    </form>
  );
}

const ROLE_NOTES: Record<string, string> = {
  manager: 'Can do everything except manage users and settings',
  sales: 'Customers, quotes and sales orders',
  purchasing: 'Suppliers and purchase orders',
  warehouse: 'Deliveries, receipts, stock and production',
  accounts: 'Invoices, bills, payments, credit notes and the ledger',
  viewer: 'Can look at everything and change nothing',
};

export function Login({ company, demoRoles, onDone }: { company: { name: string; demo: boolean; currency?: string; locale?: string; tax_name?: string }; demoRoles: { role: string; name: string; label: string }[]; onDone: () => void }) {
  const [f, setF] = useState({ email: '', password: '' });
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const go = async (key: string, fn: () => Promise<any>) => {
    setBusy(key);
    setError('');
    try {
      await fn();
      onDone();
    } catch (err: any) {
      setError(err.message);
      setBusy('');
    }
  };
  const openDemo = async (role: string) => {
    const demo = await import('../demo').catch(() => { throw new Error('The demo could not be downloaded. Check your connection and try again.'); });
    await demo.start({ currency: company.currency, locale: company.locale, tax_name: company.tax_name });
    setDemoRole(role);
  };
  return (
    <div className="setup login">
      <h1>Granary</h1>
      <p className="lead">{company.name}</p>
      {error && <div className="error">{error}</div>}

      {demoRoles.length > 0 && (
        <>
          <h2 className="login-h">Try the demo as</h2>
          <p className="muted" style={{ margin: '0 0 12px' }}>
            You get your own private copy of the company, kept in this browser. Change anything you like: nobody else sees it.
            Each role can change different things, the way jobs are split in a real company, and you can switch between them.
          </p>
          <div className="roles">
            {demoRoles.map((r) => (
              <button key={r.role} className="role" disabled={!!busy} onClick={() => go(r.role, () => openDemo(r.role))}>
                <b>{r.label}</b>
                <span>{busy === r.role ? 'Preparing your copy…' : ROLE_NOTES[r.role]}</span>
              </button>
            ))}
          </div>
          <h2 className="login-h" style={{ marginTop: 30 }}>Or sign in with your own account</h2>
        </>
      )}

      <form onSubmit={(e) => { e.preventDefault(); go('password', () => api.post('/auth/login', f)); }}>
        <div className="form-grid">
          <Field label="Email"><input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} autoComplete="username" /></Field>
          <Field label="Password"><input type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="current-password" /></Field>
        </div>
        <p style={{ marginTop: 16 }}><button className="btn primary" disabled={!!busy || !f.email || !f.password}>{busy === 'password' ? 'Signing in…' : 'Sign in'}</button></p>
      </form>
    </div>
  );
}

export function PasswordModal({ onClose }: { onClose: () => void }) {
  const app = useApp();
  const [f, setF] = useState({ current: '', password: '' });
  const { run, busy, error } = useAction();
  return (
    <Modal title="Change your password" onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy || f.password.length < 10} onClick={() => run(() => api.post('/auth/password', f), () => { app.toast('Password changed'); onClose(); })}>Change password</button></>}>
      {error && <div className="error">{error}</div>}
      <div className="form-grid">
        <Field label="Current password"><input type="password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} autoComplete="current-password" autoFocus /></Field>
        <Field label="New password, at least 10 characters"><input type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="new-password" /></Field>
      </div>
    </Modal>
  );
}
