-- The reporting model as PostgreSQL tables: typed columns, primary keys and foreign keys.
--
-- SQLite stores whatever it is given, so the SQLite version of this model has no declared types.
-- PostgreSQL makes you say what each column is, and then holds you to it:
--   NUMERIC(12,2) for money, so sums are exact and never 0.30000000000000004
--   DATE for dates, so they can be subtracted and truncated without string tricks
--   BOOLEAN for yes/no, so a filter reads `WHERE is_credit_note`
--   REFERENCES, so a fact row cannot point at a product or a date that does not exist
--
-- load.py runs this file and then copies the CSV files in.

DROP TABLE IF EXISTS fact_sales, fact_purchases, fact_purchase_orders, fact_stock_moves, fact_gl, fact_budget, fact_production,
                     dim_date, dim_product, dim_customer, dim_supplier, dim_account CASCADE;

-- ---------------------------------------------------------------- dimensions

CREATE TABLE dim_date (
  date_key     INTEGER PRIMARY KEY,            -- 20261231
  date         DATE NOT NULL UNIQUE,
  year         SMALLINT NOT NULL,
  quarter      SMALLINT NOT NULL CHECK (quarter BETWEEN 1 AND 4),
  month        SMALLINT NOT NULL CHECK (month BETWEEN 1 AND 12),
  month_name   TEXT NOT NULL,
  year_month   CHAR(7) NOT NULL,               -- '2026-12'
  week_start   DATE NOT NULL,                  -- the Monday of that week
  day_of_week  SMALLINT NOT NULL CHECK (day_of_week BETWEEN 1 AND 7),
  day_name     TEXT NOT NULL,
  is_weekend   BOOLEAN NOT NULL
);

CREATE TABLE dim_product (
  product_key    TEXT PRIMARY KEY,
  sku            TEXT NOT NULL UNIQUE,
  product_name   TEXT NOT NULL,
  category       TEXT NOT NULL,
  unit           TEXT NOT NULL,
  product_type   TEXT NOT NULL CHECK (product_type IN ('Made', 'Bought', 'Service')),
  list_price     NUMERIC(12,2) NOT NULL,
  purchase_price NUMERIC(12,2) NOT NULL,
  lead_time_days INTEGER NOT NULL,
  reorder_point  NUMERIC(12,3) NOT NULL,
  reorder_qty    NUMERIC(12,3) NOT NULL,
  main_supplier  TEXT
);

CREATE TABLE dim_customer (
  customer_key  TEXT PRIMARY KEY,
  customer_name TEXT NOT NULL,
  city          TEXT,
  segment       TEXT,
  terms_days    INTEGER NOT NULL
);

CREATE TABLE dim_supplier (
  supplier_key  TEXT PRIMARY KEY,
  supplier_name TEXT NOT NULL,
  city          TEXT,
  terms_days    INTEGER NOT NULL
);

CREATE TABLE dim_account (
  account_key  TEXT PRIMARY KEY,
  code         TEXT NOT NULL UNIQUE,
  account_name TEXT NOT NULL,
  account_type TEXT NOT NULL,
  statement    TEXT NOT NULL CHECK (statement IN ('Profit and loss', 'Balance sheet')),
  normal_sign  SMALLINT NOT NULL CHECK (normal_sign IN (1, -1))
);

-- ---------------------------------------------------------------- facts

CREATE TABLE fact_sales (
  sales_line_id  BIGINT PRIMARY KEY,
  date_key       INTEGER NOT NULL REFERENCES dim_date,
  customer_key   TEXT NOT NULL REFERENCES dim_customer,
  product_key    TEXT NOT NULL REFERENCES dim_product,
  invoice_number TEXT NOT NULL,
  order_number   TEXT NOT NULL,
  is_credit_note BOOLEAN NOT NULL,
  credit_reason  TEXT,                          -- NULL on ordinary invoice lines
  quantity       NUMERIC(12,3) NOT NULL,
  unit_price     NUMERIC(12,2) NOT NULL,
  net_amount     NUMERIC(12,2) NOT NULL,
  tax_amount     NUMERIC(12,2) NOT NULL,
  cost_amount    NUMERIC(12,2) NOT NULL,
  terms_days     INTEGER NOT NULL,
  payment_status TEXT NOT NULL
);

