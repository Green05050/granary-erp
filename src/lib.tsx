// Shared pieces: API client, app context, formatting, and small UI components.
import { Component, ReactNode, createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { demoRole } from './demo/role';

// ---------- API ----------

/** In the demo, the visitor's own copy in this browser answers. Otherwise the server does. */
async function send(method: string, path: string, body?: unknown): Promise<Response> {
  const role = demoRole();
  if (role) return (await import('./demo')).handle(role, method, path, body);
  return fetch('/api' + path, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
}

async function request(method: string, path: string, body?: unknown, attempt = 0): Promise<any> {
  const res = await send(method, path, body);
  const data: any = await res.json().catch(() => ({ error: 'The server sent an unreadable reply.' }));
  if (res.status === 401 && path !== '/auth/login') window.dispatchEvent(new Event('granary:signed-out')); // session ended
  // The server refused the save because someone else saved first. Nothing was written, so try once more.
  if (res.status === 409 && data.retry && attempt === 0) {
    await new Promise((r) => setTimeout(r, 120 + Math.random() * 200));
    return request(method, path, body, 1);
  }
  if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status}).`), { details: data.errors });
  return data;
}

export const api = {
  get: (path: string) => request('GET', path),
  post: (path: string, body: unknown = {}) => request('POST', path, body),
  put: (path: string, body: unknown = {}) => request('PUT', path, body),
};

/** Loads data for a page. `reload` refetches after an action. */
export function useApi<T = any>(path: string | null) {
  const [state, setState] = useState<{ data?: T; error?: string }>({});
  const reload = useCallback(() => {
    if (!path) return;
    api.get(path).then((data) => setState({ data }), (e) => setState({ error: e.message }));
  }, [path]);
  useEffect(() => {
    setState({});
    reload();
  }, [reload]);
  return { ...state, reload };
}

/**
 * Loads a long list a page at a time. The server replies { rows, total, ...anything else }.
 * `more` appends the next page; `all` fetches everything (for exports).
 */
export function usePaged<T = any>(path: string, size = 60) {
  const [state, setState] = useState<{ rows?: T[]; total: number; extra: any; error?: string; busy: boolean }>({ total: 0, extra: {}, busy: true });
  const latest = useRef(0);
  const sep = path.includes('?') ? '&' : '?';
  const load = useCallback((offset: number, limit: number) => {
    const ticket = ++latest.current; // a slow reply to an older request must not overwrite a newer one
    setState((s) => ({ ...s, busy: true }));
    api.get(`${path}${sep}limit=${limit}&offset=${offset}`).then(
      ({ rows, total, ...extra }) => ticket === latest.current && setState((s) => ({ rows: offset ? [...(s.rows ?? []), ...rows] : rows, total, extra, busy: false })),
      (e) => ticket === latest.current && setState((s) => ({ ...s, error: e.message, busy: false })),
    );
  }, [path, sep]);
  useEffect(() => load(0, size), [load, size]);
  const shown = state.rows?.length ?? 0;
  return {
    ...state,
    more: () => load(shown, size),
    reload: () => load(0, Math.max(size, shown)),
    all: (): Promise<T[]> => api.get(`${path}${sep}limit=2000&offset=0`).then((r) => r.rows),
  };
}

export function ShowMore({ list, noun }: { list: { rows?: any[]; total: number; busy: boolean; more: () => void }; noun: string }) {
  if (!list.rows?.length) return null;
  if (list.rows.length >= list.total) return <p className="paging muted small">All {list.total} {noun} shown.</p>;
  return (
    <p className="paging">
      <button className="btn" disabled={list.busy} onClick={list.more}>Show more</button>
      <span className="muted small">Showing {list.rows.length} of {list.total} {noun}</span>
    </p>
  );
}

/** A search box that reports what was typed once the typing pauses. */
export function SearchBox({ onSearch, label }: { onSearch: (q: string) => void; label: string }) {
  const [text, setText] = useState('');
  useEffect(() => {
    const t = window.setTimeout(() => onSearch(text.trim()), 250);
    return () => window.clearTimeout(t);
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps
  return <input type="search" className="search" value={text} onChange={(e) => setText(e.target.value)} placeholder={label} aria-label={label} />;
}

// ---------- App context ----------

export type Permission = 'sales' | 'purchasing' | 'stock' | 'finance' | 'admin' | 'accounts.read';
export type User = { id: string; name: string; email: string; role: string; role_label: string; is_demo: number; permissions: Permission[] };

export type Boot = {
  user: User;
  roles: Record<string, string>;
  company: {
    name: string; currency: string; locale: string; tax_name: string; tax_number: string; address: string; demo: boolean;
    service_level: number; cover_days: number; lock_date: string;
  };
  tax_codes: { id: string; name: string; rate: number }[];
  accounts: { id: string; code: string; name: string; type: string; role: string | null }[];
  today: string;
};

type AppCtx = Boot & { refresh: () => void; hints: boolean; setHints: (v: boolean) => void; toast: (msg: string, bad?: boolean) => void };
export const AppContext = createContext<AppCtx>(null as any);
export const useApp = () => useContext(AppContext);

/** True when the signed-in user's role allows at least one of these. The server enforces the same rule. */
export function useCan() {
  const { user } = useApp();
  return (...anyOf: Permission[]) => anyOf.some((p) => user.permissions.includes(p));
}

// ---------- Formatting ----------

export function useFmt() {
  const { company } = useApp();
  const money = (minor: number | null | undefined) =>
    new Intl.NumberFormat(company.locale, { style: 'currency', currency: company.currency }).format((minor ?? 0) / 100);
  return { money, qty, date, pct };
}

export const qty = (n: number | null | undefined) => new Intl.NumberFormat('en-GB', { maximumFractionDigits: 3 }).format(n ?? 0);
export const pct = (n: number) => `${(n * 100).toFixed(Math.abs(n * 100) % 1 ? 1 : 0)}%`;
export const date = (iso: string | null | undefined) =>
  iso ? new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '';
export const toMinor = (text: string | number) => Math.round(Number(String(text).replace(/[^0-9.-]/g, '')) * 100) || 0;
export const fromMinor = (minor: number | null | undefined) => (minor == null ? '' : (minor / 100).toFixed(2));

// ---------- CSV ----------

const csvCell = (v: unknown) => {
  let text = v == null ? '' : String(v);
  // A spreadsheet treats a cell starting with = + - or @ as a formula. Text someone typed into the
  // system must never be run as one, so such cells get a leading apostrophe. Real numbers are left alone.
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(text) && Number.isNaN(Number(text))) text = "'" + text;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** Saves rows as a CSV file. The first row is the header. Money should be passed in pounds, not pence. */
export function downloadCsv(filename: string, rows: unknown[][]) {
  const text = '\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n'); // the BOM makes Excel read it as UTF-8
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** Pence to a plain decimal for spreadsheets: 1234 -> 12.34 */
export const dec = (minor: number | null | undefined) => ((minor ?? 0) / 100).toFixed(2);

/** Reads CSV text into objects keyed by the header row. Handles quoted cells, commas and line breaks inside quotes. */
export function parseCsv(text: string): { headers: string[]; rows: Record<string, string>[] } {
  const table: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  const separator = src.includes(',') ? ',' : ';'; // spreadsheets in some countries save with semicolons
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === separator) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((c) => c.trim() !== '')) table.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) table.push(row);
  const headers = (table.shift() ?? []).map((h) => h.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''));
  return { headers, rows: table.map((r) => Object.fromEntries(headers.map((h, i) => [h, (r[i] ?? '').trim()]))) };
}

export function ExportButton({ name, rows }: { name: string; rows: () => unknown[][] | Promise<unknown[][]> }) {
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      downloadCsv(`${name}.csv`, await rows());
    } catch (e: any) {
      toast(e.message, true);
    } finally {
      setBusy(false);
    }
  };
  return <button className="btn" disabled={busy} onClick={run}>Export CSV</button>;
}

export const ACCOUNT_TYPES: Record<string, string> = {
  asset: 'Assets', liability: 'Liabilities', equity: 'Equity', income: 'Income', cost_of_sales: 'Cost of sales', expense: 'Expenses',
};

export const ROLES: Record<string, string> = {
  bank: 'Bank', ar: 'Money owed by customers', ap: 'Money owed to suppliers', inventory: 'Stock: goods and materials',
  finished_goods: 'Stock: finished goods', grni: 'Goods received, not yet billed', vat_in: 'Tax on purchases', vat_out: 'Tax on sales',
  sales: 'Sales', cogs: 'Cost of goods sold', stock_adjust: 'Stock adjustments', expense_default: 'Default expense', capital: "Owner's capital",
};

// ---------- Components ----------

export function Page(props: { title: ReactNode; sub?: ReactNode; back?: [string, string]; actions?: ReactNode; hint?: ReactNode; children: ReactNode }) {
  const { hints } = useApp();
  return (
    <>
      <div className="head">
        <div>
          {props.back && <Link className="crumb" to={props.back[0]}>‹ {props.back[1]}</Link>}
          <h1>{props.title}</h1>
          {props.sub && <div className="sub">{props.sub}</div>}
        </div>
        {props.actions && <div className="actions">{props.actions}</div>}
      </div>
      {hints && props.hint && <div className="hint">{props.hint}</div>}
      {props.children}
    </>
  );
}

/** If a screen crashes, show what happened and a way out, rather than a blank page. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="error" role="alert">
        <b>This page could not be shown.</b> {this.state.error.message}
        <p style={{ margin: '8px 0 0' }}>
          <button className="btn" onClick={() => window.location.reload()}>Reload the page</button>{' '}
          <a className="btn" href="/">Back to the dashboard</a>
        </p>
      </div>
    );
  }
}

export function Loading({ error }: { error?: string }) {
  return error ? <div className="error">{error}</div> : <p className="muted">Loading…</p>;
}

const STATUS: Record<string, [string, string]> = {
  draft: ['Draft', 'grey'], quote: ['Quote', 'grey'], confirmed: ['Confirmed', 'amber'], done: ['Complete', 'green'], cancelled: ['Cancelled', 'grey'],
  open: ['Unpaid', 'amber'], part: ['Part paid', 'amber'], paid: ['Paid', 'green'], overdue: ['Overdue', 'red'], planned: ['Planned', 'amber'],
  credited: ['Credited', 'grey'], refund: ['Refund due', 'amber'], settled: ['Settled', 'green'],
  low: ['Low', 'red'], ok: ['OK', 'green'],
};
export function Status({ value, label }: { value: string; label?: string }) {
  const [text, tone] = STATUS[value] ?? [value, 'grey'];
  return <span className={`status s-${tone}`}>{label ?? text}</span>;
}

export const invoiceStatus = (inv: any, today: string) =>
  inv.is_credit ? (inv.status === 'paid' ? 'settled' : 'refund')
    : inv.status === 'paid' ? (inv.credited >= inv.total ? 'credited' : 'paid')
    : inv.due_date < today ? 'overdue' : inv.paid > 0 || inv.credited > 0 ? 'part' : 'open';

/** What is still owed on an invoice or bill, or still to refund on a credit note. */
export const owing = (inv: any) => inv.total - inv.paid - (inv.is_credit ? 0 : inv.credited ?? 0);

/** The name of a document, given which side it is on and whether it is a credit. */
export const docName = (inv: any) =>
  inv.kind === 'invoice' ? (inv.is_credit ? 'Credit note' : 'Invoice') : inv.is_credit ? 'Supplier credit' : 'Bill';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])';

export function Modal(props: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  // Keyboard focus moves into the dialog when it opens and goes back where it was when it closes.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    if (!box.current?.contains(document.activeElement)) {
      (box.current?.querySelector<HTMLElement>('.body ' + FOCUSABLE) ?? box.current?.querySelector<HTMLElement>(FOCUSABLE))?.focus();
    }
    return () => before?.focus?.();
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return props.onClose();
      if (e.key !== 'Tab' || !box.current) return;
      // Tab stays inside the dialog: from the last control it wraps to the first, and back.
      const items = [...box.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (!items.length) return;
      const first = items[0], last = items[items.length - 1];
      if (e.shiftKey && (document.activeElement === first || !box.current.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (document.activeElement === last || !box.current.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div ref={box} className={'modal' + (props.wide ? ' wide' : '')} role="dialog" aria-modal="true" aria-label={props.title}>
        <header>
          <h2>{props.title}</h2>
          <button className="btn link" onClick={props.onClose}>Close</button>
        </header>
        <div className="body">{props.children}</div>
        {props.footer && <footer>{props.footer}</footer>}
      </div>
    </div>
  );
}

export function Field({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    <label className={'field' + (wide ? ' wide' : '')}>
      <span>{label}</span>
      {children}
    </label>
  );
}

/** A money box: shows pounds and pence, reports pence. */
export function MoneyInput({ value, onChange, ...rest }: { value: number | null; onChange: (minor: number) => void } & Record<string, any>) {
  const [text, setText] = useState(fromMinor(value));
  const last = useRef(value);
  useEffect(() => {
    if (value !== last.current) {
      last.current = value;
      setText(fromMinor(value));
    }
  }, [value]);
  return (
    <input
      className="num" inputMode="decimal" value={text} {...rest}
      onChange={(e) => {
        setText(e.target.value);
        last.current = toMinor(e.target.value);
        onChange(last.current);
      }}
      onBlur={() => setText(fromMinor(last.current))}
    />
  );
}

/** Runs an action, shows a toast, and surfaces errors. */
export function useAction() {
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (fn: () => Promise<any>, done?: string | ((result: any) => void)) => {
    setBusy(true);
    setError('');
    try {
      const result = await fn();
      if (typeof done === 'string') toast(done);
      else done?.(result);
      return result;
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  return { run, busy, error, setError };
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <b>{title}</b>
      {children}
    </div>
  );
}

// ---------- What a document posted: T-accounts, journal entries, stock moves ----------

const REF_LABEL: Record<string, string> = {
  delivery: 'Delivery', receipt: 'Receipt', invoice: 'Invoice', bill: 'Bill', payment: 'Payment',
  work_order: 'Production', adjustment: 'Adjustment', manual: 'Journal', credit_note: 'Credit note', supplier_credit: 'Supplier credit',
};

export function Trace({ trace }: { trace: { entries: any[]; moves: any[] } }) {
  const { money } = useFmt();
  if (!trace.entries.length && !trace.moves.length) {
    return (
      <div className="section">
        <h2>What this posted</h2>
        <p className="lead">Nothing yet. Orders on their own do not touch the books; deliveries, receipts, invoices and payments do.</p>
      </div>
    );
  }
  const accounts = new Map<string, { code: string; name: string; debits: any[]; credits: any[] }>();
  for (const e of trace.entries) {
    for (const l of e.lines) {
      if (!accounts.has(l.account_id)) accounts.set(l.account_id, { code: l.code, name: l.account_name, debits: [], credits: [] });
      const a = accounts.get(l.account_id)!;
      const item = { label: REF_LABEL[e.ref_type] ?? e.ref_type, ref: e.ref_number ?? e.number };
      if (l.debit) a.debits.push({ ...item, amount: l.debit });
      if (l.credit) a.credits.push({ ...item, amount: l.credit });
    }
  }
  const sorted = [...accounts.values()].sort((a, b) => a.code.localeCompare(b.code));
  return (
    <div className="section">
      <h2>What this posted</h2>
      <p className="lead">
        Each step of this document wrote to the general ledger. Debits sit on the left of each account, credits on the right, and the two
        sides of every entry are equal.
      </p>
      <div className="taccounts">
        {sorted.map((a) => {
          const d = a.debits.reduce((s, x) => s + x.amount, 0);
          const c = a.credits.reduce((s, x) => s + x.amount, 0);
          return (
            <div className="tacc" key={a.code}>
              <h3>{a.name} <small>{a.code}</small></h3>
              <div className="side-label"><span>Debit</span><span>Credit</span></div>
              <div className="t">
                <div>{a.debits.map((x, i) => <p key={i}><span title={x.ref}>{x.label}</span>{money(x.amount)}</p>)}</div>
                <div>{a.credits.map((x, i) => <p key={i}><span title={x.ref}>{x.label}</span>{money(x.amount)}</p>)}</div>
              </div>
              <div className="bal">
                <span>Net effect</span>
                <b>{d === c ? 'Nil' : `${money(Math.abs(d - c))} ${d > c ? 'debit' : 'credit'}`}</b>
              </div>
            </div>
          );
        })}
      </div>
      <div className="cols" style={{ marginTop: 18 }}>
        <div>
          <h3 className="small muted" style={{ fontWeight: 500, marginBottom: 6 }}>Journal entries</h3>
          <div className="sheet">{trace.entries.map((e) => <Entry key={e.id} entry={e} />)}</div>
        </div>
        {trace.moves.length > 0 && (
          <div>
            <h3 className="small muted" style={{ fontWeight: 500, marginBottom: 6 }}>Stock movements</h3>
            <div className="sheet">
              <table className="ledger">
                <thead><tr><th>Date</th><th>Product</th><th className="r">Quantity</th><th className="r">Value</th></tr></thead>
                <tbody>
                  {trace.moves.map((m) => (
                    <tr key={m.id}>
                      <td className="nowrap">{date(m.date)}</td>
                      <td><Link to={`/inventory/products/${m.product_id}`}>{m.product_name}</Link><div className="small muted">{m.ref_number}</div></td>
                      <td className={'r nowrap' + (m.qty < 0 ? ' neg' : '')}>{m.qty > 0 ? '+' : ''}{qty(m.qty)} {m.uom}</td>
                      <td className="r nowrap">{money(m.value)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function Entry({ entry }: { entry: any }) {
  const { money } = useFmt();
  const link = entry.root_type === 'order' ? `/orders/${entry.root_id}` : entry.root_type === 'work_order' ? `/production/work-orders/${entry.root_id}` : null;
  return (
    <div className="entry">
      <header>
        <span><b>{entry.number}</b> <span className="muted">{date(entry.date)}</span></span>
        <span>{link ? <Link to={link}>{entry.memo}</Link> : entry.memo}</span>
      </header>
      <table>
        <tbody>
          {[...entry.lines].sort((a: any, b: any) => (b.debit ? 1 : 0) - (a.debit ? 1 : 0)).map((l: any) => (
            <tr key={l.id}>
              <td className={l.credit ? 'cr' : ''}><Link to={`/finance/accounts/${l.account_id}`}>{l.code} {l.account_name}</Link></td>
              <td className="amt">{l.debit ? money(l.debit) : ''}</td>
              <td className="amt">{l.credit ? money(l.credit) : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
