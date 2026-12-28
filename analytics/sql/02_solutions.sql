-- Answers to the questions in questions.md, written for SQLite and checked against
-- data/warehouse.sqlite by run_solutions.py. Try each question yourself before reading its answer.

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
--     (A credit note has negative amounts, so "largest" means most negative.)
SELECT invoice_number, credit_reason, SUM(net_amount) AS credited
FROM fact_sales
WHERE is_credit_note = 1 AND date_key BETWEEN 20261201 AND 20261231
GROUP BY invoice_number, credit_reason
ORDER BY credited, invoice_number;   -- the number breaks ties, so the order is the same every time

-- ============================================================ Level 2: aggregates, GROUP BY, HAVING

-- Q4. What were net sales, the number of invoices and the average invoice value in each year?
SELECT d.year,
       ROUND(SUM(s.net_amount), 2)                                         AS net_sales,
       COUNT(DISTINCT CASE WHEN s.is_credit_note = 0 THEN s.invoice_number END) AS invoices,
       ROUND(SUM(s.net_amount) / COUNT(DISTINCT CASE WHEN s.is_credit_note = 0 THEN s.invoice_number END), 2) AS average_invoice
FROM fact_sales s
JOIN dim_date d ON d.date_key = s.date_key
GROUP BY d.year
ORDER BY d.year;

-- Q5. For 2026, show net sales, cost and gross margin % for each product category.
SELECT p.category,
       ROUND(SUM(s.net_amount), 2)                                          AS net_sales,
       ROUND(SUM(s.cost_amount), 2)                                         AS cost,
       ROUND(100.0 * (SUM(s.net_amount) - SUM(s.cost_amount)) / SUM(s.net_amount), 1) AS margin_pct
FROM fact_sales s
JOIN dim_product p ON p.product_key = s.product_key
JOIN dim_date d    ON d.date_key = s.date_key
WHERE d.year = 2026
GROUP BY p.category
ORDER BY net_sales DESC;

-- Q6. Which customers have bought more than £30,000 in total?
SELECT c.customer_name, ROUND(SUM(s.net_amount), 2) AS net_sales
FROM fact_sales s
JOIN dim_customer c ON c.customer_key = s.customer_key
GROUP BY c.customer_name
HAVING SUM(s.net_amount) > 30000
ORDER BY net_sales DESC;

-- Q7. Why do customers send goods back? Count credit notes and total value by reason.
SELECT credit_reason, COUNT(DISTINCT invoice_number) AS credit_notes, ROUND(-SUM(net_amount), 2) AS value_credited
FROM fact_sales
WHERE is_credit_note = 1
GROUP BY credit_reason
ORDER BY value_credited DESC;

-- ============================================================ Level 3: joins and conditional totals

-- Q8. Show net sales by customer segment with one column per year (a pivot).
SELECT c.segment,
       ROUND(SUM(CASE WHEN d.year = 2024 THEN s.net_amount ELSE 0 END), 2) AS sales_2024,
       ROUND(SUM(CASE WHEN d.year = 2025 THEN s.net_amount ELSE 0 END), 2) AS sales_2025,
       ROUND(SUM(CASE WHEN d.year = 2026 THEN s.net_amount ELSE 0 END), 2) AS sales_2026
FROM fact_sales s
JOIN dim_customer c ON c.customer_key = s.customer_key
JOIN dim_date d     ON d.date_key = s.date_key
GROUP BY c.segment
ORDER BY sales_2026 DESC;

-- Q9. Which stock products have never been sold to a customer? (They are materials.)
--     A LEFT JOIN keeps every product; the ones with no match have NULL on the sales side.
SELECT p.sku, p.product_name, p.product_type
FROM dim_product p
LEFT JOIN fact_sales s ON s.product_key = p.product_key
WHERE s.sales_line_id IS NULL AND p.product_type <> 'Service'
ORDER BY p.sku;

-- Q10. Which day of the week brings in the most sales? Show the share of all sales for each day.
SELECT d.day_name,
       ROUND(SUM(s.net_amount), 2) AS net_sales,
       ROUND(100.0 * SUM(s.net_amount) / (SELECT SUM(net_amount) FROM fact_sales), 1) AS share_pct
