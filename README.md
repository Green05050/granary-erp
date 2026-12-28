# Granary ERP

A small, complete ERP for a trading or light-manufacturing business: sales, purchasing, inventory,
production and double-entry accounting in one system, with user roles, an audit trail, credit notes,
demand forecasting and CSV import and export. It runs on Cloudflare Workers with a D1 (SQLite) database
and a React front end.

It ships with a fictional demo company, Harbour Lane Provisions Ltd, a food and gift wholesaler with six
months of trading history. The history is not hand-written data. It is produced by simulating the business
day by day through the same posting engine the live app uses, so every number in it reconciles.

It is also built to teach. Every document shows the journal entries and stock movements it posted, drawn
as T-accounts, and there is a built-in guide with exercises under "How an ERP works".

![A sales order showing its progress, its deliveries and invoices, and the ledger entries it posted as T-accounts](docs/screenshots/sales-order.png)

| | |
|---|---|
| ![Dashboard](docs/screenshots/dashboard.png) | ![Demand forecast and suggested reorder points](docs/screenshots/forecast.png) |
| ![Credit note with returned goods](docs/screenshots/credit-note.png) | ![Sign-in page with demo roles](docs/screenshots/sign-in.png) |

## What it does

| Area | Features |
|---|---|
| Sales | Quotes, sales orders, part deliveries, invoices, payments, credit notes, returns and refunds |
| Purchasing | Purchase orders, part receipts, supplier bills with three-way match, payments, supplier credits |
| Inventory | Products and services, stock ledger, moving-average costing, stock adjustments, reorder planning |
| Forecasting | Twelve weeks of demand per product, exponential smoothing, safety stock, suggested reorder points |
| Production | Bills of materials, work orders, component availability, cost roll-up into finished goods |
| Finance | Chart of accounts, automatic double-entry postings, manual journals, account ledgers, profit and loss, balance sheet, trial balance, aged receivables and payables |
| People | Sign-in, seven roles with separate permissions, an activity log of who did what |
| Data | CSV export of every list and report; CSV import of products, customers and suppliers with validation |
| Setup | Company name, currency, tax name and rates, account roles, demo data or empty books |

## Run it on your computer

You need Node.js 20 or later.

```bash
npm install
npm run preview        # builds the app, creates the local database, serves everything on http://localhost:8787
```

Open http://localhost:8787, choose the demo company and create your owner sign-in.

For development with live reload, run `npm run dev` and open http://localhost:5173 instead. That starts the
API (`wrangler dev`, port 8787) and the front end (`vite`, port 5173) together.

## Tests

```bash
npm test               # unit tests for the posting engine and the forecast; no database or server needed
npm run smoke          # end-to-end test against http://localhost:8787
```

The end-to-end test needs a system that has not been set up yet. Locally, delete the `.wrangler` folder,
run `npm run db:migrate`, start `npx wrangler dev --port 8787`, then run it. It creates the demo company,
signs in as several roles, walks every flow, and after each one checks that the trial balance balances,
that stock value equals the inventory accounts, and that customer and supplier balances equal the
receivable and payable accounts. GitHub Actions runs all of this on every push.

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
Reports and the forecast are recalculated from the ledgers every time they are opened.

```mermaid
flowchart TD
  S[Sales<br/>orders, deliveries, invoices] --> E
  P[Purchasing<br/>orders, receipts, bills] --> E
  M[Production<br/>recipes, work orders] --> E
  F[Finance<br/>payments, journals, credit notes] --> E
  E[Posting engine<br/>checks the rules, writes stock and money in one transaction]
  E --> SL[(Stock ledger<br/>every movement of goods, with its value)]
  E --> GL[(General ledger<br/>every debit and credit, always in balance)]
  SL --> SV[Stock on hand, reorder list, forecast]
  GL --> RV[Profit and loss, balance sheet, debts]
```

