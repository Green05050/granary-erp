# SQL practice on the Granary warehouse

Twenty-six questions a manager at Harbour Lane Coffee Roasters might ask, in order of difficulty. Each one can be answered with a single query against `data/warehouse.sqlite`.

Open the database in any SQLite tool ([DB Browser for SQLite](https://sqlitebrowser.org/) is free), or from a terminal with `sqlite3 analytics/data/warehouse.sqlite`. Try a question before you read its answer in [`02_solutions.sql`](02_solutions.sql). To check the answers still run, use `python analytics/sql/run_solutions.py`.

## The tables

| Table | One row is | Useful columns |
|---|---|---|
| `fact_sales` | a line on a customer invoice or credit note | `quantity`, `net_amount`, `tax_amount`, `cost_amount`, `is_credit_note`, `credit_reason` |
| `fact_purchases` | a line on a supplier bill or credit | `quantity`, `unit_price`, `net_amount` |
| `fact_purchase_orders` | a purchase order received in full | `promised_date`, `received_date`, `days_late`, `on_time`, `in_one_delivery` |
| `fact_stock_moves` | one movement of stock | `move_type`, `quantity`, `value` (both signed) |
| `fact_gl` | a line of a journal entry | `debit`, `credit`, `amount` (debit minus credit), `source` |
| `fact_budget` | one account's budget for one month | `budget_amount` |
| `fact_production` | a completed production run | `quantity`, `total_cost`, `unit_cost` |
| `dim_date` | a calendar day | `date`, `year`, `quarter`, `month`, `year_month`, `week_start`, `day_name` |
| `dim_product` | a product | `sku`, `product_name`, `category`, `product_type`, `list_price` |
| `dim_customer` | a customer | `customer_name`, `city`, `segment`, `terms_days` |
| `dim_supplier` | a supplier | `supplier_name`, `city` |
| `dim_account` | a ledger account | `code`, `account_name`, `account_type`, `statement`, `normal_sign` |

Fact tables join to dimensions on the `_key` columns, for example `fact_sales.product_key = dim_product.product_key`. Dates join on `date_key`, a number like `20261231`. Money is in pounds. Credit notes are negative, so a plain `SUM(net_amount)` is already net of returns.


## Level 1: SELECT, WHERE, ORDER BY

1. Which products does the business make itself? Show the SKU, name and list price, dearest first.
2. Which customers are in Bristol, and what payment terms do they have?
3. List the credit notes raised in December 2026: number, reason and value, largest first. *(A credit note has negative amounts, so "largest" means most negative.)*

## Level 2: aggregates, GROUP BY, HAVING

4. What were net sales, the number of invoices and the average invoice value in each year?
5. For 2026, show net sales, cost and gross margin % for each product category.
6. Which customers have bought more than £30,000 in total?
7. Why do customers send goods back? Count credit notes and total value by reason.

## Level 3: joins and conditional totals

8. Show net sales by customer segment with one column per year (a pivot).
9. Which stock products have never been sold to a customer? (They are materials.) *A LEFT JOIN keeps every product; the ones with no match have NULL on the sales side.*
10. Which day of the week brings in the most sales? Show the share of all sales for each day.
11. How much has been spent with each supplier, and on how many bills?

## Level 4: subqueries and CTEs

12. What share of all sales does each product account for?
13. Which customers bought less in 2026 than in 2025, and by how much?
14. Budget against actual for Sales revenue, month by month in 2026. *Income is a credit in the ledger, so the actual is minus the sum of amount.*
15. Profit and loss by year: income, cost of sales, gross profit, overheads, net profit.

## Level 5: window functions

16. Monthly net sales with a running total that restarts each year.
17. Month-on-month growth, and growth against the same month a year earlier. *LAG looks back a number of rows: 1 for last month, 12 for the same month last year.*
18. A three-month moving average of sales, to smooth out the bumps.
19. Rank products by 2026 sales within their category.
20. The best-selling product in each customer segment. *ROW_NUMBER gives exactly one first place per segment, which RANK would not if two tied.*
21. ABC analysis of customers: A is the group making up the first 80% of sales, B the next 15%, C the rest.

## Level 6: analyses a business would ask for

22. Supplier scorecard: orders, on-time rate, average days late, quoted against actual lead time.
23. Stock on hand of House Blend 250g at the end of each month in 2026. *Stock is not stored anywhere by date. It is the running total of every movement up to that day.*
24. Stock turnover in 2026 for each product sold: cost of goods sold divided by average month-end stock value. *A higher number means stock is replaced more often, so less money sits on the shelf.*
25. Weekly demand for each finished product over the last 12 weeks of 2026: the input to a forecast. *Weeks with no sales must still appear as zero, so start from the calendar, not from the sales.*
26. A trial balance at 31 December 2026: every account's balance, in a debit or a credit column. *The two columns must add up to the same figure.*
