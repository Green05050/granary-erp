-- Granary ERP schema.
-- Money is stored as integers in minor units (pence, cents). Quantities are REAL, rounded to 3 dp.
-- Sales and purchases share tables (orders, shipments, invoices) and differ only by `kind`,
-- the same way larger ERPs model them: a purchase is a sale seen from the other side.

CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Chart of accounts. `role` tells the posting engine which account to use
-- for automatic entries (bank, ar, ap, inventory, ...). One account per role.
CREATE TABLE accounts (
  id       TEXT PRIMARY KEY,
  code     TEXT NOT NULL UNIQUE,
  name     TEXT NOT NULL,
  type     TEXT NOT NULL CHECK (type IN ('asset','liability','equity','income','cost_of_sales','expense')),
  role     TEXT,
  archived INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE tax_codes (
  id   TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  rate REAL NOT NULL
);

CREATE TABLE partners (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('customer','supplier')),
  name       TEXT NOT NULL,
  contact    TEXT NOT NULL DEFAULT '',
  email      TEXT NOT NULL DEFAULT '',
  phone      TEXT NOT NULL DEFAULT '',
  city       TEXT NOT NULL DEFAULT '',
  terms_days INTEGER NOT NULL DEFAULT 30,
  notes      TEXT NOT NULL DEFAULT '',
  archived   INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE products (
  id                 TEXT PRIMARY KEY,
  sku                TEXT NOT NULL UNIQUE,
  name               TEXT NOT NULL,
  kind               TEXT NOT NULL CHECK (kind IN ('stock','service')),
  category           TEXT NOT NULL DEFAULT '',
  uom                TEXT NOT NULL DEFAULT 'each',
  sale_price         INTEGER NOT NULL DEFAULT 0,
  purchase_price     INTEGER NOT NULL DEFAULT 0,
  tax_code_id        TEXT REFERENCES tax_codes(id),
  supplier_id        TEXT REFERENCES partners(id),
  expense_account_id TEXT REFERENCES accounts(id),
  reorder_point      REAL NOT NULL DEFAULT 0,
  reorder_qty        REAL NOT NULL DEFAULT 0,
  manufactured       INTEGER NOT NULL DEFAULT 0,
  -- Running totals kept in step with stock_moves by the posting engine.
  -- Average cost = stock_value / on_hand (moving average).
  on_hand            REAL NOT NULL DEFAULT 0,
  stock_value        INTEGER NOT NULL DEFAULT 0,
  archived           INTEGER NOT NULL DEFAULT 0
);

-- The stock ledger: every change in quantity, with its value. Never edited, only added to.
CREATE TABLE stock_moves (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  date       TEXT NOT NULL,
  product_id TEXT NOT NULL REFERENCES products(id),
  qty        REAL NOT NULL,
  value      INTEGER NOT NULL,
  ref_type   TEXT NOT NULL,
  ref_id     TEXT NOT NULL,
  ref_number TEXT NOT NULL,
  root_type  TEXT,
  root_id    TEXT,
  note       TEXT NOT NULL DEFAULT ''
);
CREATE INDEX stock_moves_product ON stock_moves(product_id, date);
CREATE INDEX stock_moves_root ON stock_moves(root_id);

CREATE TABLE orders (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('sale','purchase')),
  number     TEXT NOT NULL UNIQUE,
  partner_id TEXT NOT NULL REFERENCES partners(id),
  date       TEXT NOT NULL,
  due_date   TEXT,
  status     TEXT NOT NULL CHECK (status IN ('draft','confirmed','done','cancelled')),
  notes      TEXT NOT NULL DEFAULT '',
  subtotal   INTEGER NOT NULL DEFAULT 0,
  tax        INTEGER NOT NULL DEFAULT 0,
  total      INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX orders_kind ON orders(kind, date);

CREATE TABLE order_lines (
  id           TEXT PRIMARY KEY,
  order_id     TEXT NOT NULL REFERENCES orders(id),
  line_no      INTEGER NOT NULL,
  product_id   TEXT NOT NULL REFERENCES products(id),
  description  TEXT NOT NULL,
  qty          REAL NOT NULL,
  unit_price   INTEGER NOT NULL,
  tax_rate     REAL NOT NULL,
  qty_moved    REAL NOT NULL DEFAULT 0,   -- delivered (sale) or received (purchase)
  qty_invoiced REAL NOT NULL DEFAULT 0    -- invoiced (sale) or billed (purchase)
);
CREATE INDEX order_lines_order ON order_lines(order_id);

-- Deliveries (stock out to a customer) and receipts (stock in from a supplier).
CREATE TABLE shipments (
  id       TEXT PRIMARY KEY,
  kind     TEXT NOT NULL CHECK (kind IN ('delivery','receipt')),
  number   TEXT NOT NULL UNIQUE,
  order_id TEXT NOT NULL REFERENCES orders(id),
  date     TEXT NOT NULL
);
CREATE INDEX shipments_order ON shipments(order_id);

CREATE TABLE shipment_lines (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  shipment_id   TEXT NOT NULL REFERENCES shipments(id),
  order_line_id TEXT NOT NULL REFERENCES order_lines(id),
  product_id    TEXT NOT NULL REFERENCES products(id),
  qty           REAL NOT NULL,
  value         INTEGER NOT NULL
);
CREATE INDEX shipment_lines_shipment ON shipment_lines(shipment_id);

-- Customer invoices and supplier bills.
CREATE TABLE invoices (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('invoice','bill')),
  number      TEXT NOT NULL UNIQUE,
  partner_ref TEXT NOT NULL DEFAULT '',
  partner_id  TEXT NOT NULL REFERENCES partners(id),
  order_id    TEXT NOT NULL REFERENCES orders(id),
  date        TEXT NOT NULL,
  due_date    TEXT NOT NULL,
  subtotal    INTEGER NOT NULL,
  tax         INTEGER NOT NULL,
  total       INTEGER NOT NULL,
  paid        INTEGER NOT NULL DEFAULT 0,
  status      TEXT NOT NULL CHECK (status IN ('open','paid'))
);
CREATE INDEX invoices_kind ON invoices(kind, date);
CREATE INDEX invoices_order ON invoices(order_id);

