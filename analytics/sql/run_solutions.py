"""Runs every answer in 02_solutions.sql against the warehouse and prints the first rows of each.

    python analytics/sql/run_solutions.py        # all questions
    python analytics/sql/run_solutions.py 14     # one question, every row
"""
import re
import sqlite3
import sys
from pathlib import Path

HERE = Path(__file__).parent
db = sqlite3.connect(HERE.parent / "data" / "warehouse.sqlite")
text = (HERE / "02_solutions.sql").read_text()
only = sys.argv[1] if len(sys.argv) > 1 else None
failed = 0
for match in re.finditer(r"^-- Q(\d+)\. ([^\n]*)\n((?:--[^\n]*\n)*)(.*?;)", text, re.S | re.M):
    number, title, _, sql = match.groups()
    if only and number != only:
        continue
    try:
        cursor = db.execute(sql)
        rows = cursor.fetchall()
    except sqlite3.Error as e:
        print(f"Q{number} FAILED: {e}")
        failed += 1
        continue
    if not rows:
        print(f"Q{number} returned no rows")
        failed += 1
    print(f"\nQ{number}. {title}  [{len(rows)} rows]")
    print("   " + " | ".join(c[0] for c in cursor.description))
    for row in rows if only else rows[:4]:
        print("   " + " | ".join("" if v is None else str(v) for v in row))
sys.exit(1 if failed else 0)
