"""Builds the reporting database from the ERP export, checks it, and writes one CSV per table.

    npm run analytics:export            # writes analytics/data/granary.sqlite (the ERP's own tables)
    python analytics/build_warehouse.py # writes analytics/data/warehouse.sqlite and analytics/data/csv/

The transformation itself is plain SQL in sql/01_star_schema.sql. This script runs it, then proves
the result agrees with the ERP's ledgers before anyone builds a report on it.
"""
import csv
import sqlite3
import sys
from pathlib import Path

HERE = Path(__file__).parent
ERP = HERE / "data" / "granary.sqlite"
WAREHOUSE = HERE / "data" / "warehouse.sqlite"
CSV_DIR = HERE / "data" / "csv"


def build() -> sqlite3.Connection:
    if not ERP.exists():
        sys.exit(f"{ERP} is missing. Run `npm run analytics:export` first.")
    WAREHOUSE.unlink(missing_ok=True)
    db = sqlite3.connect(WAREHOUSE)
    db.execute("ATTACH DATABASE ? AS erp", (str(ERP),))
    db.executescript((HERE / "sql" / "01_star_schema.sql").read_text())
    db.commit()
    return db


def check(db: sqlite3.Connection) -> None:
    """Reconcile the model to the ledgers it came from. A report is only as good as this."""
    one = lambda sql: db.execute(sql).fetchone()[0] or 0
    gl = lambda code: one(f"SELECT SUM(g.amount) FROM fact_gl g JOIN dim_account a ON a.account_key = g.account_key WHERE a.code = '{code}'")
    results = []

    def expect(label: str, got: float, want: float, tolerance: float = 0.005) -> None:
        ok = abs(got - want) <= tolerance
        results.append(ok)
        print(f"  {'ok  ' if ok else 'FAIL'} {label}: {got:,.2f} against {want:,.2f}")

    expect("ledger debits equal credits", one("SELECT SUM(amount) FROM fact_gl"), 0)
    expect("sales lines equal the Sales revenue account", one("SELECT SUM(net_amount) FROM fact_sales"), -gl("4000"))
    expect("tax on sales lines equals tax charged in the ledger", one("SELECT SUM(tax_amount) FROM fact_sales"),
           -one("SELECT SUM(g.amount) FROM fact_gl g JOIN erp.accounts a ON a.id = g.account_key WHERE a.role = 'vat_out'"))
    # Cost is spread over invoice lines at each order line's average delivered cost, so pennies can differ.
    # Goods delivered but not yet invoiced are in the ledger's cost of sales and not yet on a sales line.
    unbilled = one("""SELECT SUM(c.value * 1.0 / c.qty * (ol.qty_moved - ol.qty_invoiced)) / 100.0
                      FROM erp.order_lines ol JOIN erp.orders o ON o.id = ol.order_id AND o.kind = 'sale'
                      JOIN (SELECT sl.order_line_id, SUM(sl.value) value, SUM(sl.qty) qty FROM erp.shipment_lines sl GROUP BY 1) c ON c.order_line_id = ol.id
                      WHERE ol.qty_moved > ol.qty_invoiced""")
    expect("cost on sales lines, plus goods delivered but not yet invoiced, equals Cost of goods sold",
           one("SELECT SUM(cost_amount) FROM fact_sales") + unbilled, gl("5000"), tolerance=2)
    expect("stock movements add up to the stock accounts", one("SELECT SUM(value) FROM fact_stock_moves"), gl("1200") + gl("1210"))
    worst = one("""SELECT MAX(ABS(p.on_hand - COALESCE(m.qty, 0))) FROM erp.products p
                   LEFT JOIN (SELECT product_key, SUM(quantity) qty FROM fact_stock_moves GROUP BY 1) m ON m.product_key = p.id
                   WHERE p.kind = 'stock'""")
    expect("stock movements add up to quantity on hand, product by product", worst, 0, tolerance=0.001)
    expect("every fact row has a date in the calendar",
           one("SELECT COUNT(*) FROM fact_gl g LEFT JOIN dim_date d ON d.date_key = g.date_key WHERE d.date_key IS NULL"), 0)
    expect("budget rows are for profit and loss accounts only",
           one("SELECT COUNT(*) FROM fact_budget b JOIN dim_account a ON a.account_key = b.account_key WHERE a.statement <> 'Profit and loss'"), 0)
    if not all(results):
        sys.exit("The model does not agree with the ledgers. Do not report from it.")


def export(db: sqlite3.Connection) -> None:
    CSV_DIR.mkdir(parents=True, exist_ok=True)
    tables = [r[0] for r in db.execute("SELECT name FROM main.sqlite_master WHERE type = 'table' ORDER BY name")]
    print()
    for table in tables:
        cursor = db.execute(f"SELECT * FROM {table}")
        with open(CSV_DIR / f"{table}.csv", "w", newline="", encoding="utf-8") as f:
            writer = csv.writer(f)
            writer.writerow(c[0] for c in cursor.description)
            rows = cursor.fetchall()
            writer.writerows(rows)
        print(f"  {table:<22}{len(rows):>7} rows")


if __name__ == "__main__":
    database = build()
    print("Checks")
    check(database)
    export(database)
    database.execute("DETACH DATABASE erp")
    database.execute("VACUUM")
    database.close()
    print(f"\nWrote {WAREHOUSE.relative_to(HERE.parent)} and {CSV_DIR.relative_to(HERE.parent)}/")