FROM fact_sales s
JOIN dim_date d ON d.date_key = s.date_key
GROUP BY d.day_of_week, d.day_name
ORDER BY d.day_of_week;

-- Q11. How much has been spent with each supplier, and on how many bills?
SELECT su.supplier_name, COUNT(DISTINCT CASE WHEN p.is_credit_note = 0 THEN p.bill_number END) AS bills, ROUND(SUM(p.net_amount), 2) AS net_spend
FROM fact_purchases p
JOIN dim_supplier su ON su.supplier_key = p.supplier_key
GROUP BY su.supplier_name
ORDER BY net_spend DESC;

-- ============================================================ Level 4: subqueries and CTEs

-- Q12. What share of all sales does each product account for?
WITH product_sales AS (
  SELECT product_key, SUM(net_amount) AS net_sales FROM fact_sales GROUP BY product_key
)
SELECT p.sku, p.product_name, ROUND(ps.net_sales, 2) AS net_sales,
       ROUND(100.0 * ps.net_sales / (SELECT SUM(net_sales) FROM product_sales), 1) AS share_pct
FROM product_sales ps
JOIN dim_product p ON p.product_key = ps.product_key
ORDER BY ps.net_sales DESC;

-- Q13. Which customers bought less in 2026 than in 2025, and by how much?
WITH by_year AS (
  SELECT s.customer_key,
         SUM(CASE WHEN d.year = 2025 THEN s.net_amount ELSE 0 END) AS y2025,
         SUM(CASE WHEN d.year = 2026 THEN s.net_amount ELSE 0 END) AS y2026
  FROM fact_sales s JOIN dim_date d ON d.date_key = s.date_key
  GROUP BY s.customer_key
)
SELECT c.customer_name, ROUND(y2025, 2) AS sales_2025, ROUND(y2026, 2) AS sales_2026, ROUND(y2026 - y2025, 2) AS change
FROM by_year b JOIN dim_customer c ON c.customer_key = b.customer_key
WHERE y2026 < y2025
ORDER BY change;

-- Q14. Budget against actual for Sales revenue, month by month in 2026.
--      Income is a credit in the ledger, so the actual is minus the sum of amount.
WITH actual AS (
  SELECT d.year_month, -SUM(g.amount) AS actual
  FROM fact_gl g
  JOIN dim_account a ON a.account_key = g.account_key AND a.code = '4000'
  JOIN dim_date d    ON d.date_key = g.date_key
  GROUP BY d.year_month
),
budget AS (
  SELECT d.year_month, SUM(b.budget_amount) AS budget
  FROM fact_budget b
  JOIN dim_account a ON a.account_key = b.account_key AND a.code = '4000'
  JOIN dim_date d    ON d.date_key = b.date_key
  GROUP BY d.year_month
)
SELECT b.year_month, ROUND(b.budget, 2) AS budget, ROUND(COALESCE(a.actual, 0), 2) AS actual,
       ROUND(COALESCE(a.actual, 0) - b.budget, 2) AS variance,
       ROUND(100.0 * (COALESCE(a.actual, 0) - b.budget) / b.budget, 1) AS variance_pct
FROM budget b LEFT JOIN actual a ON a.year_month = b.year_month
WHERE b.year_month BETWEEN '2026-01' AND '2026-12'
ORDER BY b.year_month;

-- Q15. Profit and loss by year: income, cost of sales, gross profit, overheads, net profit.
WITH totals AS (
  SELECT d.year, a.account_type, SUM(g.amount * a.normal_sign) AS total
  FROM fact_gl g
  JOIN dim_account a ON a.account_key = g.account_key AND a.statement = 'Profit and loss'
  JOIN dim_date d    ON d.date_key = g.date_key
  GROUP BY d.year, a.account_type
)
SELECT year,
       ROUND(SUM(CASE WHEN account_type = 'Income' THEN total ELSE 0 END), 2)        AS income,
       ROUND(SUM(CASE WHEN account_type = 'Cost of sales' THEN total ELSE 0 END), 2) AS cost_of_sales,
       ROUND(SUM(CASE WHEN account_type = 'Income' THEN total WHEN account_type = 'Cost of sales' THEN -total ELSE 0 END), 2) AS gross_profit,
       ROUND(SUM(CASE WHEN account_type = 'Overheads' THEN total ELSE 0 END), 2)     AS overheads,
       ROUND(SUM(CASE WHEN account_type = 'Income' THEN total ELSE -total END), 2)   AS net_profit
