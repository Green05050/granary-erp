-- The 26 answers again, written for PostgreSQL 14 or later and checked against the SQLite answers by check.py.
--
-- The logic is the same. What changes is what PostgreSQL lets you say more directly:
--   BOOLEAN columns      WHERE is_credit_note            instead of  WHERE is_credit_note = 1
--   FILTER               SUM(x) FILTER (WHERE year = 2026)   instead of  SUM(CASE WHEN year = 2026 THEN x ELSE 0 END)
--   NUMERIC money        ROUND(SUM(net_amount), 2) is exact; nothing here is floating point
--   DISTINCT ON          the first row of each group, without a window function (Q20)
--   real DATE columns    DATE '2026-10-05', date arithmetic, date_trunc
-- Each difference is marked with a comment where it first appears.

-- ============================================================ Level 1: SELECT, WHERE, ORDER BY

-- Q1. Which products does the business make itself? Show the SKU, name and list price, dearest first.
SELECT sku, product_name, list_price
FROM dim_product
WHERE product_type = 'Made'
ORDER BY list_price DESC;

-- Q2. Which customers are in Bristol, and what payment terms do they have?
SELECT customer_name, segment, terms_days
FROM dim_customer
WHERE city = 'Bristol'
ORDER BY customer_name;

-- Q3. List the credit notes raised in December 2026: number, reason and value, largest first.
--     A BOOLEAN column is its own condition: no "= 1".
SELECT invoice_number, credit_reason, SUM(net_amount) AS credited
FROM fact_sales
WHERE is_credit_note AND date_key BETWEEN 20261201 AND 20261231
GROUP BY invoice_number, credit_reason
ORDER BY credited, invoice_number;   -- the number breaks ties, so the order is the same every time

-- ============================================================ Level 2: aggregates, GROUP BY, HAVING

-- Q4. What were net sales, the number of invoices and the average invoice value in each year?
--     FILTER restricts one aggregate without touching the others.
SELECT d.year,
       ROUND(SUM(s.net_amount), 2)                                             AS net_sales,
       COUNT(DISTINCT s.invoice_number) FILTER (WHERE NOT s.is_credit_note)    AS invoices,
       ROUND(SUM(s.net_amount) / COUNT(DISTINCT s.invoice_number) FILTER (WHERE NOT s.is_credit_note), 2) AS average_invoice
FROM fact_sales s
JOIN dim_date d USING (date_key)        -- USING works when both sides name the column the same
GROUP BY d.year
ORDER BY d.year;

-- Q5. For 2026, show net sales, cost and gross margin % for each product category.
SELECT p.category,
       ROUND(SUM(s.net_amount), 2)                                               AS net_sales,
       ROUND(SUM(s.cost_amount), 2)                                              AS cost,
       ROUND(100 * (SUM(s.net_amount) - SUM(s.cost_amount)) / SUM(s.net_amount), 1) AS margin_pct
FROM fact_sales s
JOIN dim_product p USING (product_key)
JOIN dim_date d    USING (date_key)
WHERE d.year = 2026
GROUP BY p.category
ORDER BY net_sales DESC;

-- Q6. Which customers have bought more than £30,000 in total?
SELECT c.customer_name, ROUND(SUM(s.net_amount), 2) AS net_sales
FROM fact_sales s
JOIN dim_customer c USING (customer_key)
GROUP BY c.customer_name
HAVING SUM(s.net_amount) > 30000
ORDER BY net_sales DESC;

-- Q7. Why do customers send goods back? Count credit notes and total value by reason.
SELECT credit_reason, COUNT(DISTINCT invoice_number) AS credit_notes, ROUND(-SUM(net_amount), 2) AS value_credited
FROM fact_sales
WHERE is_credit_note
GROUP BY credit_reason
ORDER BY value_credited DESC;

-- ============================================================ Level 3: joins and conditional totals

-- Q8. Show net sales by customer segment with one column per year (a pivot).
--     A FILTER with no matching rows gives NULL, so COALESCE turns that into zero.
SELECT c.segment,
       ROUND(COALESCE(SUM(s.net_amount) FILTER (WHERE d.year = 2024), 0), 2) AS sales_2024,
       ROUND(COALESCE(SUM(s.net_amount) FILTER (WHERE d.year = 2025), 0), 2) AS sales_2025,
       ROUND(COALESCE(SUM(s.net_amount) FILTER (WHERE d.year = 2026), 0), 2) AS sales_2026
FROM fact_sales s
JOIN dim_customer c USING (customer_key)
JOIN dim_date d     USING (date_key)
GROUP BY c.segment
ORDER BY sales_2026 DESC;

