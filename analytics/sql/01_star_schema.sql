-- Builds the reporting model (a star schema) from the ERP's own tables.
--
-- The ERP database is laid out for recording transactions: many narrow tables, amounts in pence,
-- one row per document. That is awkward to report from. A star schema turns it round:
--
--   fact tables       one row per thing that happened (a sale line, a stock movement, a ledger line)
--   dimension tables  the things you slice by (date, product, customer, supplier, account)
--
-- Every fact row points at its dimensions, so any question becomes "sum a fact, grouped by a dimension".
-- The ERP database is attached as `erp`. Money is converted from pence to pounds here, once.

-- ---------------------------------------------------------------- dimensions

-- One row per calendar day from the first transaction to the end of the last budget month.
CREATE TABLE dim_date AS
WITH RECURSIVE days(d) AS (
  SELECT (SELECT MIN(date) FROM erp.journal_entries)
  UNION ALL
  SELECT date(d, '+1 day') FROM days
  WHERE d < (SELECT date(MAX(month) || '-01', '+1 month', '-1 day') FROM erp.budgets)
)
SELECT
  CAST(strftime('%Y%m%d', d) AS INTEGER)                    AS date_key,
  d                                                          AS date,
  CAST(strftime('%Y', d) AS INTEGER)                         AS year,
  (CAST(strftime('%m', d) AS INTEGER) + 2) / 3               AS quarter,
  CAST(strftime('%m', d) AS INTEGER)                         AS month,
  substr('JanFebMarAprMayJunJulAugSepOctNovDec', 3 * CAST(strftime('%m', d) AS INTEGER) - 2, 3) AS month_name,
  strftime('%Y-%m', d)                                       AS year_month,
  date(d, '-' || ((CAST(strftime('%w', d) AS INTEGER) + 6) % 7) || ' days') AS week_start,   -- the Monday of that week
  (CAST(strftime('%w', d) AS INTEGER) + 6) % 7 + 1           AS day_of_week,                 -- 1 = Monday
  substr('MonTueWedThuFriSatSun', 3 * ((CAST(strftime('%w', d) AS INTEGER) + 6) % 7) + 1, 3) AS day_name,
  CASE WHEN strftime('%w', d) IN ('0', '6') THEN 1 ELSE 0 END AS is_weekend
FROM days;

CREATE TABLE dim_product AS
SELECT
  p.id                                   AS product_key,
  p.sku,
  p.name                                 AS product_name,
  p.category,
  p.uom                                  AS unit,
  CASE WHEN p.kind = 'service' THEN 'Service' WHEN p.manufactured = 1 THEN 'Made' ELSE 'Bought' END AS product_type,
  p.sale_price / 100.0                   AS list_price,
  p.purchase_price / 100.0               AS purchase_price,
  p.lead_time_days,
  p.reorder_point,
  p.reorder_qty,
  s.name                                 AS main_supplier
FROM erp.products p
LEFT JOIN erp.partners s ON s.id = p.supplier_id;

CREATE TABLE dim_customer AS
SELECT id AS customer_key, name AS customer_name, city, notes AS segment, terms_days
FROM erp.partners WHERE kind = 'customer';

CREATE TABLE dim_supplier AS
SELECT id AS supplier_key, name AS supplier_name, city, terms_days
FROM erp.partners WHERE kind = 'supplier';

CREATE TABLE dim_account AS
SELECT
  id AS account_key, code, name AS account_name,
  CASE type WHEN 'asset' THEN 'Assets' WHEN 'liability' THEN 'Liabilities' WHEN 'equity' THEN 'Equity'
            WHEN 'income' THEN 'Income' WHEN 'cost_of_sales' THEN 'Cost of sales' ELSE 'Overheads' END AS account_type,
  CASE WHEN type IN ('income', 'cost_of_sales', 'expense') THEN 'Profit and loss' ELSE 'Balance sheet' END AS statement,
  -- +1 where a debit makes the account bigger, -1 where a credit does. amount x sign gives the natural balance.
  CASE WHEN type IN ('asset', 'cost_of_sales', 'expense') THEN 1 ELSE -1 END AS normal_sign
