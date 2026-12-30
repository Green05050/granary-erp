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

/** The status and body of a request, whatever they are. For checks about what the server refuses. */
async function raw(path, init = {}) {
  const res = await fetch(base + path, init);
  return { status: res.status, headers: res.headers, data: await res.json().catch(() => null) };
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
await post('/setup', { name: 'Harbour Lane Coffee Roasters Ltd', demo: true, owner: { name: 'Smoke Test', email: 'owner@smoke.example', password: 'short' } }, 400);
check('weak passwords are refused', true);
await post('/setup', { name: 'Harbour Lane Coffee Roasters Ltd', demo: true, owner: { name: 'Smoke Test', email: 'owner@smoke.example', password } });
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

/** The owner adds a member of staff, who then signs in with their own password. */
async function staffMember(role) {
  const email = `${role}@smoke.example`, secret = crypto.randomUUID(), person = client();
  await post('/users', { name: `Smoke ${role}`, email, role, password: secret });
  await person.post('/auth/login', { email, password: secret });
  return person;
}
const sales = await staffMember('sales');
const accounts = await staffMember('accounts');
const viewer = await staffMember('viewer');
check('staff with different roles can sign in', (await sales.get('/bootstrap')).user.role === 'sales');
const offered = await client().get('/bootstrap');
check('the sign-in page offers the six demo roles', offered.demo_roles.length === 6 && offered.user === null);
await client().post('/auth/demo', { role: 'manager' }, 401);
check('demo visitors cannot sign in to the server: their copy lives in their own browser', true);
await sales.get('/users', 403);
await sales.post('/admin/erase', {}, 403);
check('only the owner reaches user admin and erase', true);

// ----- Who may read the accounts -----
for (const path of ['/reports/financials', '/journal', '/export/journal', '/accounts', '/finance/budget', '/finance/cashflow', '/reports/aged?kind=invoice']) await sales.get(path, 403);
await viewer.get('/reports/financials');
await accounts.get('/finance/budget');
const salesDash = await sales.get('/reports/dashboard');
check('sales cannot read the ledger, reports, budget or cash flow; the read-only role can', salesDash.bank === null && salesDash.recent.length === 0 && salesDash.todo);

// ----- Security headers and sign-in limits -----
const api = await raw('/bootstrap');
check('API replies are never cached and carry nosniff', api.headers.get('cache-control') === 'no-store' && api.headers.get('x-content-type-options') === 'nosniff');
const page = await fetch(base.replace(/\/api$/, '/'));
check('pages carry a content security policy and refuse framing', (page.headers.get('content-security-policy') ?? '').includes("default-src 'self'") && page.headers.get('x-frame-options') === 'DENY');
const guesses = [];
for (let i = 0; i < 7; i++) guesses.push((await raw('/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'nobody@smoke.example', password: `guess-${i}-password` }) })).status);
check('five wrong passwords, then that account is blocked for this visitor', guesses.join() === '401,401,401,401,401,429,429', guesses.join());
const stillIn = client();
await stillIn.post('/auth/login', { email: 'owner@smoke.example', password });
check('other accounts are not locked out by it', (await stillIn.get('/bootstrap')).user.role === 'owner');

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

// ----- Long lists, big documents and bad input -----
const pageOne = await get('/orders?kind=sale&status=all&limit=5');
const pageTwo = await get('/orders?kind=sale&status=all&limit=5&offset=5');
check('long lists come a page at a time', pageOne.rows.length === 5 && pageOne.total > 100 && pageTwo.rows[0].id !== pageOne.rows[0].id);
const word = customers[0].name.split(' ')[1];
const found = await get(`/orders?kind=sale&status=all&q=${encodeURIComponent(word)}&limit=200`);
check('lists can be searched', found.total > 0 && found.total < pageOne.total && found.rows.every((o) => o.partner_name.includes(word)));
const invPage = await get('/invoices?kind=invoice&status=open&limit=3');
check('the invoice list reports the total outstanding, not just the page', invPage.rows.length === 3 && invPage.outstanding > invPage.rows.reduce((t, i) => t + i.owing, 0));
// 60 lines is more than one database batch used to hold. It must save, deliver and invoice as one unit.
const sixty = await post('/orders', { kind: 'purchase', partner_id: (await get('/partners?kind=supplier'))[0].id, confirm: true, lines: Array.from({ length: 60 }, () => ({ product_id: item.id, qty: 1, unit_price: 100 })) });
await post(`/orders/${sixty.id}/ship`);
await post(`/orders/${sixty.id}/invoice`, { partner_ref: 'SIXTY' });
const sixtyDetail = await get(`/orders/${sixty.id}`);
check('a 60-line order is received and billed whole', sixtyDetail.order.status === 'done' && sixtyDetail.lines.length === 60 && sixtyDetail.lines.every((l) => l.qty_moved === 1 && l.qty_invoiced === 1));
await post('/products', { sku: 'LONG-1', name: 'x'.repeat(5000), kind: 'stock' }, 400);
await post('/partners', { kind: 'customer', name: 'Fine name', notes: 'n'.repeat(5000) }, 400);
check('over-long text is refused', true);
await post('/orders', { kind: 'sale', partner_id: customers[0].id, date: '2099-01-01', lines: [{ product_id: item.id, qty: 1 }] }, 400);
await accounts.post('/journal', { memo: 'Old', date: '1999-01-01', lines: [{ account_id: boot.accounts[0].id, debit: 100 }, { account_id: boot.accounts[1].id, credit: 100 }] }, 400);
check('dates far in the past or future are refused', true);

// ----- Two people at once -----
// Three payments of the same invoice, and four new orders, all sent at the same moment.
const unpaid = (await get('/invoices?kind=invoice&status=open&limit=50')).rows.find((i) => !i.is_credit && !i.paid && !i.credited);
const json = (cl, path, body) => cl.post(path, body).then(() => 200, (e) => Number(/-> (\d+)/.exec(e.message)?.[1]));
const pays = await Promise.all([1, 2, 3].map(() => json(accounts, `/invoices/${unpaid.id}/pay`)));
const paidOnce = (await get(`/invoices/${unpaid.id}`)).invoice;
check('three payments at once: the invoice is paid exactly once', pays.filter((x) => x === 200).length === 1 && paidOnce.paid === paidOnce.total, pays.join());
const before = (await get('/orders?kind=sale&status=all&limit=1')).total;
const racers = await Promise.all([1, 2, 3, 4].map(() => json(sales, '/orders', { kind: 'sale', partner_id: customers[2].id, lines: [{ product_id: item.id, qty: 1 }] })));
const afterRace = await get('/orders?kind=sale&status=all&limit=10');
const numbers = afterRace.rows.map((o) => o.number);
check('four orders at once: each one either saves with its own number or is told to retry', racers.every((x) => x === 200 || x === 409) && afterRace.total === before + racers.filter((x) => x === 200).length && new Set(numbers).size === numbers.length, racers.join());
await books('after simultaneous saves');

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

const best = await get(`/products/${item.id}`);
check('four forecasting methods are compared and the best is used', best.plan.scores.length === 4 && best.plan.scores.find((m) => m.method === best.plan.method).error <= best.plan.scores[0].error * 1.03 + 0.05);

// ----- Production plan (MRP) -----
const mrp = await get('/production/plan?weeks=6');
const lot = (a) => mrp.rows.find((r) => r.id === a.product_id).lot_size;
check('the production plan proposes runs and purchases in whole batches', mrp.weeks.length === 6 && mrp.actions.length > 0 && mrp.actions.every((a) => a.qty > 0 && Math.abs(a.qty / lot(a) - Math.round(a.qty / lot(a))) < 1e-6));
const run = mrp.actions.find((a) => a.type === 'make');
const recipe = (await get('/boms')).find((b) => b.product.id === run.product_id).bom;
const part = mrp.rows.find((r) => r.id === recipe.lines[0].component_id);
check('a planned production run creates demand for its components', part.dependent[run.start_week] >= run.qty * recipe.lines[0].qty / recipe.output_qty - 0.01, `${part.dependent} vs ${run.qty}`);
check('projected stock follows from the plan', mrp.rows.every((r) => r.projected.every((v, w) => Math.abs(v - ((w ? r.projected[w - 1] : r.on_hand) + r.scheduled[w] + r.planned[w] - r.demand[w] - r.dependent[w])) < 0.01)));
await viewer.post('/stock/reorder', { items: [{ product_id: run.product_id, qty: run.qty }] }, 403);
const fromPlan = await post('/stock/reorder', { items: mrp.actions.filter((a) => a.start_week === 0).map((a) => ({ product_id: a.product_id, qty: a.qty })) });
check('the plan turns into work orders and purchase orders', fromPlan.created.length > 0);

// ----- Supplier performance -----
const cards = await get('/suppliers/scorecard');
check('every supplier with deliveries gets a score from 0 to 100', cards.length >= 6 && cards.filter((s) => s.delivered > 0).every((s) => s.score >= 0 && s.score <= 100 && 'ABCD'.includes(s.grade)) && cards.some((s) => s.grade === 'A') && cards.some((s) => s.grade === 'D'));
const sources = await get('/suppliers/sourcing');
const choice = sources.find((p) => p.options.length > 1 && !p.options.find((o) => o.recommended).current);
check('each product has exactly one recommended supplier', sources.every((p) => p.options.filter((o) => o.recommended).length === 1) && !!choice);
const pickd = choice.options.find((o) => o.recommended);
await sales.post(`/products/${choice.product_id}/sources/use`, { supplier_id: pickd.supplier_id }, 403);
await post(`/products/${choice.product_id}/sources/use`, { supplier_id: pickd.supplier_id });
const switched = (await get(`/products/${choice.product_id}`)).product;
check('switching supplier takes that supplier\'s price and lead time', switched.supplier_id === pickd.supplier_id && switched.purchase_price === pickd.price && switched.lead_time_days === pickd.lead_time_days);
await put(`/products/${item.id}/sources`, { sources: [{ supplier_id: suppliers[0].id, price: 111, lead_time_days: 4 }, { supplier_id: suppliers[0].id, price: 99, lead_time_days: 4 }] }, 400);
await put(`/products/${item.id}/sources`, { sources: [{ supplier_id: suppliers[0].id, price: 111, lead_time_days: 4 }, { supplier_id: suppliers[1].id, price: 99, lead_time_days: 9 }] });
check('supplier prices can be edited; a supplier cannot be listed twice', (await get(`/products/${item.id}`)).sourcing.options.length === 2);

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
// ----- Budget, cash flow and the lock date -----
const budget = await get('/finance/budget?from=2000-01&to=2099-12');
const pnl = (await get('/reports/financials?from=2000-01-01&to=2099-12-31')).pnl;
const actual = (type) => budget.rows.filter((r) => r.type === type).reduce((t, r) => t + r.actual, 0);
check('budget report actuals agree with the profit and loss', actual('income') === pnl.total_income && actual('cost_of_sales') === pnl.total_cost_of_sales && actual('expense') === pnl.total_expenses && budget.rows.some((r) => r.budget > 0));
const nextMonth = budget.last_month; // the last month that has a budget
await sales.put('/finance/budget', { month: nextMonth, lines: [] }, 403);
await viewer.put('/finance/budget', { month: nextMonth, lines: [] }, 403);
await accounts.put('/finance/budget', { month: nextMonth, lines: [{ account_id: acct('4000'), amount: 1234500 }, { account_id: acct('1000'), amount: 5 }] }, 400);
await accounts.put('/finance/budget', { month: nextMonth, lines: [{ account_id: acct('4000'), amount: 1234500 }, { account_id: acct('6000'), amount: 125000 }] });
const oneMonth = await get(`/finance/budget?from=${nextMonth}&to=${nextMonth}`);
check('a budget can be set for a month, on profit and loss accounts only', oneMonth.rows.find((r) => r.code === '4000').budget === 1234500 && oneMonth.rows.filter((r) => r.budget).length === 2);
const cash = await get('/finance/cashflow?weeks=8');
const bankNow = (await get('/reports/dashboard')).bank;
let running = cash.opening;
const adds = cash.rows.every((r) => (running += r.receipts - r.payments - r.ordered - r.overheads + r.forecast_receipts - r.forecast_payments) === r.balance_with_forecast);
check('cash-flow forecast starts from the bank balance and adds up', cash.opening === bankNow && cash.rows.length === 8 && adds && cash.rows.some((r) => r.overheads > 0));
const baseline = await get('/finance/baseline');
check('scenario baseline is a monthly average', baseline.sales > 0 && baseline.cost_of_sales > 0 && baseline.overheads > 0 && baseline.sales > baseline.cost_of_sales);
const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
await put('/settings/company', { lock_date: day(30) }, 400);
await accounts.put('/settings/company', { lock_date: day(-3) }, 403);
await put('/settings/company', { lock_date: day(-3) });
const rent = { memo: 'Rent', lines: [{ account_id: acct('6000'), debit: 100 }, { account_id: acct('1000'), credit: 100 }] };
await accounts.post('/journal', { ...rent, date: day(-10) }, 400);
await accounts.post('/journal', { ...rent, date: day(-3) }, 400);
await post('/stock/adjust', { product_id: item.id, qty: 1, reason: 'Backdated', date: day(-5) }, 400);
await accounts.post('/journal', { ...rent, date: day(-2) });
await put('/settings/company', { lock_date: '' });
await accounts.post('/journal', { ...rent, date: day(-10) });
check('nothing can be posted on or before the lock date', true);
await books('after planning and locking');

const dash = await get('/reports/dashboard');
check('dashboard loads', dash.months.length === 6 && dash.bank > 0);
const exported = await get('/export/journal');
check('journal export balances', exported.length > 500 && exported.reduce((s, r) => s + r.debit - r.credit, 0) === 0);

// ----- CRM: from an enquiry to an order -----
const pipe = await get('/deals');
check('the demo has open, won and lost deals, and the totals add up', pipe.summary.open + pipe.summary.won + pipe.summary.lost === pipe.rows.length && pipe.summary.open > 0 && pipe.summary.won > 0 && pipe.summary.lost > 0
  && pipe.summary.open_value === pipe.rows.filter((d) => !['won', 'lost'].includes(d.stage)).reduce((t, d) => t + d.value, 0));
const enquiry = { company: 'Smoke Test Café', title: 'Beans', source: 'Website', value: 5000, next_date: day(0), next_step: 'Call' };
await accounts.post('/deals', enquiry, 403);
await viewer.post('/deals', enquiry, 403);
await sales.post('/deals', { ...enquiry, source: 'Telepathy' }, 400);
const due = (await get('/reports/dashboard')).todo.follow_ups;
const deal = await sales.post('/deals', enquiry);
check('a follow-up due today appears on the dashboard', (await get('/reports/dashboard')).todo.follow_ups === due + 1);
await sales.post(`/deals/${deal.id}/contact`, { kind: 'call', note: 'Hello', date: day(5) }, 400);
await sales.post(`/deals/${deal.id}/contact`, { kind: 'call', note: 'Hello' });
check('recording a call moves a new deal to Contacted', (await get(`/deals/${deal.id}`)).deal.stage === 'contacted');
await sales.post(`/deals/${deal.id}/won`, {}, 400);
const quote = await sales.post(`/deals/${deal.id}/quote`, { lines: [{ product_id: item.id, qty: 2 }] });
await sales.post(`/deals/${deal.id}/quote`, { lines: [{ product_id: item.id, qty: 2 }] }, 400);
const added = (await get('/partners?kind=customer')).filter((p) => p.name === 'Smoke Test Café');
check('a quote makes the prospect a customer, once', added.length === 1 && (await get(`/partners/${added[0].id}`)).deals.length === 1);
await sales.post(`/deals/${deal.id}/won`);
const wonOrder = await get(`/orders/${quote.order_id}`);
check('winning the deal confirms the order', wonOrder.order.status === 'confirmed' && wonOrder.deal.id === deal.id);
await sales.post(`/deals/${deal.id}/lost`, { reason: 'Price' }, 400);
const second = await sales.post('/deals', { ...enquiry, company: 'Second Café' });
const secondQuote = await sales.post(`/deals/${second.id}/quote`, { lines: [{ product_id: item.id, qty: 1 }] });
await sales.post(`/deals/${second.id}/lost`, { reason: 'Price' });
check('losing a deal cancels its quote', (await get(`/orders/${secondQuote.order_id}`)).order.status === 'cancelled');
await books('after the CRM');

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
