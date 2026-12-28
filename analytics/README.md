# Analytics on the Granary data

Four projects that sit on top of the ERP and use its data. Each folder has its own README that
starts with the business problem it solves.

| Folder | What it is | Tools |
|---|---|---|
| [`sql/`](sql/) | A reporting model (star schema) built from the ERP's tables, and 26 graded SQL questions answered for both SQLite and PostgreSQL | SQL, SQLite, PostgreSQL |
| [`excel/`](excel/) | A financial model: budget against actual, a product lookup, a PivotTable and a scenario sheet, all live formulas | Excel |
| [`powerbi/`](powerbi/) | A build guide for a three-page Power BI report on that model, with the DAX measures and figures to check against | Power BI, DAX |
| [`forecasting/`](forecasting/) | A demand forecasting engine that tests seven methods by rolling-origin validation | Python, pandas, statsmodels |

All of it runs on **synthetic data**: three years of trading by Harbour Lane Coffee Roasters Ltd,
the fictional demo company that Granary generates. No figure comes from a real business.

## How the data flows

```
worker/seed.ts            the demo company, simulated day by day through the ERP's own posting rules
      |  npm run analytics:export
      v
data/granary.sqlite       the ERP database: orders, invoices, stock moves, journal entries (not committed)
      |  python analytics/build_warehouse.py     runs sql/01_star_schema.sql, then reconciles
      v
data/warehouse.sqlite     the star schema: 7 fact tables and 5 dimensions
data/csv/*.csv            the same tables as CSV, for Power BI
      |
      +--> sql/02_solutions.sql        python analytics/sql/run_solutions.py
      +--> sql/postgres/               python analytics/sql/postgres/load.py, then check.py
      +--> excel/                      python analytics/excel/build_model.py
      +--> powerbi/                    load the CSVs into Power BI Desktop
      +--> forecasting/forecast.py     python analytics/forecasting/forecast.py
```

`warehouse.sqlite` and the CSV files are committed, so the SQL questions, the Power BI guide and the
forecasting script all work straight after cloning. You only need the first two steps to rebuild the
data, for example with a different end date:

```
npm install
npm run analytics:export -- --today 2027-06-30 --days 1095
pip install -r analytics/requirements.txt
python analytics/build_warehouse.py
```

The simulation is seeded, so the same dates always give the same figures. Only the row keys change
between exports.

## Why a separate reporting model?

The ERP's tables are designed for recording transactions safely: many narrow tables, money in whole
pence, one row per document. Reports need the opposite: a few wide tables that are easy to sum and
slice. [`sql/01_star_schema.sql`](sql/01_star_schema.sql) does that conversion in plain SQL.

`build_warehouse.py` then checks the result against the ledgers before writing anything out: sales
lines must equal the Sales revenue account, stock movements must equal the stock accounts and the
quantity on hand, and the ledger must balance. If a check fails, the script stops. A report built on
a model that does not reconcile is worse than no report.

## The model

| Fact table | One row is | Rows |
|---|---|---|
| `fact_sales` | a line on a customer invoice or credit note | 3,879 |
| `fact_purchases` | a line on a supplier bill or credit | 266 |
| `fact_purchase_orders` | a purchase order received in full | 185 |
| `fact_stock_moves` | one movement of stock | 5,364 |
| `fact_gl` | a line of a journal entry | 11,673 |
| `fact_budget` | one account's budget for one month | 287 |
| `fact_production` | a completed production run | 519 |

Dimensions: `dim_date`, `dim_product`, `dim_customer`, `dim_supplier`, `dim_account`.
