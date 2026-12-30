# Power BI report

**The business problem.** The managers of Harbour Lane Coffee Roasters want to explore the figures
themselves: click a year, a product or a customer type and see every chart follow, without asking
someone to write a query each time.

**The solution.** A three-page interactive report on the reporting model: sales, finance and operations.

```mermaid
flowchart LR
  C[analytics/data/csv<br/>12 files] -->|Web.Contents| M[Star schema model<br/>16 relationships]
  M --> D[40 DAX measures]
  D --> P1[Sales overview]
  D --> P2[Finance]
  D --> P3[Operations]
  S[Slicers: year, category, segment] --> P1 & P2 & P3
```

**Status.** The report is complete as a project of text files. A script has checked every file against
Microsoft's published schemas and every table, column and measure against the data. It has **not yet been
opened in Power BI Desktop**, which only runs on Windows, so the measures have not been run by Power BI itself.

The three pictures below are drawn by [`preview.py`](preview.py), which reads the layout from the report's
own files and works the figures out separately in Python. They show the design; they are not screenshots of Power BI.

![Sales overview: cards, sales against last year, customer types, products and customers](preview/sales.png)
![Finance: cards, sales against budget, bank balance, overheads](preview/finance.png)
![Operations: cards, supplier scores, units produced, stock value, days of stock](preview/operations.png)

## Open it

You need a Windows computer with [Power BI Desktop](https://www.microsoft.com/en-us/power-platform/products/power-bi/desktop) (free).

1. Download this repository (green **Code** button, then **Download ZIP**) and unzip it.
2. Open `analytics/powerbi/report/HarbourLane.pbip`. If Power BI says it cannot open this kind of file, update it, or turn on
   **File > Options and settings > Options > Preview features > Power BI Project (.pbip) save option** and restart.
3. The charts are empty at first, because the files hold the design and not the data. Click **Refresh** (or **Refresh now**).
4. If it asks how to connect to `raw.githubusercontent.com`, choose **Anonymous** and **Connect**. If it asks about privacy levels, choose **Public**.
5. Check the cards against the figures below.
6. **File > Save as** and pick `.pbix` to get a single file you can keep and send.

The data comes from the CSV files in this repository. To use another copy, change the `DataFolder` parameter under **Transform data > Edit parameters**.

## Figures to check against

With the year set to **2026**:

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

If a figure is wrong, the usual causes are a table that did not refresh or a relationship that was changed.
The same figures come out of the SQL answers in [`../sql/02_solutions.sql`](../sql/02_solutions.sql)
(questions 4, 5, 15, 22 and 26).

## The model

Every relationship is many-to-one from a fact table to a dimension, filtering one way. That shape is a star
schema: facts in the middle, dimensions around them.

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

`dim_date` is marked as the date table, which the year-on-year measures need. Month names are sorted by month
number. Columns that only join tables together are hidden, and Power BI's automatic sums are turned off, so
every number on a page comes from a named measure.

## What is in this folder

| File | What it is |
|---|---|
| `report/HarbourLane.pbip` | The file to open |
| `report/HarbourLane.SemanticModel/` | The data model: tables, types, relationships, measures |
| `report/HarbourLane.Report/` | The pages, one small file per chart |
| [`measures.dax`](measures.dax) | The 40 measures on their own, easier to read |
| `build_report.py` | Writes everything in `report/`. Running it again replaces changes made in Power BI Desktop |
| `check_report.py` | Checks names, types, joins and layout; with `--schemas`, also Microsoft's schemas |
| `preview.py` | Draws the pictures above |

## Things worth explaining in an interview

- **Why a star schema?** One fact table per business process and shared dimensions mean a slicer on year or product filters every visual the same way, and measures stay simple sums.
- **Why are credit notes negative rows, not a separate table?** So that net sales is one `SUM`, and nobody can forget to subtract returns.
- **Why is `Bank Balance` not just `SUM`?** A balance is a running total. Summing only the dates in view would give the movement in that period, which is a different number.
- **Why two cost of sales measures?** `Cost of Sales` comes from sales lines and can be split by product and customer. `Cost of Sales (Ledger)` comes from the accounts and is the figure the profit and loss uses. `build_warehouse.py` proves the two agree to the penny, apart from goods delivered but not yet invoiced.
