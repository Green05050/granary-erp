// End-to-end check against a running server:
//   node scripts/smoke.mjs [base-url] [--erase]
//
// It needs a system that has not been set up yet (a fresh database). It creates the demo company
// with a throwaway owner, walks every flow, and checks the books after each. With --erase it then
// wipes everything, leaving the first-run screen for the real owner.

const args = process.argv.slice(2);
const erase = args.includes('--erase');
const base = (args.find((a) => !a.startsWith('--')) ?? 'http://localhost:8787').replace(/\/$/, '') + '/api';
let checks = 0;

/** A signed-in browser, more or less: remembers its session cookie. */
function client() {
  let cookie = '';
  const call = async (method, path, body, expectStatus = 200) => {
    const res = await fetch(base + path, {
      method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const data = await res.json();
    if (res.status !== expectStatus) throw new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(data).slice(0, 300)} (expected ${expectStatus})`);
    return data;
  };
  return { get: (p, s) => call('GET', p, undefined, s), post: (p, b, s) => call('POST', p, b ?? {}, s), put: (p, b, s) => call('PUT', p, b ?? {}, s) };
}

function check(label, ok, detail = '') {
  checks++;
  if (!ok) throw new Error(`FAILED: ${label} ${detail}`);
  console.log(`  ok  ${label}`);
}

const owner = client();
const { get, post, put } = owner;

async function books(label) {
  const fin = await get('/reports/financials?from=2000-01-01&to=2099-12-31');
  const tb = fin.trial_balance.rows;
  const debit = tb.reduce((s, r) => s + r.debit, 0);
  const credit = tb.reduce((s, r) => s + r.credit, 0);
  check(`${label}: trial balance balances`, debit === credit, `${debit} vs ${credit}`);
  check(`${label}: balance sheet balances`, fin.balance_sheet.balanced);
  const products = await get('/products');
  const stock = products.reduce((s, p) => s + p.stock_value, 0);
  const bal = (code) => fin.balance_sheet.assets.concat(fin.balance_sheet.liabilities).find((a) => a.code === code)?.balance ?? 0;
  check(`${label}: inventory in the ledger equals stock valuation`, stock === bal('1200') + bal('1210'), `${stock} vs ${bal('1200') + bal('1210')}`);
  // The customer and supplier balances must add up to the control accounts in the ledger.
  const owed = async (kind) => (await get(`/partners?kind=${kind}`)).reduce((s, p) => s + p.balance, 0);
  check(`${label}: customer balances equal accounts receivable`, (await owed('customer')) === bal('1100'), `${await owed('customer')} vs ${bal('1100')}`);
  check(`${label}: supplier balances equal accounts payable`, (await owed('supplier')) === bal('2000'), `${await owed('supplier')} vs ${bal('2000')}`);
  return { fin, products };
}

console.log(`Testing ${base}`);
const first = await get('/bootstrap');
if (first.initialized) {
  console.error('This system is already set up. The smoke test needs a fresh database (locally: delete the .wrangler folder and run npm run db:migrate).');
  process.exit(1);
}

// ----- Sign-in and roles -----
await client().get('/products', 401);
check('signed-out visitors are refused', true);
const password = crypto.randomUUID();
await post('/setup', { name: 'Harbour Lane Provisions Ltd', demo: true, owner: { name: 'Smoke Test', email: 'owner@smoke.example', password: 'short' } }, 400);
check('weak passwords are refused', true);
await post('/setup', { name: 'Harbour Lane Provisions Ltd', demo: true, owner: { name: 'Smoke Test', email: 'owner@smoke.example', password } });
const boot = await get('/bootstrap');
check('demo company created and owner signed in', boot.initialized && boot.user.role === 'owner' && boot.accounts.length >= 19);
await post('/setup', { name: 'Again', owner: { name: 'X', email: 'x@smoke.example', password } }, 409);
check('setup cannot be run twice', true);
await client().post('/auth/login', { email: 'owner@smoke.example', password: 'wrong-password-123' }, 401);
const again = client();
await again.post('/auth/login', { email: 'owner@smoke.example', password });
check('password sign-in works, wrong password is refused', (await again.get('/bootstrap')).user.name === 'Smoke Test');
await again.post('/auth/logout');
await again.get('/products', 401);
check('signing out ends the session', true);

const sales = client();
await sales.post('/auth/demo', { role: 'sales' });
const accounts = client();
await accounts.post('/auth/demo', { role: 'accounts' });
const viewer = client();
await viewer.post('/auth/demo', { role: 'viewer' });
check('demo roles can sign in', (await sales.get('/bootstrap')).user.role === 'sales');
await sales.get('/users', 403);
await sales.post('/admin/erase', {}, 403);
check('only the owner reaches user admin and erase', true);

let { products } = await books('after setup');

// ----- Order to cash, with each step done by the role that owns it -----
const customers = await get('/partners?kind=customer');
const item = products.filter((p) => p.kind === 'stock' && p.sale_price > 0 && !p.manufactured).sort((a, b) => b.on_hand - a.on_hand)[0];
await viewer.post('/orders', { kind: 'sale', partner_id: customers[0].id, lines: [{ product_id: item.id, qty: 4 }] }, 403);
check('read-only users cannot create orders', true);
const so = await sales.post('/orders', { kind: 'sale', partner_id: customers[0].id, lines: [{ product_id: item.id, qty: 4 }] });
await post(`/orders/${so.id}/ship`, {}, 400);
check('cannot deliver a quote', true);
await sales.post(`/orders/${so.id}/confirm`);
await sales.post(`/orders/${so.id}/ship`, {}, 403);
await sales.post(`/orders/${so.id}/invoice`, {}, 403);
check('sales cannot ship or invoice their own order', true);
await accounts.post(`/orders/${so.id}/invoice`, {}, 400);
check('cannot invoice before delivery', true);
await post(`/orders/${so.id}/ship`);
const inv = await accounts.post(`/orders/${so.id}/invoice`);
let detail = await get(`/orders/${so.id}`);
check('order completes once delivered and invoiced', detail.order.status === 'done');
check('delivery and invoice posted two journal entries', detail.trace.entries.length === 2);
await accounts.post(`/invoices/${inv.id}/pay`, { amount: 100 });
await accounts.post(`/invoices/${inv.id}/pay`, { amount: 99999999 }, 400);
check('cannot overpay an invoice', true);
const after = (await get(`/products/${item.id}`)).product;
check('stock fell by the delivered quantity', Math.abs(item.on_hand - after.on_hand - 4) < 1e-9);

// ----- Credit note with goods returned, on a part-paid invoice -----
let invDetail = await get(`/invoices/${inv.id}`);
const line = invDetail.lines[0];
await sales.post(`/invoices/${inv.id}/credit`, { reason: 'Damaged', restock: true, lines: [{ line_id: line.id, qty: 1 }] }, 403);
await accounts.post(`/invoices/${inv.id}/credit`, { reason: 'Damaged', restock: true, lines: [{ line_id: line.id, qty: 9 }] }, 400);
check('cannot credit more than was invoiced', true);
const cn = await accounts.post(`/invoices/${inv.id}/credit`, { reason: 'Damaged in transit', restock: true, lines: [{ line_id: line.id, qty: 1 }] });
const back = (await get(`/products/${item.id}`)).product;
check('returned goods are back in stock', Math.abs(back.on_hand - after.on_hand - 1) < 1e-9);
invDetail = await get(`/invoices/${inv.id}`);
const cnDetail = await get(`/invoices/${cn.id}`);
check('credit note is set against the unpaid invoice', invDetail.invoice.credited === cnDetail.invoice.total && cnDetail.invoice.status === 'paid');
await accounts.post(`/invoices/${inv.id}/pay`);
check('invoice is settled by payment plus credit', (await get(`/invoices/${inv.id}`)).invoice.status === 'paid');
// Credit the rest after it has been paid: now the customer is owed a refund.
const cn2 = await accounts.post(`/invoices/${inv.id}/credit`, { reason: 'Goodwill', restock: false, lines: [{ line_id: line.id, qty: 1 }] });
check('a credit on a paid invoice is a refund due', (await get(`/invoices/${cn2.id}`)).invoice.status === 'open');
await books('with a refund outstanding');
await accounts.post(`/invoices/${cn2.id}/pay`);
check('refund paid', (await get(`/invoices/${cn2.id}`)).invoice.status === 'paid');
await accounts.post(`/invoices/${cn2.id}/credit`, { reason: 'x', lines: [{ line_id: 1, qty: 1 }] }, 400);
check('a credit note cannot be credited', true);

const big = await post('/orders', { kind: 'sale', partner_id: customers[1].id, confirm: true, lines: [{ product_id: item.id, qty: 999999 }] });
await post(`/orders/${big.id}/ship`, {}, 409);
check('cannot deliver more than is in stock', true);
await post(`/orders/${big.id}/cancel`);
await post('/orders', { kind: 'sale', partner_id: 'no-such-customer', lines: [{ product_id: item.id, qty: 1 }] }, 404);
const suppliers = await get('/partners?kind=supplier');
await post('/orders', { kind: 'sale', partner_id: suppliers[0].id, lines: [{ product_id: item.id, qty: 1 }] }, 400);
check('sales orders need a real customer', true);
await post(`/orders/${so.id}/invoice`, {}, 400);
check('a completed order cannot be invoiced again', true);
await books('after sales');

// ----- Procure to pay, then send some back -----
const po = await post('/orders', { kind: 'purchase', partner_id: suppliers[0].id, confirm: true, lines: [{ product_id: item.id, qty: 10, unit_price: 500 }] });
await post(`/orders/${po.id}/invoice`, {}, 400);
check('three-way match: cannot bill before receipt', true);
detail = await get(`/orders/${po.id}`);
await post(`/orders/${po.id}/ship`, { qtys: { [detail.lines[0].id]: 4 } });
const bill1 = await post(`/orders/${po.id}/invoice`, { partner_ref: 'TEST-1' });
check('bill covers only what was received', (await get(`/invoices/${bill1.id}`)).invoice.subtotal === 2000);
await post(`/orders/${po.id}/ship`);
const bill2 = await post(`/orders/${po.id}/invoice`);
await post(`/invoices/${bill1.id}/pay`);
const bill2Lines = (await get(`/invoices/${bill2.id}`)).lines;
const sc = await post(`/invoices/${bill2.id}/credit`, { reason: 'Wrong item sent', restock: true, lines: [{ line_id: bill2Lines[0].id, qty: 2 }] });
check('supplier credit reduces what is owed', (await get(`/invoices/${bill2.id}`)).invoice.credited === (await get(`/invoices/${sc.id}`)).invoice.total);
await post(`/invoices/${bill2.id}/pay`);
check('purchase order complete and bills settled', (await get(`/orders/${po.id}`)).order.status === 'done' && (await get(`/invoices/${bill2.id}`)).invoice.status === 'paid');
await books('after purchasing');

// ----- Production -----
const boms = await get('/boms');
const wo = await post('/work-orders', { product_id: boms[0].product.id, qty: 1 });
const woDetail = await get(`/work-orders/${wo.id}`);
for (const n of woDetail.needs.filter((x) => x.short > 0)) await post('/stock/adjust', { product_id: n.component_id, qty: n.short, reason: 'Smoke test top-up' });
await sales.post(`/work-orders/${wo.id}/complete`, {}, 403);
await post(`/work-orders/${wo.id}/complete`);
const done = await get(`/work-orders/${wo.id}`);
check('work order completed with a cost', done.work_order.status === 'done' && done.work_order.cost > 0);
await post(`/work-orders/${wo.id}/complete`, {}, 400);
check('cannot complete a work order twice', true);

// ----- Forecast and planning -----
const plan = await get('/stock/forecast');
const planned = plan.find((p) => p.id === item.id);
check('forecast covers every stock product with 12 weeks of history', plan.length >= 16 && planned.weekly.length === 12);
check('a selling product gets a forecast and a reorder point', planned.forecast > 0 && planned.suggested.reorder_point > 0 && planned.suggested.safety_stock >= 0);
await viewer.post('/stock/forecast/apply', { product_ids: [item.id] }, 403);
await post('/stock/forecast/apply', { product_ids: [item.id] });
check('suggested reorder point is applied', (await get(`/products/${item.id}`)).product.reorder_point === planned.suggested.reorder_point);

// ----- CSV import -----
const bad = await owner.post('/import/products', { rows: [{ sku: 'IMP-1', name: 'Imported one', sale_price: '4.50' }, { sku: '', name: 'No sku' }, { sku: 'IMP-3', name: 'Bad tax', tax_rate: '7' }] }, 400);
check('a bad import is refused whole, with row numbers', bad.errors.length === 2 && bad.errors[0].row === 3 && !(await get('/products')).some((p) => p.sku === 'IMP-1'));
const good = await post('/import/products', { rows: [
  { sku: 'imp-1', name: 'Imported one', sale_price: '4.50', purchase_price: '2.00', tax_rate: '0', supplier: suppliers[0].name, opening_stock: '10', opening_cost: '2.00' },
  { sku: item.sku, name: item.name + ' (renamed)', sale_price: '9.99', tax_rate: '0' },
] });
check('import creates and updates', good.created === 1 && good.updated === 1);
const imported = (await get('/products')).find((p) => p.sku === 'IMP-1');
check('imported opening stock is valued', imported.on_hand === 10 && imported.stock_value === 2000);
const partnersImport = await sales.post('/import/partners?kind=customer', { rows: [{ name: 'Imported Deli', email: 'hello@importeddeli.example', terms_days: '14' }, { name: customers[0].name, city: 'Bath' }] });
check('customer import creates and updates', partnersImport.created === 1 && partnersImport.updated === 1);
await sales.post('/import/partners?kind=supplier', { rows: [{ name: 'X' }] }, 403);

// ----- Finance -----
const acct = (code) => boot.accounts.find((a) => a.code === code).id;
await accounts.post('/journal', { memo: 'Unbalanced', lines: [{ account_id: acct('6000'), debit: 100 }, { account_id: acct('1000'), credit: 90 }] }, 400);
check('unbalanced journal is refused', true);
await accounts.post('/journal', { memo: 'Bad account', lines: [{ account_id: 'nope', debit: 100 }, { account_id: acct('1000'), credit: 100 }] }, 400);
check('journal to an unknown account is refused', true);
await sales.post('/journal', { memo: 'Rent', lines: [{ account_id: acct('6000'), debit: 95000 }, { account_id: acct('1000'), credit: 95000 }] }, 403);
await accounts.post('/journal', { memo: 'Rent', lines: [{ account_id: acct('6000'), debit: 95000 }, { account_id: acct('1000'), credit: 95000 }] });
await post('/stock/adjust', { product_id: item.id, qty: -1, reason: 'Breakage' });
await books('at the end');
const dash = await get('/reports/dashboard');
check('dashboard loads', dash.months.length === 6 && dash.bank > 0);
const exported = await get('/export/journal');
check('journal export balances', exported.length > 500 && exported.reduce((s, r) => s + r.debit - r.credit, 0) === 0);

// ----- Users and the audit trail -----
const staff = await post('/users', { name: 'New Starter', email: 'starter@smoke.example', role: 'warehouse', password: crypto.randomUUID() });
await post('/users', { name: 'Dup', email: 'starter@smoke.example', role: 'sales', password: crypto.randomUUID() }, 409);
await put(`/users/${staff.id}`, { active: false });
const me = (await get('/users')).find((u) => u.role === 'owner');
await put(`/users/${me.id}`, { role: 'viewer' }, 400);
check('users can be added and switched off; the owner cannot be demoted', (await get('/users')).find((u) => u.id === staff.id).active === 0);
const log = await get('/activity');
check('the activity log records who did what', log.some((a) => a.user_role === 'accounts' && a.action.includes('credit note')) && log.some((a) => a.user_role === 'sales' && a.ref === so.number));
await post('/admin/rebuild', { demo: true });
check('rebuilding the demo keeps the owner signed in', (await get('/bootstrap')).user.role === 'owner' && (await get('/activity')).length === 1);
await books('after rebuilding the demo');

if (erase) {
  await post('/admin/erase');
  check('erased: back to the first-run screen', (await client().get('/bootstrap')).initialized === false);
}
console.log(`\nAll ${checks} checks passed.`);