FROM erp.accounts;

-- ---------------------------------------------------------------- facts

-- What each order line cost to deliver, per unit, from the deliveries that shipped it.
CREATE TEMP TABLE line_cost AS
SELECT sl.order_line_id, SUM(sl.value) * 1.0 / SUM(sl.qty) AS unit_cost
FROM erp.shipment_lines sl JOIN erp.shipments s ON s.id = sl.shipment_id
WHERE s.kind = 'delivery' GROUP BY sl.order_line_id;

-- What returned goods were worth when they came back into stock, per unit, from the stock ledger.
CREATE TEMP TABLE return_cost AS
SELECT ref_id AS credit_note_id, product_id, SUM(value) * 1.0 / SUM(qty) AS unit_cost
FROM erp.stock_moves WHERE ref_type = 'sale_return' GROUP BY ref_id, product_id;

-- Grain: one line of a customer invoice or credit note. Credit notes carry negative figures,
-- so SUM(net_amount) is net sales with no special handling.
CREATE TABLE fact_sales AS
SELECT
  l.id                                              AS sales_line_id,
  CAST(strftime('%Y%m%d', i.date) AS INTEGER)       AS date_key,
  i.partner_id                                      AS customer_key,
  l.product_id                                      AS product_key,
  i.number                                          AS invoice_number,
  o.number                                          AS order_number,
  i.is_credit                                       AS is_credit_note,
  CASE WHEN i.is_credit = 1 THEN i.reason ELSE '' END AS credit_reason,
  sign.s * l.qty                                    AS quantity,
  l.unit_price / 100.0                              AS unit_price,
  sign.s * l.amount / 100.0                         AS net_amount,
  sign.s * l.tax / 100.0                            AS tax_amount,
  -- Cost follows the goods: a sale costs what was delivered; a credit gives it back only if the goods came back.
  ROUND(CASE WHEN i.is_credit = 0 THEN l.qty * COALESCE(c.unit_cost, 0)
             WHEN l.restocked = 1 THEN -l.qty * COALESCE(rc.unit_cost, 0)
             ELSE 0 END / 100.0, 2)                 AS cost_amount,
  CAST(julianday(i.due_date) - julianday(i.date) AS INTEGER) AS terms_days,
  i.status                                          AS payment_status
FROM erp.invoice_lines l
JOIN erp.invoices i ON i.id = l.invoice_id AND i.kind = 'invoice'
JOIN erp.orders o   ON o.id = i.order_id
JOIN (SELECT 0 AS credit, 1 AS s UNION ALL SELECT 1, -1) sign ON sign.credit = i.is_credit
LEFT JOIN line_cost c ON c.order_line_id = l.order_line_id
LEFT JOIN return_cost rc ON rc.credit_note_id = i.id AND rc.product_id = l.product_id;

-- Grain: one line of a supplier bill or supplier credit.
CREATE TABLE fact_purchases AS
SELECT
  l.id                                              AS purchase_line_id,
  CAST(strftime('%Y%m%d', i.date) AS INTEGER)       AS date_key,
  i.partner_id                                      AS supplier_key,
  l.product_id                                      AS product_key,
  i.number                                          AS bill_number,
  o.number                                          AS order_number,
  i.is_credit                                       AS is_credit_note,
  CASE WHEN i.is_credit = 1 THEN -1 ELSE 1 END * l.qty            AS quantity,
  l.unit_price / 100.0                              AS unit_price,
  CASE WHEN i.is_credit = 1 THEN -1 ELSE 1 END * l.amount / 100.0 AS net_amount
FROM erp.invoice_lines l
JOIN erp.invoices i ON i.id = l.invoice_id AND i.kind = 'bill'
JOIN erp.orders o   ON o.id = i.order_id;

