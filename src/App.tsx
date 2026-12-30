import { useCallback, useEffect, useRef, useState } from 'react';
import { NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { AppContext, Boot, ErrorBoundary, Loading, Permission, api } from './lib';
import { demoRole, setDemoRole } from './demo/role';
import { Login, PasswordModal, Setup } from './pages/Auth';
import { DealDetail, FollowUps, Pipeline } from './pages/Crm';
import { Dashboard } from './pages/Dashboard';
import { AccountLedger, Accounts, Journal, Reports } from './pages/Finance';
import { FinancePlanning } from './pages/FinancePlanning';
import { Import } from './pages/Import';
import { InvoiceDetail, Invoices } from './pages/Invoices';
import { Learn } from './pages/Learn';
import { OrderDetail, OrderForm, Orders } from './pages/Orders';
import { PartnerDetail, Partners } from './pages/Partners';
import { ProductionPlan } from './pages/Plan';
import { Boms, WorkOrderDetail, WorkOrders } from './pages/Production';
import { Movements, ProductDetail, Products, Reorder } from './pages/Products';
import { Settings } from './pages/Settings';
import { SupplierPerformance } from './pages/Suppliers';
import { Activity, Users } from './pages/Users';

// The last item says who sees the group: Finance is only for roles that may read the company's accounts.
const NAV: [string, [string, string][], Permission?][] = [
  ['CRM', [['/crm/pipeline', 'Pipeline'], ['/crm/follow-ups', 'Follow-ups']]],
  ['Sales', [['/sales/orders', 'Orders'], ['/sales/invoices', 'Invoices'], ['/sales/customers', 'Customers']]],
  ['Purchasing', [['/purchasing/orders', 'Orders'], ['/purchasing/bills', 'Bills'], ['/purchasing/suppliers', 'Suppliers'], ['/purchasing/performance', 'Supplier performance']]],
  ['Inventory', [['/inventory/products', 'Products'], ['/inventory/moves', 'Movements'], ['/inventory/reorder', 'Reorder and forecast']]],
  ['Production', [['/production/plan', 'Production plan'], ['/production/boms', 'Bills of materials'], ['/production/work-orders', 'Work orders']]],
  ['Finance', [['/finance/accounts', 'Chart of accounts'], ['/finance/journal', 'Journal'], ['/finance/reports', 'Reports'], ['/finance/planning', 'Budget and cash flow']], 'accounts.read'],
];

type Bootstrap = { initialized: boolean; user: Boot['user'] | null; company: any; demo_roles?: any[] } & Partial<Boot>;

export function App() {
  const [boot, setBoot] = useState<Bootstrap | null>(null);
  const [error, setError] = useState('');
  const [hints, setHintsState] = useState(() => localStorage.getItem('granary.hints') !== 'off');
  const [toast, setToast] = useState<{ msg: string; bad?: boolean } | null>(null);
  const [menu, setMenu] = useState(false);
  const [password, setPassword] = useState(false);
  const timer = useRef<number>();
  const location = useLocation();

  const refresh = useCallback(() => {
    api.get('/bootstrap').then(setBoot, (e) => {
      // If this browser cannot open its copy of the demo, go back to the sign-in page instead of getting stuck.
      if (demoRole()) {
        setDemoRole(null);
        api.get('/bootstrap').then(setBoot, (e2) => setError(e2.message));
      } else setError(e.message);
    });
  }, []);
  useEffect(refresh, [refresh]);
  // If any request finds the session has ended, go back to the sign-in screen.
  useEffect(() => {
    window.addEventListener('granary:signed-out', refresh);
    return () => window.removeEventListener('granary:signed-out', refresh);
  }, [refresh]);
  useEffect(() => {
    setMenu(false);
    window.scrollTo(0, 0);
  }, [location.pathname]);

  const showToast = useCallback((msg: string, bad?: boolean) => {
    setToast({ msg, bad });
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setToast(null), 3200);
  }, []);
  const setHints = (v: boolean) => {
    setHintsState(v);
    localStorage.setItem('granary.hints', v ? 'on' : 'off');
  };

  if (!boot) return <div className="setup"><Loading error={error} /></div>;
  if (!boot.initialized) return <Setup onDone={refresh} />;
  if (!boot.user) return <Login company={boot.company} demoRoles={boot.demo_roles ?? []} onDone={refresh} />;

  const user = boot.user;
  const can = (...anyOf: Permission[]) => anyOf.some((p) => user.permissions.includes(p));
  const link = ({ isActive }: { isActive: boolean }) => 'nav' + (isActive ? ' active' : '');
  const signOut = () => {
    if (demoRole()) {
      setDemoRole(null); // the copy itself stays, so the next role carries on from the same work
      window.location.href = '/';
    } else api.post('/auth/logout').then(() => { window.location.href = '/'; });
  };
  const startOver = () => {
    if (!window.confirm('Undo everything you changed in your copy of the demo and start again?')) return;
    import('./demo').then((demo) => demo.startOver()).then(() => { window.location.href = '/'; }, () => showToast('The demo could not be rebuilt. Reload the page and try again.', true));
  };

  return (
    <AppContext.Provider value={{ ...(boot as Boot), refresh, hints, setHints, toast: showToast }}>
      <div className="shell">
        <div className="topbar">
          <b>Granary</b>
          <button onClick={() => setMenu(!menu)} aria-expanded={menu}>{menu ? 'Close' : 'Menu'}</button>
        </div>
        <nav className={'side' + (menu ? ' open' : '')} aria-label="Main">
          <NavLink to="/" className="brand">
            <b>Granary</b>
            <span>{boot.company.name}</span>
          </NavLink>
          <NavLink to="/" end className={link}>Dashboard</NavLink>
          {NAV.filter(([, , needs]) => !needs || can(needs)).map(([group, links]) => (
            <div className="nav-group" key={group}>
              <h2>{group}</h2>
              {links.map(([to, label]) => <NavLink key={to} to={to} className={link}>{label}</NavLink>)}
            </div>
          ))}
          <div className="nav-group">
            <h2>Help and setup</h2>
            <NavLink to="/learn" className={link}>How an ERP works</NavLink>
            {can('sales', 'purchasing', 'stock') && <NavLink to="/import" className={link}>Import from CSV</NavLink>}
            {can('admin') && <NavLink to="/users" className={link}>Users</NavLink>}
            {can('admin') && <NavLink to="/activity" className={link}>Activity log</NavLink>}
            {can('admin') && <NavLink to="/settings" className={link}>Settings</NavLink>}
          </div>
          <div className="who">
            <b>{user.name}</b>
            <span>{user.role_label}{user.is_demo ? ', in your own copy of the demo' : ''}</span>
            <div>
              {!user.is_demo && <button onClick={() => setPassword(true)}>Change password</button>}
              <button onClick={signOut}>{user.is_demo ? 'Switch role' : 'Sign out'}</button>
              {!!user.is_demo && <button onClick={startOver}>Start over</button>}
            </div>
          </div>
          <label className="toggle">
            <input type="checkbox" checked={hints} onChange={(e) => setHints(e.target.checked)} />
            <span>Show learning notes at the top of each page</span>
          </label>
        </nav>
        <main className="main">
          <ErrorBoundary key={location.pathname}>
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/crm/pipeline" element={<Pipeline />} />
            <Route path="/crm/follow-ups" element={<FollowUps />} />
            <Route path="/crm/deals/:id" element={<DealDetail />} />
            <Route path="/sales/orders" element={<Orders kind="sale" />} />
            <Route path="/sales/orders/new" element={<OrderForm kind="sale" />} />
            <Route path="/purchasing/orders" element={<Orders kind="purchase" />} />
            <Route path="/purchasing/orders/new" element={<OrderForm kind="purchase" />} />
            <Route path="/orders/:id" element={<OrderDetail />} />
            <Route path="/orders/:id/edit" element={<OrderForm />} />
            <Route path="/sales/invoices" element={<Invoices kind="invoice" />} />
            <Route path="/purchasing/bills" element={<Invoices kind="bill" />} />
            <Route path="/invoices/:id" element={<InvoiceDetail />} />
            <Route path="/sales/customers" element={<Partners kind="customer" />} />
            <Route path="/purchasing/suppliers" element={<Partners kind="supplier" />} />
            <Route path="/purchasing/performance" element={<SupplierPerformance />} />
            <Route path="/partners/:id" element={<PartnerDetail />} />
            <Route path="/inventory/products" element={<Products />} />
            <Route path="/inventory/products/:id" element={<ProductDetail />} />
            <Route path="/inventory/moves" element={<Movements />} />
            <Route path="/inventory/reorder" element={<Reorder />} />
            <Route path="/production/plan" element={<ProductionPlan />} />
            <Route path="/production/boms" element={<Boms />} />
            <Route path="/production/work-orders" element={<WorkOrders />} />
            <Route path="/production/work-orders/:id" element={<WorkOrderDetail />} />
            <Route path="/finance/accounts" element={<Accounts />} />
            <Route path="/finance/accounts/:id" element={<AccountLedger />} />
            <Route path="/finance/journal" element={<Journal />} />
            <Route path="/finance/reports" element={<Reports />} />
            <Route path="/finance/planning" element={<FinancePlanning />} />
            <Route path="/learn" element={<Learn />} />
            <Route path="/import" element={<Import />} />
            <Route path="/users" element={<Users />} />
            <Route path="/activity" element={<Activity />} />
            <Route path="/settings" element={<Settings />} />
            <Route path="*" element={<p>That page does not exist. <NavLink to="/">Back to the dashboard</NavLink></p>} />
          </Routes>
          </ErrorBoundary>
        </main>
      </div>
      {password && <PasswordModal onClose={() => setPassword(false)} />}
      {toast && <div className={'toast' + (toast.bad ? ' bad' : '')} role="status">{toast.msg}</div>}
    </AppContext.Provider>
  );
}
