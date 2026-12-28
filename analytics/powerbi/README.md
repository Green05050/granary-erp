# Power BI report: build guide

**The business problem.** The managers of Harbour Lane Coffee Roasters want to explore the figures
themselves: click a year, a product or a customer type and see every chart follow, without asking
someone to write a query each time.

**The solution.** A three-page interactive report on the reporting model: sales, finance and
operations. This folder holds the design: the data model, the measures, the page layouts and
reference figures to check the finished report against.

```mermaid
flowchart LR
  C[analytics/data/csv<br/>12 files] -->|Get data| M[Star schema model<br/>16 relationships]
  M --> D[39 DAX measures]
  D --> P1[Sales overview]
  D --> P2[Finance]
  D --> P3[Operations]
  S[Slicers: year, category, segment] --> P1 & P2 & P3
```

This folder holds everything needed to build a three-page Power BI report on the warehouse:
the data model, the measures in [`measures.dax`](measures.dax), the page layouts, and reference
figures to check your report against.

There is no `.pbix` file here. Power BI Desktop only runs on Windows and the file has to be built
by hand in it, so this is a guide to follow, not a finished report. Building it yourself is also the
part worth being able to talk about.

## 1. Load the data

1. Open Power BI Desktop and choose **Get data > Text/CSV**.
2. Load all twelve files from `analytics/data/csv/`. For each, choose **Transform data** the first time and check the types:
   - every `_key` column except `date_key`: **Text**
   - `date_key`: **Whole number**
   - `dim_date[date]` and `dim_date[week_start]`: **Date**
   - amounts, quantities and prices: **Decimal number**
   - `is_credit_note`, `on_time`, `in_one_delivery`: **Whole number**
3. Close and apply.

## 2. Build the model

In Model view, create these relationships. Every one is many-to-one from the fact table to the
dimension, with single-direction filtering. That shape is a star schema: facts in the middle,
dimensions around them.

| From (many) | To (one) |
|---|---|
| `fact_sales[date_key]` | `dim_date[date_key]` |
| `fact_sales[product_key]` | `dim_product[product_key]` |
| `fact_sales[customer_key]` | `dim_customer[customer_key]` |
| `fact_purchases[date_key]` | `dim_date[date_key]` |
| `fact_purchases[product_key]` | `dim_product[product_key]` |
| `fact_purchases[supplier_key]` | `dim_supplier[supplier_key]` |
| `fact_purchase_orders[date_key]` | `dim_date[date_key]` |
| `fact_purchase_orders[supplier_key]` | `dim_supplier[supplier_key]` |
| `fact_stock_moves[date_key]` | `dim_date[date_key]` |
| `fact_stock_moves[product_key]` | `dim_product[product_key]` |
| `fact_gl[date_key]` | `dim_date[date_key]` |
| `fact_gl[account_key]` | `dim_account[account_key]` |
| `fact_budget[date_key]` | `dim_date[date_key]` |
| `fact_budget[account_key]` | `dim_account[account_key]` |
| `fact_production[date_key]` | `dim_date[date_key]` |
| `fact_production[product_key]` | `dim_product[product_key]` |

Then:

- Select `dim_date` and choose **Mark as date table**, using the `date` column. The time-intelligence measures need this.
- Sort `dim_date[month_name]` by `dim_date[month]`, and `dim_date[day_name]` by `dim_date[day_of_week]`, so months and days appear in calendar order.
- Hide the `_key` columns on the fact tables. Report users should slice by dimension columns only.

## 3. Add the measures

Create each measure in [`measures.dax`](measures.dax). Format money measures as currency (£),
percentages as percentages with one decimal place.

## 4. Check before you build

With a card visual and a slicer on `dim_date[year]` set to **2026**, the measures should show:

| Measure | 2026 |
|---|---|
| Net Sales | £118,700.80 |
| Cost of Sales | £36,769.02 |
| Gross Margin % | 69.0% |
| Units Sold | 12,004 |
| Invoices | 476 |
| Returns Value | £1,330.60 |
| Net Sales LY | £98,291.50 |
| Income | £118,700.80 |
| Overheads | £70,304.00 |
| Net Profit | £11,627.79 |
| Budget Sales | £113,650.00 |
| Bank Balance | £43,942.19 |
| Owed By Customers | £15,148.48 |

With no year selected, **Purchase Orders** is 185 and **On Time %** is 67.0%.

If a figure is wrong, the usual causes are a column loaded as text, a missing relationship, or
`dim_date` not marked as the date table. The same figures come out of the SQL answers in
[`../sql/02_solutions.sql`](../sql/02_solutions.sql) (questions 4, 5, 15, 22 and 26), which is how they were produced.

## 5. Lay out three pages

**Sales overview.** Who buys what, and is it growing?
- Cards: Net Sales, Gross Margin %, Sales Growth %, Average Invoice Value.
- Line chart: Net Sales and Net Sales LY by `dim_date[year_month]`.
- Bar chart: Net Sales by `dim_product[product_name]`, sorted.
- Bar chart: Net Sales by `dim_customer[segment]`.
- Table: customer, Net Sales, Gross Margin %, Return Rate %.
- Slicers: year, product category, segment.

**Finance.** Is the business making money, and is it on plan?
- Cards: Income, Net Profit, Net Margin %, Bank Balance.
- Clustered column: Income and Budget Sales by month.
- Matrix: `dim_account[account_type]` and `account_name` on rows, year on columns, GL Amount as the value, filtered to `statement = "Profit and loss"`.
- Line chart: Bank Balance by month.

**Operations.** Is stock under control, and are suppliers reliable?
- Table: supplier, Purchase Orders, On Time %, In One Delivery %, Average Days Late, Supplier Score, with conditional formatting on the score.
- Line chart: Stock Value by month, with `dim_product[product_type]` as the legend.
- Bar chart: Days Of Stock by product.
- Column chart: `fact_production[quantity]` by month and product.

## 6. Things worth explaining in an interview

- **Why a star schema?** One fact table per business process and shared dimensions mean a slicer on year or product filters every visual the same way, and measures stay simple sums.
- **Why are credit notes negative rows, not a separate table?** So that net sales is one `SUM`, and nobody can forget to subtract returns.
- **Why is `Bank Balance` not just `SUM`?** A balance is a running total. Summing only the dates in view would give the movement in that period, which is a different number.
- **Why two cost of sales measures?** `Cost of Sales` comes from sales lines and can be split by product and customer. `Cost of Sales (Ledger)` comes from the accounts and is the figure the profit and loss uses. `build_warehouse.py` proves the two agree to the penny, apart from goods delivered but not yet invoiced.