CREATE TABLE invoice_lines (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_id    TEXT NOT NULL REFERENCES invoices(id),
  order_line_id TEXT NOT NULL REFERENCES order_lines(id),
  product_id    TEXT NOT NULL REFERENCES products(id),
  description   TEXT NOT NULL,
  qty           REAL NOT NULL,
  unit_price    INTEGER NOT NULL,
  tax_rate      REAL NOT NULL,
  amount        INTEGER NOT NULL,
  tax           INTEGER NOT NULL
);
CREATE INDEX invoice_lines_invoice ON invoice_lines(invoice_id);

CREATE TABLE payments (
  id         TEXT PRIMARY KEY,
  number     TEXT NOT NULL UNIQUE,
  date       TEXT NOT NULL,
  direction  TEXT NOT NULL CHECK (direction IN ('in','out')),
  partner_id TEXT NOT NULL REFERENCES partners(id),
  invoice_id TEXT NOT NULL REFERENCES invoices(id),
  amount     INTEGER NOT NULL,
  method     TEXT NOT NULL DEFAULT 'Bank transfer'
);
CREATE INDEX payments_invoice ON payments(invoice_id);

-- Bill of materials: what goes into one batch of a manufactured product.
CREATE TABLE boms (
  id         TEXT PRIMARY KEY,
  product_id TEXT NOT NULL UNIQUE REFERENCES products(id),
  output_qty REAL NOT NULL DEFAULT 1
);

CREATE TABLE bom_lines (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  bom_id       TEXT NOT NULL REFERENCES boms(id),
  component_id TEXT NOT NULL REFERENCES products(id),
  qty          REAL NOT NULL
);

CREATE TABLE work_orders (
  id             TEXT PRIMARY KEY,
  number         TEXT NOT NULL UNIQUE,
  product_id     TEXT NOT NULL REFERENCES products(id),
  qty            REAL NOT NULL,
  date           TEXT NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('planned','done','cancelled')),
  completed_date TEXT,
  cost           INTEGER NOT NULL DEFAULT 0
);

-- The general ledger. Every entry balances: total debits = total credits.
CREATE TABLE journal_entries (
  id         TEXT PRIMARY KEY,
  number     TEXT NOT NULL UNIQUE,
  date       TEXT NOT NULL,
  memo       TEXT NOT NULL,
  ref_type   TEXT NOT NULL,          -- what created it: delivery, receipt, invoice, bill, payment, work_order, adjustment, manual
  ref_id     TEXT,
  ref_number TEXT,
  root_type  TEXT,                   -- the document chain it belongs to (order or work_order)
  root_id    TEXT
);
CREATE INDEX journal_entries_date ON journal_entries(date);
CREATE INDEX journal_entries_root ON journal_entries(root_id);

CREATE TABLE journal_lines (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  entry_id   TEXT NOT NULL REFERENCES journal_entries(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  debit      INTEGER NOT NULL DEFAULT 0,
  credit     INTEGER NOT NULL DEFAULT 0,
  partner_id TEXT
);
CREATE INDEX journal_lines_entry ON journal_lines(entry_id);
CREATE INDEX journal_lines_account ON journal_lines(account_id);