-- Q9. Which stock products have never been sold to a customer? (They are materials.)
--     NOT EXISTS says "there is no sale of this product" directly. The LEFT JOIN form from SQLite also works.
SELECT p.sku, p.product_name, p.product_type
FROM dim_product p
WHERE p.product_type <> 'Service'
  AND NOT EXISTS (SELECT 1 FROM fact_sales s WHERE s.product_key = p.product_key)
ORDER BY p.sku;

-- Q10. Which day of the week brings in the most sales? Show the share of all sales for each day.
--      A window over the grouped rows replaces the scalar subquery: SUM(SUM(x)) OVER () is the grand total.
SELECT d.day_name,
       ROUND(SUM(s.net_amount), 2) AS net_sales,
       ROUND(100 * SUM(s.net_amount) / SUM(SUM(s.net_amount)) OVER (), 1) AS share_pct
FROM fact_sales s
JOIN dim_date d USING (date_key)
GROUP BY d.day_of_week, d.day_name
ORDER BY d.day_of_week;

-- Q11. How much has been spent with each supplier, and on how many bills?
SELECT su.supplier_name,
       COUNT(DISTINCT p.bill_number) FILTER (WHERE NOT p.is_credit_note) AS bills,
       ROUND(SUM(p.net_amount), 2) AS net_spend
FROM fact_purchases p
JOIN dim_supplier su USING (supplier_key)
GROUP BY su.supplier_name
ORDER BY net_spend DESC;

-- ============================================================ Level 4: subqueries and CTEs

-- Q12. What share of all sales does each product account for?
WITH product_sales AS (
  SELECT product_key, SUM(net_amount) AS net_sales FROM fact_sales GROUP BY product_key
)
SELECT p.sku, p.product_name, ROUND(ps.net_sales, 2) AS net_sales,
       ROUND(100 * ps.net_sales / SUM(ps.net_sales) OVER (), 1) AS share_pct
FROM product_sales ps
JOIN dim_product p USING (product_key)
ORDER BY ps.net_sales DESC;

-- Q13. Which customers bought less in 2026 than in 2025, and by how much?
WITH by_year AS (
  SELECT s.customer_key,
         COALESCE(SUM(s.net_amount) FILTER (WHERE d.year = 2025), 0) AS y2025,
         COALESCE(SUM(s.net_amount) FILTER (WHERE d.year = 2026), 0) AS y2026
  FROM fact_sales s JOIN dim_date d USING (date_key)
  GROUP BY s.customer_key
)
SELECT c.customer_name, ROUND(y2025, 2) AS sales_2025, ROUND(y2026, 2) AS sales_2026, ROUND(y2026 - y2025, 2) AS change
FROM by_year b JOIN dim_customer c USING (customer_key)
WHERE y2026 < y2025
ORDER BY change;

-- Q14. Budget against actual for Sales revenue, month by month in 2026.
WITH actual AS (
  SELECT d.year_month, -SUM(g.amount) AS actual
  FROM fact_gl g
  JOIN dim_account a USING (account_key)
  JOIN dim_date d    USING (date_key)
  WHERE a.code = '4000'
  GROUP BY d.year_month
),
budget AS (
  SELECT d.year_month, SUM(b.budget_amount) AS budget
  FROM fact_budget b
  JOIN dim_account a USING (account_key)
  JOIN dim_date d    USING (date_key)
  WHERE a.code = '4000'
  GROUP BY d.year_month
)
SELECT b.year_month, ROUND(b.budget, 2) AS budget, ROUND(COALESCE(a.actual, 0), 2) AS actual,
       ROUND(COALESCE(a.actual, 0) - b.budget, 2) AS variance,
       ROUND(100 * (COALESCE(a.actual, 0) - b.budget) / b.budget, 1) AS variance_pct
FROM budget b LEFT JOIN actual a USING (year_month)
WHERE b.year_month BETWEEN '2026-01' AND '2026-12'
ORDER BY b.year_month;

-- Q15. Profit and loss by year: income, cost of sales, gross profit, overheads, net profit.
WITH totals AS (
  SELECT d.year, a.account_type, SUM(g.amount * a.normal_sign) AS total
  FROM fact_gl g
  JOIN dim_account a USING (account_key)
  JOIN dim_date d    USING (date_key)
  WHERE a.statement = 'Profit and loss'
  GROUP BY d.year, a.account_type
)
SELECT year,
       ROUND(COALESCE(SUM(total) FILTER (WHERE account_type = 'Income'), 0), 2)        AS income,
       ROUND(COALESCE(SUM(total) FILTER (WHERE account_type = 'Cost of sales'), 0), 2) AS cost_of_sales,
       ROUND(SUM(CASE account_type WHEN 'Income' THEN total WHEN 'Cost of sales' THEN -total ELSE 0 END), 2) AS gross_profit,
       ROUND(COALESCE(SUM(total) FILTER (WHERE account_type = 'Overheads'), 0), 2)     AS overheads,
       ROUND(SUM(CASE WHEN account_type = 'Income' THEN total ELSE -total END), 2)     AS net_profit
