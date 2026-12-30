# Granary ERP

**Try it: [erp.orhunozyurek.com](https://erp.orhunozyurek.com).** Pick a role and you get your own copy of the demo
company, so you can change anything. No sign-up.

**The business problem.** A small manufacturer usually runs on separate spreadsheets: one for orders,
one for stock, one for suppliers, and an accounts package that knows about none of them. The same sale
gets typed three times, the stock figure is whatever someone last remembered to change, and nobody
can say what a product really costs to make or whether next month's rent is covered.

**The solution.** One system in which a business event is recorded once and everything else follows
from it. Deliver an order and stock falls, the cost of those goods becomes an expense, and the
customer can be invoiced, with no retyping. On top of that single set of records sit the things a
manager needs: what to make and buy next, which suppliers to trust, and whether the business is on
budget and will have cash.

Granary is a small, complete ERP for a trading or light-manufacturing business: CRM, sales, purchasing,
inventory, production and double-entry accounting, with production planning, supplier scoring,
budgets, a cash-flow forecast, user roles and an audit trail. It runs on Cloudflare Workers with a D1
(SQLite) database and a React front end.

It ships with a fictional demo company, Harbour Lane Coffee Roasters Ltd, which buys green coffee and
packaging, roasts and packs its own blends, and sells to cafés, shops and offices. Its trading history is
not hand-written data. It is produced by simulating the business day by day through the same posting
engine the live app uses, so every number in it reconciles.

It is also built to teach. Every document shows the journal entries and stock movements it posted, drawn
as T-accounts, and there is a built-in guide with exercises under "How an ERP works".

The [`analytics/`](analytics/) folder holds four projects that use the same data: a SQL reporting model
with graded questions (SQLite and PostgreSQL), an Excel financial model, a Power BI report, and a
Python forecasting engine.

![A sales order showing its progress, its deliveries and invoices, and the ledger entries it posted as T-accounts](docs/screenshots/sales-order.png)

| | |
|---|---|
| ![Dashboard](docs/screenshots/dashboard.png) | ![Production plan: what to make and buy, in order](docs/screenshots/production-plan.png) |
| ![The week-by-week working behind the plan](docs/screenshots/production-plan-detail.png) | ![Demand forecast with four methods compared](docs/screenshots/forecast.png) |
| ![Supplier scorecard](docs/screenshots/supplier-scorecard.png) | ![Budget against actual](docs/screenshots/budget.png) |
| ![CRM pipeline: open deals by stage](docs/screenshots/crm-pipeline.png) | ![A deal with its quote, next step and history](docs/screenshots/crm-deal.png) |
| ![Cash-flow forecast](docs/screenshots/cash-flow.png) | ![Credit note with returned goods](docs/screenshots/credit-note.png) |

## What it does

| Area | Features |
|---|---|
| CRM | Enquiries through a pipeline (new, contacted, quoted, won, lost), a log of calls and emails, follow-ups due, win rate and reasons for losing. A quote raised on a deal becomes the sales order when it is won |
| Sales | Quotes, sales orders, part deliveries, invoices, payments, credit notes, returns and refunds |
| Purchasing | Purchase orders, part receipts, supplier bills with three-way match, payments, supplier credits |
| Suppliers | Price and lead time per supplier per product, a scorecard from delivery records, a sourcing recommendation |
| Inventory | Products and services, stock ledger, moving-average costing, stock adjustments, reorder planning |
| Forecasting | Twelve weeks of demand per product, four methods compared, safety stock, suggested reorder points |
| Production | Bills of materials several levels deep, work orders, component availability, cost roll-up |
| Planning | A production plan (MRP): forecast demand exploded through the bills of materials into dated runs and purchases |
| Finance | Chart of accounts, automatic double-entry postings, manual journals, profit and loss, balance sheet, trial balance, aged debts, a lock date for closed periods |
| Financial planning | Monthly budgets, budget against actual with variances, a weekly cash-flow forecast, what-if scenarios |
| People | Sign-in, seven roles with separate permissions, an activity log of who did what |
| Data | CSV export of every list and report; CSV import of products, customers and suppliers with validation |
| Setup | Company name, currency, tax name and rates, account roles, demo data or empty books |

## Run it on your computer

You need Node.js 22 or later.

```bash
npm install
npm run preview        # builds the app, creates the local database, serves everything on http://localhost:8787
```

Open http://localhost:8787, choose the demo company and create your owner sign-in.

For development with live reload, run `npm run dev` and open http://localhost:5173 instead. That starts the
API (`wrangler dev`, port 8787) and the front end (`vite`, port 5173) together.

## Tests

```bash
npm test               # 26 tests: the posting engine, forecasting, production planning, controls, CRM and the private demo
npm run smoke          # 126 end-to-end checks against http://localhost:8787
```

The unit tests need no database or server, because the business rules are plain functions. The demo tests
run the real API on two visitors' copies side by side and check that neither sees the other's changes.

The end-to-end test needs a system that has not been set up yet. Locally, delete the `.wrangler` folder,
run `npm run db:migrate`, start `npx wrangler dev --port 8787`, then run it. It creates the demo company,
adds staff with different roles, and walks every flow. After each one it checks that the trial balance
balances, that stock value equals the inventory accounts, and that customer and supplier balances equal
the receivable and payable accounts. It also sends requests at the same moment to prove nothing is saved
twice, checks what each role is refused, and checks the security headers.

GitHub Actions runs both on every push, then rebuilds the analytics warehouse, reconciles it to the
ledgers, runs every SQL answer and checks the Power BI project against the data. A second job loads the model into PostgreSQL and checks that all
26 PostgreSQL answers match the SQLite ones.

## Deploy to Cloudflare

The free plan is enough.

```bash
npx wrangler login
npx wrangler d1 create granary       # prints a database_id
```

Paste that id into `wrangler.jsonc`, then:

```bash
npm run deploy                        # builds, applies migrations to the remote database, deploys the Worker
```

Open the site and complete the first-run screen. Whoever does that becomes the owner, so do it straight away.

## How it is put together

Sales, purchasing, production and finance never change stock or money directly. Each hands a document to
the posting engine, which checks the business rules and writes to the two ledgers in one transaction.
Reports, forecasts and plans are recalculated from the ledgers every time they are opened.

```mermaid
flowchart TD
  S[Sales<br/>orders, deliveries, invoices] --> E
  P[Purchasing<br/>orders, receipts, bills] --> E
  M[Production<br/>recipes, work orders] --> E
  F[Finance<br/>payments, journals, credit notes] --> E
  E[Posting engine<br/>checks the rules, writes stock and money in one transaction]
  E --> SL[(Stock ledger<br/>every movement of goods, with its value)]
  E --> GL[(General ledger<br/>every debit and credit, always in balance)]
  SL --> SV[Stock on hand, forecast, production plan, supplier scores]
  GL --> RV[Profit and loss, balance sheet, budget variances, cash flow]
```

| Layer | Technology |
|---|---|
| Screens | React 18, TypeScript, Vite |
| API | Hono on Cloudflare Workers |
| Business rules | Plain TypeScript functions with no database access |
| Database | Cloudflare D1 (SQLite), 27 tables, versioned migrations |
| Demo | The same API and SQLite (sql.js) running in the visitor's browser |
| Tests | Vitest, an end-to-end Node script, GitHub Actions |
| Analytics | SQL (SQLite and PostgreSQL), Excel, Python (pandas, statsmodels), Power BI |

```
migrations/                Database schema, one file per version
worker/
  core/ctx.ts              Unit of work: collects changes, emits one atomic batch of SQL with a staleness check
  core/engine.ts           The business rules: what each document posts to stock and to the ledger
  core/crm.ts              Deals: stages, quoting, winning and losing
  core/forecast.ts         Four forecasting methods, how they are scored, and reorder-point maths
  core/mrp.ts              Production planning: time-phased, multi-level MRP
  queries.ts               Demand history, supplier scorecard and sourcing recommendation
  auth.ts                  Password hashing, sessions, roles, permissions and sign-in limits
  seed.ts                  Chart of accounts and the demo company simulation
  app.ts                   The API: sign-in check, CSRF check, audit trail, routes
  index.ts                 Worker entry: serves the API, nightly demo rebuild
  routes/                  HTTP API (Hono), one file per area
  reports.ts               Dashboard, financial statements, aged debt
src/
  lib.tsx                  API client, formatting, CSV, shared components, the T-account view
  pages/                   One file per area of the app
  demo/                    The private demo: the API and an SQLite database inside the visitor's browser
tests/engine.test.ts       Unit tests for the business rules
tests/demo.test.ts         The API on two private demo copies, side by side
scripts/smoke.mjs          End-to-end test
scripts/export-demo.ts     Writes the demo company to a SQLite file for the analytics projects
analytics/                 SQL reporting model and questions, Excel model, Power BI report, Python forecasting engine
```

### Design decisions

**Two ledgers, append-only.** Stock quantity and account balances are never typed in. They are the sum of
`stock_moves` and `journal_lines`, and those tables are only ever added to. This is what makes the numbers
explainable: any balance can be traced to the documents behind it.

**Corrections are new documents.** A posted invoice is never edited or deleted. A credit note reverses part
or all of it with its own journal entry, and if goods come back a stock movement returns them at the cost
they left at. The credit is set against whatever is unpaid on the original; anything beyond that is a
refund due.

**Business rules are pure functions.** `engine.ts` does not touch the database. Each operation receives
rows that were loaded up front, changes them through a `Ctx`, and the `Ctx` produces SQL that is sent as a
single D1 batch, which is a transaction. An operation that fails halfway saves nothing. It also means the
rules can be unit-tested in milliseconds, and that the demo data can be generated in memory and written in
a handful of batches.

**Sales and purchases share tables.** `orders`, `shipments` and `invoices` each have a `kind` column, and
credit notes are invoices with `is_credit` set. A purchase is a sale seen from the other side, so one set
of code handles both directions.

**Money is stored in minor units.** Amounts are integers (pence), never floating point. Stock is valued at
moving-average cost, and when the last unit of a product leaves, it takes all remaining value with it so
that rounding can never leave pennies behind. The inventory accounts therefore always equal the stock
valuation exactly; the tests check this.

**Account roles.** The engine never refers to an account by code. It asks for the account holding a role
(`bank`, `ar`, `inventory`, …), and roles can be reassigned in the chart of accounts. That is how the same
code can serve businesses with different charts.

**Segregation of duties.** A role decides what a user can change. Sales takes the order, the warehouse
ships it, accounts invoices it and records the payment. Every role can see orders, stock and documents, but
only the owner, the manager, accounts and the read-only role can open the ledger, the financial reports,
the budget and the cash-flow forecast. The server enforces this on every request and the interface hides
what a role cannot do. Each change is written to an activity log with the user's name and role.

**Two people saving at once.** Every save bumps a version number stored in the database. An operation
reads that number when it starts, and its first SQL statement fails a `CHECK` constraint if the number has
moved, which cancels the whole batch. The loser is told to retry and the screen does so once by itself.
This is optimistic locking: no locks are held, and nothing is ever saved on top of data it did not see.

**Every demo visitor gets their own company.** Choosing a demo role builds a private copy of the demo company in
an SQLite database inside the visitor's browser, and the same API code the Worker runs answers from it there.
`src/demo/d1.ts` makes that database look like D1, so no business rule is written twice. Visitors can change
anything without seeing each other's work, nothing they type reaches the server, and a busy demo costs nothing to
host. The copy is kept in that browser for seven days, or until the visitor chooses "Start over". The code and
SQLite (about 400 kB compressed) are downloaded only when someone opens the demo. The owner still signs in to the
company on the server, which is rebuilt every night while it is the demo.

**Closed periods stay closed.** The owner can set a lock date. Nothing can be posted on or before it,
whether a delivery, an invoice, a payment or a journal. Dates before 2000 or more than a year ahead are
refused as typing mistakes.

**Reorder points come from demand.** For each product the system takes twelve weeks of demand (deliveries
plus use in production, less returns) and tries four methods on it: same as last week, a four-week
average, exponential smoothing, and Holt's method with a trend. Each is scored by forecasting every past
week from the weeks before it. The method with the smallest error is used, and a more complicated method
must win by a clear margin. The error then sizes safety stock:
`reorder point = forecast × lead time + z × error × √lead time`, where z comes from the chosen service level.

**The production plan is MRP.** `mrp.ts` starts from forecast customer demand and works week by week,
parents before components. When stock would fall below safety stock it plans a batch, passes the need for
materials down the bill of materials to the week production starts, and orders bought items a lead time
ahead. It is a pure function, tested without a database, including a three-level recipe.

**Supplier scores come from documents.** On-time delivery compares each purchase order's promised date
with its last receipt; quality is the value of supplier credits against bills. Nobody rates a supplier by
hand. The sourcing recommendation is the cheapest supplier scoring 70 or more.

**A deal and its quote are one thing.** Quoting a deal creates a draft sales order and links the two. Winning the deal
confirms that order, and confirming the order wins the deal, so sales and the warehouse never hold different
versions of what was agreed. The deal reads its value from the quote rather than keeping a second figure.

**Rates and prices are copied onto documents.** An order line stores the price and tax rate it was written
with. Changing a product's price later does not alter history.

### What each step posts

| Step | Debit | Credit |
|---|---|---|
| Goods receipt | Inventory | Goods received not invoiced |
| Supplier bill | Goods received not invoiced, tax on purchases | Accounts payable |
| Supplier payment | Accounts payable | Bank |
| Delivery | Cost of goods sold | Inventory |
| Customer invoice | Accounts receivable | Sales, tax on sales |
| Customer payment | Bank | Accounts receivable |
| Credit note | Sales, tax on sales | Accounts receivable |
| Goods returned by a customer | Inventory | Cost of goods sold |
| Refund to a customer | Accounts receivable | Bank |
| Supplier credit, goods sent back | Accounts payable | Inventory, tax on purchases, stock adjustments (price gap) |
| Work order completed | Finished goods | Inventory (components) |
| Stock adjustment | Inventory or Stock adjustments | Stock adjustments or Inventory |

### Roles

| Role | May change |
|---|---|
| Owner | Everything, including users, settings and erasing data |
| General manager | Sales, purchasing, warehouse and accounts work |
| Sales | Deals, customers, quotes and sales orders |
| Purchasing | Suppliers, purchase orders, products |
| Warehouse and production | Deliveries, receipts, stock adjustments, products, bills of materials, work orders |
| Accounts | Invoices, bills, payments, credit notes, journals, chart of accounts |
| Read only | Nothing |

### Security

- Passwords are hashed with PBKDF2-SHA256 (100,000 iterations, the most Workers allows) and a random salt.
- A session is a random 256-bit token in an `HttpOnly`, `SameSite=Lax`, `Secure` cookie. The database stores
  only its SHA-256 hash, and sessions expire after seven days.
- Five wrong passwords block that visitor for that account for ten minutes. The block is per visitor, so
  someone guessing passwords cannot lock the real owner out. Each visitor is also limited to 40 sign-ins
  in ten minutes.
- Requests that change data are refused if they come from another site's origin.
- Pages are sent with a content security policy that allows scripts, styles and fonts from this site only,
  and may not be shown inside a frame. It also allows WebAssembly, which the demo's SQLite needs. API replies are never cached.
- Text fields have length limits, and CSV exports put an apostrophe in front of any typed text that a
  spreadsheet would read as a formula.
- The demo roles cannot sign in to the server at all. They work only on the visitor's own copy, in their browser.

## Analytics projects

[`analytics/`](analytics/) uses three years of the same demo company. Each project has its own README.

| Project | What is in it |
|---|---|
| [SQL](analytics/sql/) | A star schema built from the ERP's tables in plain SQL, reconciled to the ledgers, and 26 graded questions from `SELECT` to window functions. Answered for SQLite and for PostgreSQL, with a script that checks the two agree |
| [Excel](analytics/excel/) | A financial model with live formulas: budget against actual (`SUMIFS`), a product lookup (`INDEX`, `MATCH`, `XLOOKUP`), a PivotTable and a scenario sheet |
| [Power BI](analytics/powerbi/) | A three-page report saved as a Power BI project: a star schema with 16 relationships, 40 DAX measures, and sales, finance and operations pages. Checked by script; not yet opened in Power BI Desktop, which needs Windows |
| [Forecasting](analytics/forecasting/) | Seven methods, from naive to Holt-Winters and ARIMA, tested by rolling-origin validation, with the scores, charts and a plain account of where the results mislead |

## How this was built

Scope, modules and feature priorities were set by Orhun Ozyurek. The code was written with Claude,
Anthropic's AI model. It was then audited as a senior ERP architect would review it, and the weaknesses
that audit found were fixed; what remains is listed below.

All data is synthetic. The demo company, its figures and its seasonality are generated by code and do not
describe any real business.

## Known limits

This is a learning and portfolio project, not accounting software to run a real company on.

Still open:

- The screens have no automated tests, and the web app does not share type definitions with the API
- It has not been tested under load
- The CRM has no email link or reminders, and a deal belongs to the company rather than to one salesperson
- The optimistic lock is one version number for the whole company, so any two saves at the same moment
  clash, even unrelated ones. That is fine for a small team and would not suit a busy one
- The production plan assumes unlimited capacity: it does not know how many batches the roaster can do in a day
- The cash-flow forecast leaves out tax payments and assumes customers pay on their due date
- The Power BI report has been checked against Microsoft's file schemas and the data, but not opened in Power BI Desktop,
  so its measures have not been run there
- The Excel model was checked by recalculating it in LibreOffice, not opened in Excel itself

Missing on purpose:

- Password reset by email, two-factor sign-in, and permissions on individual records
- Multiple warehouses, batches, serial numbers, expiry dates
- Multiple currencies; currencies without two decimal places
- Tax returns and year-end closing entries
- Labour and overhead in production cost; price variances between order and bill
- Seasonality in the in-app forecast, which has only twelve weeks to work with (the Python engine tests seasonal methods on three years)
- A return does not reopen the order it came from
- Document numbers can have gaps if a save fails

## Licence

MIT. The demo company, its customers, suppliers, staff and contact details are fictional.