CREATE TABLE fact_purchases (
  purchase_line_id BIGINT PRIMARY KEY,
  date_key         INTEGER NOT NULL REFERENCES dim_date,
  supplier_key     TEXT NOT NULL REFERENCES dim_supplier,
  product_key      TEXT NOT NULL REFERENCES dim_product,
  bill_number      TEXT NOT NULL,
  order_number     TEXT NOT NULL,
  is_credit_note   BOOLEAN NOT NULL,
  quantity         NUMERIC(12,3) NOT NULL,
  unit_price       NUMERIC(12,2) NOT NULL,
  net_amount       NUMERIC(12,2) NOT NULL
);

CREATE TABLE fact_purchase_orders (
  purchase_order_id TEXT PRIMARY KEY,
  order_number      TEXT NOT NULL UNIQUE,
  date_key          INTEGER NOT NULL REFERENCES dim_date,
  supplier_key      TEXT NOT NULL REFERENCES dim_supplier,
  order_date        DATE NOT NULL,
  promised_date     DATE NOT NULL,
  received_date     DATE NOT NULL,
  deliveries        INTEGER NOT NULL,
  quoted_lead_days  INTEGER NOT NULL,
  actual_lead_days  INTEGER NOT NULL,
  days_late         INTEGER NOT NULL CHECK (days_late >= 0),
  on_time           BOOLEAN NOT NULL,
  in_one_delivery   BOOLEAN NOT NULL,
  order_value       NUMERIC(12,2) NOT NULL
);

CREATE TABLE fact_stock_moves (
  move_id         BIGINT PRIMARY KEY,
  date_key        INTEGER NOT NULL REFERENCES dim_date,
  product_key     TEXT NOT NULL REFERENCES dim_product,
  move_type       TEXT NOT NULL,
  document_number TEXT NOT NULL,
  quantity        NUMERIC(12,3) NOT NULL,
  value           NUMERIC(12,2) NOT NULL
);

CREATE TABLE fact_gl (
  gl_line_id   BIGINT PRIMARY KEY,
  date_key     INTEGER NOT NULL REFERENCES dim_date,
  account_key  TEXT NOT NULL REFERENCES dim_account,
  entry_number TEXT NOT NULL,
  source       TEXT NOT NULL,
  description  TEXT NOT NULL,
  debit        NUMERIC(12,2) NOT NULL CHECK (debit >= 0),
  credit       NUMERIC(12,2) NOT NULL CHECK (credit >= 0),
  amount       NUMERIC(12,2) NOT NULL,
  CHECK (amount = debit - credit)
);

CREATE TABLE fact_budget (
  date_key      INTEGER NOT NULL REFERENCES dim_date,   -- the first day of the month
  account_key   TEXT NOT NULL REFERENCES dim_account,
  budget_amount NUMERIC(12,2) NOT NULL,
  PRIMARY KEY (date_key, account_key)
);

CREATE TABLE fact_production (
  work_order_id     TEXT PRIMARY KEY,
  work_order_number TEXT NOT NULL UNIQUE,
  date_key          INTEGER NOT NULL REFERENCES dim_date,
  product_key       TEXT NOT NULL REFERENCES dim_product,
  quantity          NUMERIC(12,3) NOT NULL,
  total_cost        NUMERIC(12,2) NOT NULL,
  unit_cost         NUMERIC(12,4) NOT NULL
);

-- A foreign key is checked on every insert but is not indexed by itself. These speed up the joins.
CREATE INDEX ON fact_sales (date_key);
CREATE INDEX ON fact_sales (product_key);
CREATE INDEX ON fact_sales (customer_key);
CREATE INDEX ON fact_gl (account_key, date_key);
CREATE INDEX ON fact_stock_moves (product_key, date_key);