FROM totals
GROUP BY year
ORDER BY year;

-- ============================================================ Level 5: window functions

-- Q16. Monthly net sales with a running total that restarts each year.
WITH monthly AS (
  SELECT d.year, d.year_month, SUM(s.net_amount) AS net_sales
  FROM fact_sales s JOIN dim_date d USING (date_key)
  GROUP BY d.year, d.year_month
)
SELECT year_month, ROUND(net_sales, 2) AS net_sales,
       ROUND(SUM(net_sales) OVER (PARTITION BY year ORDER BY year_month), 2) AS year_to_date
FROM monthly
ORDER BY year_month;

-- Q17. Month-on-month growth, and growth against the same month a year earlier.
--      A named WINDOW saves repeating the same OVER clause.
WITH monthly AS (
  SELECT d.year_month, SUM(s.net_amount) AS net_sales
  FROM fact_sales s JOIN dim_date d USING (date_key)
  GROUP BY d.year_month
)
SELECT year_month, ROUND(net_sales, 2) AS net_sales,
       ROUND(100 * (net_sales / LAG(net_sales, 1) OVER by_month - 1), 1)  AS vs_last_month_pct,
       ROUND(100 * (net_sales / LAG(net_sales, 12) OVER by_month - 1), 1) AS vs_last_year_pct
FROM monthly
WINDOW by_month AS (ORDER BY year_month)
ORDER BY year_month;

-- Q18. A three-month moving average of sales, to smooth out the bumps.
WITH monthly AS (
  SELECT d.year_month, SUM(s.net_amount) AS net_sales
  FROM fact_sales s JOIN dim_date d USING (date_key)
  GROUP BY d.year_month
)
SELECT year_month, ROUND(net_sales, 2) AS net_sales,
       ROUND(AVG(net_sales) OVER (ORDER BY year_month ROWS BETWEEN 2 PRECEDING AND CURRENT ROW), 2) AS three_month_average
FROM monthly
ORDER BY year_month;

-- Q19. Rank products by 2026 sales within their category.
SELECT p.category, p.product_name, ROUND(SUM(s.net_amount), 2) AS net_sales,
       RANK() OVER (PARTITION BY p.category ORDER BY SUM(s.net_amount) DESC) AS rank_in_category
FROM fact_sales s
JOIN dim_product p USING (product_key)
JOIN dim_date d    USING (date_key)
WHERE d.year = 2026
GROUP BY p.category, p.product_name
ORDER BY p.category, rank_in_category;

-- Q20. The best-selling product in each customer segment.
--      DISTINCT ON keeps the first row of each segment in the ORDER BY: PostgreSQL's shortcut for "top one per group".
SELECT segment, product_name, net_sales
FROM (
  SELECT DISTINCT ON (c.segment) c.segment, p.product_name, ROUND(SUM(s.net_amount), 2) AS net_sales
  FROM fact_sales s
  JOIN dim_customer c USING (customer_key)
  JOIN dim_product p  USING (product_key)
  GROUP BY c.segment, p.product_name
  ORDER BY c.segment, SUM(s.net_amount) DESC
) best
ORDER BY net_sales DESC;

-- Q21. ABC analysis of customers: A is the group making up the first 80% of sales, B the next 15%, C the rest.
WITH totals AS (
  SELECT c.customer_name, SUM(s.net_amount) AS net_sales
  FROM fact_sales s JOIN dim_customer c USING (customer_key)
  GROUP BY c.customer_name
),
running AS (
  SELECT customer_name, net_sales,
         SUM(net_sales) OVER (ORDER BY net_sales DESC) / SUM(net_sales) OVER () AS cumulative_share,
         net_sales / SUM(net_sales) OVER ()                                     AS own_share
  FROM totals
)
SELECT customer_name, ROUND(net_sales, 2) AS net_sales, ROUND(100 * cumulative_share, 1) AS cumulative_pct,
       -- Class by the share reached before this customer, so the one that crosses 80% is still an A.
       CASE WHEN cumulative_share - own_share < 0.80 THEN 'A'
            WHEN cumulative_share - own_share < 0.95 THEN 'B' ELSE 'C' END AS class
FROM running
ORDER BY net_sales DESC;

-- ============================================================ Level 6: analyses a business would ask for