FROM totals
GROUP BY year
ORDER BY year;

-- ============================================================ Level 5: window functions

-- Q16. Monthly net sales with a running total that restarts each year.
WITH monthly AS (
  SELECT d.year, d.year_month, SUM(s.net_amount) AS net_sales
  FROM fact_sales s JOIN dim_date d ON d.date_key = s.date_key
  GROUP BY d.year, d.year_month
)
SELECT year_month, ROUND(net_sales, 2) AS net_sales,
       ROUND(SUM(net_sales) OVER (PARTITION BY year ORDER BY year_month), 2) AS year_to_date
FROM monthly
ORDER BY year_month;

-- Q17. Month-on-month growth, and growth against the same month a year earlier.
--      LAG looks back a number of rows: 1 for last month, 12 for the same month last year.
WITH monthly AS (
  SELECT d.year_month, SUM(s.net_amount) AS net_sales
  FROM fact_sales s JOIN dim_date d ON d.date_key = s.date_key
  GROUP BY d.year_month
)
SELECT year_month, ROUND(net_sales, 2) AS net_sales,
       ROUND(100.0 * (net_sales / LAG(net_sales, 1) OVER (ORDER BY year_month) - 1), 1)  AS vs_last_month_pct,
       ROUND(100.0 * (net_sales / LAG(net_sales, 12) OVER (ORDER BY year_month) - 1), 1) AS vs_last_year_pct
FROM monthly
ORDER BY year_month;