| Layer | Technology |
|---|---|
| Screens | React 18, TypeScript, Vite |
| API | Hono on Cloudflare Workers |
| Business rules | Plain TypeScript functions with no database access |
| Database | Cloudflare D1 (SQLite), 21 tables, versioned migrations |
| Tests | Vitest, an end-to-end Node script, GitHub Actions |

```
migrations/                Database schema, one file per version
worker/
  core/ctx.ts              Unit of work: collects changes, emits one atomic batch of SQL
  core/engine.ts           The business rules: what each document posts to stock and to the ledger
  core/forecast.ts         Demand forecast and reorder-point maths
  auth.ts                  Password hashing, sessions, roles and permissions
  seed.ts                  Chart of accounts and the demo company simulation
  index.ts                 App entry: sign-in check, CSRF check, audit trail, nightly demo rebuild
  routes/                  HTTP API (Hono), one file per area
  reports.ts               Dashboard, financial statements, aged debt
src/
  lib.tsx                  API client, formatting, CSV, shared components, the T-account view
  pages/                   One file per area of the app
tests/engine.test.ts       Unit tests
scripts/smoke.mjs          End-to-end test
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

**Segregation of duties.** Every signed-in user can read everything; a role decides what they can change.
Sales takes the order, the warehouse ships it, accounts invoices it and records the payment. The server
enforces this on every request and the interface hides what a role cannot do. Each change is written to an
activity log with the user's name and role.

**Reorder points come from demand.** For each product the system takes twelve weeks of demand (deliveries
plus use in production, less returns), fits simple exponential smoothing by choosing the weight that would
have predicted the past best, and uses the forecast error to size safety stock:
`reorder point = forecast × lead time + z × error × √lead time`, where z comes from the chosen service level.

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
| Sales | Customers, quotes and sales orders |
| Purchasing | Suppliers, purchase orders, products |
| Warehouse and production | Deliveries, receipts, stock adjustments, products, bills of materials, work orders |
| Accounts | Invoices, bills, payments, credit notes, journals, chart of accounts |
| Read only | Nothing |

### Security

- Passwords are hashed with PBKDF2-SHA256 (100,000 iterations, the most Workers allows) and a random salt.
- A session is a random 256-bit token in an `HttpOnly`, `SameSite=Lax`, `Secure` cookie. The database stores
  only its SHA-256 hash, and sessions expire after seven days.
- Five wrong passwords in a row lock an account for ten minutes.
- Requests that change data are refused if they come from another site's origin.
- The demo roles have no password; they exist only while the company is the demo and cannot reach users,
  settings or the erase function.

## How this was built

Scope, modules and feature priorities were set by Orhun Ozyurek. The code was written with Claude,
Anthropic's AI model, and then audited; the audit's findings are listed under Known limits.

## Known limits

This is a learning and portfolio project, not accounting software to run a real company on.

Found by audit and not yet fixed:

- A save is split into groups of 60 database statements, so a document with more than about 25 lines is not
  saved all-or-nothing
- No security headers (content security policy, frame protection) are sent
- No limit on sign-in attempts per visitor, and the account lockout can be used to lock out its real owner
- Simultaneous actions on the same record are stopped only by unique journal numbers, with an unhelpful message
- Any date is accepted; there are no accounting periods to close
- Lists stop at 300 to 500 rows with no paging
- Text fields have no length limit, and CSV exports do not neutralise cells that begin with a formula character
- The screens have no automated tests and share no type definitions with the API

Missing on purpose:

- Password reset by email, two-factor sign-in, and per-record permissions (every role can read everything)
- Multiple warehouses, batches, serial numbers, expiry dates
- Multiple currencies; currencies without two decimal places
- Tax returns, period closing and year-end
- Labour and overhead in production cost; price variances between order and bill
- Seasonality and trend in the forecast; it is a single smoothed level
- A return does not reopen the order it came from
- Document numbers can have gaps if a save fails

## Licence

MIT. The demo company, its customers, suppliers, staff and contact details are fictional.
