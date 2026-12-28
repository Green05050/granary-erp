"""Runs every PostgreSQL answer and checks it gives the same rows as the SQLite answer to the same question.

    python analytics/sql/postgres/load.py
    python analytics/sql/postgres/check.py          # uses DATABASE_URL, or the local default

Two versions of a query that agree on 26 questions are good evidence that both are right.
"""
import datetime
import decimal
import os
import re
import sqlite3
import sys
from pathlib import Path

import psycopg2

HERE = Path(__file__).parent
URL = os.environ.get("DATABASE_URL", "postgresql://postgres@localhost:5432/granary")
PATTERN = re.compile(r"^-- Q(\d+)\. ([^\n]*)\n((?:--[^\n]*\n)*)(.*?;)", re.S | re.M)


def answers(path: Path) -> dict[int, str]:
    return {int(m.group(1)): m.group(4) for m in PATTERN.finditer(path.read_text())}


def plain(value):
    """Puts both databases' values in one form: numbers as floats, dates as text, yes/no as 1/0, nothing as ''."""
    if value is None:
        return ""
    if isinstance(value, bool):
        return float(value)
    if isinstance(value, (int, float, decimal.Decimal)):
        return float(value)
    if isinstance(value, (datetime.date, datetime.datetime)):
        return value.isoformat()[:10]
    return str(value).strip()


def same(a, b) -> bool:
    if isinstance(a, float) and isinstance(b, float):
        # SQLite adds up binary floats and PostgreSQL adds up exact decimals, so a figure that sits on a
        # rounding boundary can land one step either side. Anything more than that is a real difference.
        return abs(a - b) <= 0.011 or abs(a - b) <= 0.0006 * max(abs(a), abs(b))
    return a == b


def main() -> None:
    lite = sqlite3.connect(HERE.parent.parent / "data" / "warehouse.sqlite")
    pg = psycopg2.connect(URL)
    pg.set_client_encoding("UTF8")
    sqlite_sql, postgres_sql = answers(HERE.parent / "02_solutions.sql"), answers(HERE / "solutions.sql")
    if sqlite_sql.keys() != postgres_sql.keys():
        sys.exit(f"Question numbers differ: {sorted(sqlite_sql.keys() ^ postgres_sql.keys())}")
    failed = 0
    for number in sorted(sqlite_sql):
        expected = [[plain(v) for v in row] for row in lite.execute(sqlite_sql[number])]
        with pg.cursor() as cur:
            try:
                cur.execute(postgres_sql[number])
                got = [[plain(v) for v in row] for row in cur.fetchall()]
            except psycopg2.Error as e:
                pg.rollback()
                print(f"Q{number:<3} FAILED to run: {str(e).splitlines()[0]}")
                failed += 1
                continue
        problem = ""
        if len(got) != len(expected):
            problem = f"{len(got)} rows against {len(expected)}"
        else:
            for i, (g, e) in enumerate(zip(got, expected)):
                if len(g) != len(e) or not all(same(x, y) for x, y in zip(g, e)):
                    problem = f"row {i + 1}: {g} against {e}"
                    break
        print(f"Q{number:<3} {'DIFFERENT  ' + problem if problem else f'same {len(got)} rows'}")
        failed += bool(problem)
    sys.exit(f"\n{failed} of {len(sqlite_sql)} answers differ." if failed else None)


if __name__ == "__main__":
    main()
