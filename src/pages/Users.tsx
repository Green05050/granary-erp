// Owner-only pages: who can sign in, and the record of who did what.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Empty, ExportButton, Field, Loading, Modal, Page, Status, api, useAction, useApi, useApp } from '../lib';

const CAN: Record<string, string> = {
  owner: 'Everything, including users, settings and erasing data',
  manager: 'Sales, purchasing, warehouse and accounts work',
  sales: 'Customers, quotes and sales orders',
  purchasing: 'Suppliers, purchase orders and products',
  warehouse: 'Deliveries, receipts, stock, products and production',
  accounts: 'Invoices, bills, payments, credit notes and the ledger',
  viewer: 'Nothing: read only',
};

export function Users() {
  const app = useApp();
  const { data, error, reload } = useApi<any[]>('/users');
  const [edit, setEdit] = useState<any>(null);
  const { run, busy, error: saveError } = useAction();
  if (!data) return <Loading error={error} />;
  const roles = Object.entries(app.roles).filter(([k]) => k !== 'owner');
  const save = () => run(
    () => (edit.id ? api.put(`/users/${edit.id}`, edit) : api.post('/users', edit)),
    () => { setEdit(null); reload(); app.toast('User saved'); },
  );
  return (
    <Page title="Users"
      actions={<button className="btn primary" onClick={() => setEdit({ name: '', email: '', role: 'sales', password: '' })}>Add user</button>}
      hint={<><b>Roles split the work the way a real company does.</b> The person who takes an order is not the one who ships it, and neither of them records the payment. This is called segregation of duties, and it is how businesses make fraud and honest mistakes harder. Everyone can read everything; a role decides what you may change.</>}>
      <div className="sheet">
        <table className="ledger">
          <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>May change</th><th /><th /></tr></thead>
          <tbody>
            {data.map((u) => (
              <tr key={u.id}>
                <td>{u.name}</td>
                <td>{u.email}</td>
                <td>{app.roles[u.role]}</td>
                <td className="small muted">{CAN[u.role]}</td>
                <td>{u.is_demo ? <Status value="grey" label="Demo sign-in" /> : u.active ? <Status value="ok" label="Active" /> : <Status value="grey" label="Switched off" />}</td>
                <td className="r">{!u.is_demo && <button className="btn link" onClick={() => setEdit({ ...u, active: !!u.active, password: '' })}>Edit</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {edit && (
        <Modal title={edit.id ? `Edit ${edit.name}` : 'Add user'} onClose={() => setEdit(null)}
          footer={<><button className="btn" onClick={() => setEdit(null)}>Cancel</button><button className="btn primary" disabled={busy} onClick={save}>Save user</button></>}>
          {saveError && <div className="error">{saveError}</div>}
          <div className="form-grid">
            <Field label="Name"><input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} autoFocus /></Field>
            {!edit.id && <Field label="Email"><input type="email" value={edit.email} onChange={(e) => setEdit({ ...edit, email: e.target.value })} autoComplete="off" /></Field>}
            {edit.role !== 'owner' && (
              <Field label="Role">
                <select value={edit.role} onChange={(e) => setEdit({ ...edit, role: e.target.value })}>{roles.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
              </Field>
            )}
            <Field label={edit.id ? 'New password, to reset it' : 'Starting password, at least 10 characters'}>
              <input type="password" value={edit.password} onChange={(e) => setEdit({ ...edit, password: e.target.value })} autoComplete="new-password" />
            </Field>
          </div>
          {edit.id && edit.role !== 'owner' && (
            <p><label><input type="checkbox" checked={edit.active} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} /> This person can sign in</label></p>
          )}
          <p className="small muted">{CAN[edit.role]}.{!edit.id && ' Give them the starting password yourself; they can change it after signing in.'}</p>
        </Modal>
      )}
    </Page>
  );
}

export function Activity() {
  const app = useApp();
  const { data, error } = useApi<any[]>('/activity');
  if (!data) return <Loading error={error} />;
  const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  return (
    <Page title="Activity log" sub="The latest 300 changes"
      actions={<ExportButton name="activity-log" rows={() => [['When', 'Who', 'Role', 'What', 'Document'], ...data.map((a) => [a.at, a.user_name, app.roles[a.user_role] ?? '', a.action, a.ref])]} />}
      hint={<><b>This is the audit trail.</b> Every change is recorded with who made it and when, and entries cannot be edited. Together with the ledgers, it lets you answer not only "what is the balance?" but "who did that?".</>}>
      <div className="sheet">
        <table className="ledger">
          <thead><tr><th>When</th><th>Who</th><th>What</th><th>Document</th></tr></thead>
          <tbody>
            {data.map((a) => (
              <tr key={a.id}>
                <td className="nowrap muted">{when(a.at)}</td>
                <td>{a.user_name}<div className="small muted">{app.roles[a.user_role] ?? ''}</div></td>
                <td>{a.action}</td>
                <td className="nowrap">{a.link ? <Link to={a.link}>{a.ref || 'Open'}</Link> : a.ref}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!data.length && <Empty title="Nothing has been changed yet" />}
      </div>
    </Page>
  );
}