-- Grain: one purchase order for stock that has been received in full. The basis for supplier performance.
CREATE TABLE fact_purchase_orders AS
SELECT
  o.id                                              AS purchase_order_id,
  o.number                                          AS order_number,
  CAST(strftime('%Y%m%d', o.date) AS INTEGER)       AS date_key,
  o.partner_id                                      AS supplier_key,
  o.date                                            AS order_date,
  o.due_date                                        AS promised_date,
  r.last_receipt                                    AS received_date,
  r.receipts                                        AS deliveries,
  CAST(julianday(o.due_date) - julianday(o.date) AS INTEGER)       AS quoted_lead_days,
  CAST(julianday(r.last_receipt) - julianday(o.date) AS INTEGER)   AS actual_lead_days,
  MAX(0, CAST(julianday(r.last_receipt) - julianday(o.due_date) AS INTEGER)) AS days_late,
  CASE WHEN r.last_receipt <= o.due_date THEN 1 ELSE 0 END         AS on_time,
  CASE WHEN r.receipts = 1 THEN 1 ELSE 0 END                        AS in_one_delivery,
  o.subtotal / 100.0                                AS order_value
FROM erp.orders o
JOIN (SELECT order_id, MAX(date) AS last_receipt, COUNT(*) AS receipts FROM erp.shipments WHERE kind = 'receipt' GROUP BY order_id) r ON r.order_id = o.id
WHERE o.kind = 'purchase' AND o.status = 'done' AND o.due_date IS NOT NULL;

-- Grain: one stock movement. Quantity and value are signed: receipts positive, issues negative.
CREATE TABLE fact_stock_moves AS
SELECT
  m.id                                              AS move_id,
  CAST(strftime('%Y%m%d', m.date) AS INTEGER)       AS date_key,
  m.product_id                                      AS product_key,
  CASE m.ref_type WHEN 'receipt' THEN 'Received from supplier' WHEN 'delivery' THEN 'Delivered to customer'
                  WHEN 'work_order' THEN CASE WHEN m.qty > 0 THEN 'Produced' ELSE 'Used in production' END
                  WHEN 'sale_return' THEN 'Returned by customer' WHEN 'purchase_return' THEN 'Returned to supplier'
                  ELSE 'Adjustment' END             AS move_type,
  m.ref_number                                      AS document_number,
  m.qty                                             AS quantity,
  m.value / 100.0                                   AS value
FROM erp.stock_moves m;

-- Grain: one line of a journal entry. amount is debit minus credit, so a whole entry sums to zero.
CREATE TABLE fact_gl AS
SELECT
  l.id                                              AS gl_line_id,
  CAST(strftime('%Y%m%d', e.date) AS INTEGER)       AS date_key,
  l.account_id                                      AS account_key,
  e.number                                          AS entry_number,
  e.ref_type                                        AS source,
  e.memo                                            AS description,
  l.debit / 100.0                                   AS debit,
  l.credit / 100.0                                  AS credit,
  (l.debit - l.credit) / 100.0                      AS amount
FROM erp.journal_lines l JOIN erp.journal_entries e ON e.id = l.entry_id;

-- Grain: one account in one month. date_key is the first day of the month.
CREATE TABLE fact_budget AS
SELECT
  CAST(replace(b.month, '-', '') || '01' AS INTEGER) AS date_key,
  b.account_id                                      AS account_key,
  b.amount / 100.0                                  AS budget_amount
FROM erp.budgets b;

-- Grain: one completed production run.
CREATE TABLE fact_production AS
SELECT
  w.id                                              AS work_order_id,
  w.number                                          AS work_order_number,
  CAST(strftime('%Y%m%d', COALESCE(w.completed_date, w.date)) AS INTEGER) AS date_key,
  w.product_id                                      AS product_key,
  w.qty                                             AS quantity,
  w.cost / 100.0                                    AS total_cost,
  ROUND(w.cost / 100.0 / w.qty, 4)                  AS unit_cost
FROM erp.work_orders w WHERE w.status = 'done';

CREATE INDEX ix_sales_date ON fact_sales(date_key);
CREATE INDEX ix_sales_product ON fact_sales(product_key);
CREATE INDEX ix_gl_account ON fact_gl(account_key, date_key);
CREATE INDEX ix_moves_product ON fact_stock_moves(product_key, date_key);
CREATE UNIQUE INDEX ix_date ON dim_date(date_key);
