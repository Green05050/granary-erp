"""Creates the reporting model in PostgreSQL and loads it from the CSV files.

    createdb --encoding=UTF8 --template=template0 granary
    python analytics/sql/postgres/load.py              # uses DATABASE_URL, or the local default below

Dimensions are loaded before facts, because a fact row may only refer to a dimension row that exists.
"""
import os
import sys
from pathlib import Path

import psycopg2

HERE = Path(__file__).parent
CSV_DIR = HERE.parent.parent / "data" / "csv"
URL = os.environ.get("DATABASE_URL", "postgresql://postgres@localhost:5432/granary")

TABLES = ["dim_date", "dim_product", "dim_customer", "dim_supplier", "dim_account",
          "fact_sales", "fact_purchases", "fact_purchase_orders", "fact_stock_moves", "fact_gl", "fact_budget", "fact_production"]


def main() -> None:
    try:
        db = psycopg2.connect(URL)
    except psycopg2.OperationalError as e:
        sys.exit(f"Could not connect to {URL}\n{e}")
    db.set_client_encoding("UTF8")         # the CSV files are UTF-8 (Café), whatever the server's default is
    with db, db.cursor() as cur:           # one transaction: either every table loads or none does
        cur.execute((HERE / "schema.sql").read_text())
        for table in TABLES:
            with open(CSV_DIR / f"{table}.csv", encoding="utf-8") as f:
                columns = f.readline().strip()
                f.seek(0)
                # In CSV mode an empty unquoted field is read as NULL, which is what an absent reason or supplier should be.
                cur.copy_expert(f"COPY {table} ({columns}) FROM STDIN WITH (FORMAT csv, HEADER true)", f)
            cur.execute(f"SELECT COUNT(*) FROM {table}")
            print(f"  {table:<22}{cur.fetchone()[0]:>7} rows")
        # The same reconciliation the SQLite build does: the ledger balances and sales lines equal the Sales account.
        cur.execute("SELECT SUM(amount) FROM fact_gl")
        balance = cur.fetchone()[0]
        cur.execute("""SELECT (SELECT SUM(net_amount) FROM fact_sales) +
                              (SELECT SUM(g.amount) FROM fact_gl g JOIN dim_account a USING (account_key) WHERE a.code = '4000')""")
        gap = cur.fetchone()[0]
        if balance != 0 or gap != 0:
            raise SystemExit(f"Loaded data does not reconcile: ledger sums to {balance}, sales differ from the ledger by {gap}")
        print("  ledger balances; sales lines equal the Sales revenue account")
    with db.cursor() as cur:
        db.autocommit = True
        cur.execute("ANALYZE")
    db.close()


if __name__ == "__main__":
    main()