-- Q22. Supplier scorecard: orders, on-time rate, average days late, quoted against actual lead time.
--      A share of rows is COUNT(*) FILTER (WHERE condition) over COUNT(*). The lead times come from subtracting dates.
SELECT su.supplier_name,
       COUNT(*)                                                             AS orders,
       ROUND(100.0 * COUNT(*) FILTER (WHERE po.on_time) / COUNT(*), 0)         AS on_time_pct,
       ROUND(100.0 * COUNT(*) FILTER (WHERE po.in_one_delivery) / COUNT(*), 0) AS in_one_delivery_pct,
       ROUND(AVG(GREATEST(po.received_date - po.promised_date, 0)), 1)       AS average_days_late,
       ROUND(AVG(po.promised_date - po.order_date), 1)                       AS quoted_lead_days,
       ROUND(AVG(po.received_date - po.order_date), 1)                       AS actual_lead_days
FROM fact_purchase_orders po
JOIN dim_supplier su USING (supplier_key)
GROUP BY su.supplier_name
ORDER BY on_time_pct DESC, average_days_late, su.supplier_name;

-- Q23. Stock on hand of House Blend 250g at the end of each month in 2026.
WITH monthly AS (
  SELECT d.year_month, SUM(m.quantity) AS net_movement
  FROM fact_stock_moves m
  JOIN dim_product p USING (product_key)
  JOIN dim_date d    USING (date_key)
  WHERE p.sku = 'HB-250'
  GROUP BY d.year_month
),
balance AS (
  SELECT year_month, net_movement, SUM(net_movement) OVER (ORDER BY year_month) AS closing_stock
  FROM monthly
)
SELECT year_month, ROUND(net_movement, 1) AS net_movement, ROUND(closing_stock, 1) AS closing_stock
FROM balance
WHERE year_month LIKE '2026-%'
ORDER BY year_month;

-- Q24. Stock turnover in 2026 for each product sold: cost of goods sold divided by average month-end stock value.
WITH month_ends AS (
  SELECT DISTINCT year_month FROM dim_date WHERE year = 2026
),
value_at AS (   -- stock value of every product at each month end
  SELECT me.year_month, m.product_key, SUM(m.value) AS stock_value
  FROM month_ends me
  JOIN dim_date d ON d.year_month <= me.year_month
  JOIN fact_stock_moves m USING (date_key)
  GROUP BY me.year_month, m.product_key
),
average_stock AS (
  SELECT product_key, AVG(stock_value) AS average_value FROM value_at GROUP BY product_key
),
cogs AS (
  SELECT s.product_key, SUM(s.cost_amount) AS cost
  FROM fact_sales s JOIN dim_date d USING (date_key)
  WHERE d.year = 2026 GROUP BY s.product_key
)
SELECT p.sku, p.product_name, ROUND(c.cost, 2) AS cost_of_goods_sold, ROUND(a.average_value, 2) AS average_stock_value,
       ROUND(c.cost / a.average_value, 1) AS turns_a_year,
       ROUND(365 / (c.cost / a.average_value), 0) AS days_of_stock
FROM cogs c
JOIN average_stock a USING (product_key)
JOIN dim_product p   USING (product_key)
WHERE a.average_value > 0 AND c.cost > 0
ORDER BY turns_a_year DESC;

-- Q25. Weekly demand for each finished product over the last 12 weeks of 2026: the input to a forecast.
--      generate_series makes the list of weeks without needing a calendar table at all.
WITH weeks AS (
  SELECT week::date AS week_start
  FROM generate_series(DATE '2026-10-05', DATE '2026-12-21', INTERVAL '1 week') AS week
),
products AS (
  SELECT product_key, sku FROM dim_product WHERE product_type = 'Made'
),
sold AS (
  SELECT d.week_start, s.product_key, SUM(s.quantity) AS quantity
  FROM fact_sales s JOIN dim_date d USING (date_key)
  GROUP BY d.week_start, s.product_key
)
SELECT w.week_start, p.sku, COALESCE(sold.quantity, 0) AS quantity
FROM weeks w
CROSS JOIN products p
LEFT JOIN sold USING (week_start, product_key)
ORDER BY p.sku, w.week_start;

-- Q26. A trial balance at 31 December 2026: every account's balance, in a debit or a credit column.
SELECT a.code, a.account_name,
       GREATEST(SUM(g.amount), 0)  AS debit,
       GREATEST(-SUM(g.amount), 0) AS credit
FROM fact_gl g
JOIN dim_account a USING (account_key)
WHERE g.date_key <= 20261231
GROUP BY a.code, a.account_name
HAVING SUM(g.amount) <> 0
ORDER BY a.code;