-- Q18. A three-month moving average of sales, to smooth out the bumps.
WITH monthly AS (
  SELECT d.year_month, SUM(s.net_amount) AS net_sales
  FROM fact_sales s JOIN dim_date d ON d.date_key = s.date_key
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
JOIN dim_product p ON p.product_key = s.product_key
JOIN dim_date d    ON d.date_key = s.date_key
WHERE d.year = 2026
GROUP BY p.category, p.product_name
ORDER BY p.category, rank_in_category;

-- Q20. The best-selling product in each customer segment.
--      ROW_NUMBER gives exactly one first place per segment, which RANK would not if two tied.
WITH ranked AS (
  SELECT c.segment, p.product_name, SUM(s.net_amount) AS net_sales,
         ROW_NUMBER() OVER (PARTITION BY c.segment ORDER BY SUM(s.net_amount) DESC) AS place
  FROM fact_sales s
  JOIN dim_customer c ON c.customer_key = s.customer_key
  JOIN dim_product p  ON p.product_key = s.product_key
  GROUP BY c.segment, p.product_name
)
SELECT segment, product_name, ROUND(net_sales, 2) AS net_sales
FROM ranked WHERE place = 1
ORDER BY net_sales DESC;

-- Q21. ABC analysis of customers: A is the group making up the first 80% of sales, B the next 15%, C the rest.
WITH totals AS (
  SELECT c.customer_name, SUM(s.net_amount) AS net_sales
  FROM fact_sales s JOIN dim_customer c ON c.customer_key = s.customer_key
  GROUP BY c.customer_name
),
running AS (
  SELECT customer_name, net_sales,
         SUM(net_sales) OVER (ORDER BY net_sales DESC) * 1.0 / SUM(net_sales) OVER () AS cumulative_share
  FROM totals
)
SELECT customer_name, ROUND(net_sales, 2) AS net_sales, ROUND(100 * cumulative_share, 1) AS cumulative_pct,
       -- Class by the share reached before this customer, so the one that crosses 80% is still an A.
       CASE WHEN cumulative_share - net_sales / (SELECT SUM(net_sales) FROM totals) < 0.80 THEN 'A'
            WHEN cumulative_share - net_sales / (SELECT SUM(net_sales) FROM totals) < 0.95 THEN 'B' ELSE 'C' END AS class
FROM running
ORDER BY net_sales DESC;

-- ============================================================ Level 6: analyses a business would ask for

-- Q22. Supplier scorecard: orders, on-time rate, average days late, quoted against actual lead time.
SELECT su.supplier_name,
       COUNT(*)                                   AS orders,
       ROUND(100.0 * AVG(po.on_time), 0)          AS on_time_pct,
       ROUND(100.0 * AVG(po.in_one_delivery), 0)  AS in_one_delivery_pct,
       ROUND(AVG(po.days_late), 1)                AS average_days_late,
       ROUND(AVG(po.quoted_lead_days), 1)         AS quoted_lead_days,
       ROUND(AVG(po.actual_lead_days), 1)         AS actual_lead_days
FROM fact_purchase_orders po
JOIN dim_supplier su ON su.supplier_key = po.supplier_key
GROUP BY su.supplier_name
ORDER BY on_time_pct DESC, average_days_late, su.supplier_name;

-- Q23. Stock on hand of House Blend 250g at the end of each month in 2026.
--      Stock is not stored anywhere by date. It is the running total of every movement up to that day.
WITH monthly AS (
  SELECT d.year_month, SUM(m.quantity) AS net_movement
  FROM fact_stock_moves m
  JOIN dim_product p ON p.product_key = m.product_key AND p.sku = 'HB-250'
  JOIN dim_date d    ON d.date_key = m.date_key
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
--      A higher number means stock is replaced more often, so less money sits on the shelf.
WITH month_ends AS (
  SELECT DISTINCT year_month FROM dim_date WHERE year = 2026
),
value_at AS (   -- stock value of every product at each month end
  SELECT me.year_month, m.product_key, SUM(m.value) AS stock_value
  FROM month_ends me
  JOIN dim_date d ON d.year_month <= me.year_month
  JOIN fact_stock_moves m ON m.date_key = d.date_key
  GROUP BY me.year_month, m.product_key
),
average_stock AS (
  SELECT product_key, AVG(stock_value) AS average_value FROM value_at GROUP BY product_key
),
cogs AS (
  SELECT s.product_key, SUM(s.cost_amount) AS cost
  FROM fact_sales s JOIN dim_date d ON d.date_key = s.date_key
  WHERE d.year = 2026 GROUP BY s.product_key
)
SELECT p.sku, p.product_name, ROUND(c.cost, 2) AS cost_of_goods_sold, ROUND(a.average_value, 2) AS average_stock_value,
       ROUND(c.cost / a.average_value, 1) AS turns_a_year,
       ROUND(365 / (c.cost / a.average_value), 0) AS days_of_stock
FROM cogs c
JOIN average_stock a ON a.product_key = c.product_key
JOIN dim_product p   ON p.product_key = c.product_key
WHERE a.average_value > 0 AND c.cost > 0
ORDER BY turns_a_year DESC;

-- Q25. Weekly demand for each finished product over the last 12 weeks of 2026: the input to a forecast.
--      Weeks with no sales must still appear as zero, so start from the calendar, not from the sales.
WITH weeks AS (
  SELECT DISTINCT week_start FROM dim_date WHERE date BETWEEN '2026-10-05' AND '2026-12-27'
),
products AS (
  SELECT product_key, sku FROM dim_product WHERE product_type = 'Made'
),
sold AS (
  SELECT d.week_start, s.product_key, SUM(s.quantity) AS quantity
  FROM fact_sales s JOIN dim_date d ON d.date_key = s.date_key
  GROUP BY d.week_start, s.product_key
)
SELECT w.week_start, p.sku, COALESCE(sold.quantity, 0) AS quantity
FROM weeks w
CROSS JOIN products p
LEFT JOIN sold ON sold.week_start = w.week_start AND sold.product_key = p.product_key
ORDER BY p.sku, w.week_start;

-- Q26. A trial balance at 31 December 2026: every account's balance, in a debit or a credit column.
--      The two columns must add up to the same figure.
SELECT a.code, a.account_name,
       CASE WHEN SUM(g.amount) > 0 THEN ROUND(SUM(g.amount), 2) ELSE 0 END  AS debit,
       CASE WHEN SUM(g.amount) < 0 THEN ROUND(-SUM(g.amount), 2) ELSE 0 END AS credit
FROM fact_gl g
JOIN dim_account a ON a.account_key = g.account_key
WHERE g.date_key <= 20261231
GROUP BY a.code, a.account_name
HAVING ROUND(SUM(g.amount), 2) <> 0
ORDER BY a.code;
