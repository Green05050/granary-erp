"""Checks the Power BI project without Power BI, which only runs on Windows.

    python analytics/powerbi/check_report.py                      every name used exists in the data
    python analytics/powerbi/check_report.py --schemas <folder>   also checks each file against Microsoft's
                                                                  published schemas (needs `pip install jsonschema`
                                                                  and a copy of github.com/microsoft/json-schemas)

It does not run DAX. The first real run is the one in Power BI Desktop.
"""
import csv
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).parent
CSV = HERE.parent / "data" / "csv"
ROOT = HERE / "report"
problems: list[str] = []
load = lambda p: json.loads(p.read_text(encoding="utf-8"))

model = load(ROOT / "HarbourLane.SemanticModel" / "model.bim")["model"]
columns = {t["name"]: {c["name"] for c in t["columns"]} for t in model["tables"]}
measures = {m["name"]: (t["name"], "\n".join(m["expression"])) for t in model["tables"] for m in t.get("measures", [])}

# 1. The model has the same tables and columns as the CSV files it loads, and every value fits its type.
fits = {"int64": lambda v: re.fullmatch(r"-?\d+", v), "double": lambda v: re.fullmatch(r"-?\d+(\.\d+)?(e-?\d+)?", v), "dateTime": lambda v: re.fullmatch(r"\d{4}-\d\d-\d\d", v), "string": lambda v: True}
keys: dict[tuple, list] = {}
for t in model["tables"]:
    rows = list(csv.DictReader(open(CSV / f"{t['name']}.csv", encoding="utf-8")))
    if set(rows[0]) != columns[t["name"]]:
        problems.append(f"{t['name']}: columns differ from the CSV")
    for c in t["columns"]:
        values = [r[c["name"]] for r in rows]
        bad = [v for v in values if v != "" and not fits[c["dataType"]](v)]
        if bad:
            problems.append(f"{t['name']}[{c['name']}] is {c['dataType']} but holds {bad[0]!r}")
        if c.get("sortByColumn"):
            if len({(r[c["name"]], r[c["sortByColumn"]]) for r in rows}) != len({r[c["name"]] for r in rows}):
                problems.append(f"{t['name']}[{c['name']}] cannot be sorted by {c['sortByColumn']}")
        keys[(t["name"], c["name"])] = values

# 2. Every relationship joins to a column with no repeats, and nothing is left unmatched.
for r in model["relationships"]:
    one, many = keys[(r["toTable"], r["toColumn"])], keys[(r["fromTable"], r["fromColumn"])]
    if len(one) != len(set(one)):
        problems.append(f"{r['toTable']}[{r['toColumn']}] has repeats")
    if missing := set(many) - set(one):
        problems.append(f"{r['fromTable']}[{r['fromColumn']}] has {len(missing)} values not in {r['toTable']}")

# 3. Every table, column and measure named in a DAX formula exists, and brackets balance.
for name, (home, dax) in measures.items():
    if name.lower() in {c.lower() for c in columns[home]}:
        problems.append(f"{name}: same name as a column in {home}")
    if dax.count("(") != dax.count(")"):
        problems.append(f"{name}: brackets do not balance")
    for table, col in re.findall(r"(\w+)\[([^\]]+)\]", dax):
        if col not in columns.get(table, ()):
            problems.append(f"{name}: no {table}[{col}]")
    for ref in re.findall(r"(?<![\w'])\[([^\]]+)\]", dax):
        if ref not in measures:
            problems.append(f"{name}: no measure [{ref}]")

# 4. Every field on every page exists, and every visual fits on its page without covering another.
pages = ROOT / "HarbourLane.Report" / "definition" / "pages"
count = 0
def walk(x):
    if isinstance(x, dict):
        for kind in ("Column", "Measure"):
            if kind in x and "Entity" in x[kind]["Expression"]["SourceRef"]:
                e, p = x[kind]["Expression"]["SourceRef"]["Entity"], x[kind]["Property"]
                if not (p in columns.get(e, ()) if kind == "Column" else measures.get(p, ("",))[0] == e):
                    yield f"no {kind.lower()} {e}[{p}]"
        for v in x.values():
            yield from walk(v)
    elif isinstance(x, list):
        for v in x:
            yield from walk(v)
for page in load(pages / "pages.json")["pageOrder"]:
    size, boxes = load(pages / page / "page.json"), []
    for f in sorted((pages / page / "visuals").glob("*/visual.json")):
        v = load(f); p = v["position"]; count += 1
        problems += [f"{page}/{v['visual']['visualType']}: {m}" for m in walk(v)]
        if f.parent.name != v["name"]:
            problems.append(f"{f}: folder and name differ")
        if p["x"] < 0 or p["y"] < 0 or p["x"] + p["width"] > size["width"] or p["y"] + p["height"] > size["height"]:
            problems.append(f"{page}/{v['name']} runs off the page")
        for q in boxes:
            if p["x"] < q["x"] + q["width"] and q["x"] < p["x"] + p["width"] and p["y"] < q["y"] + q["height"] and q["y"] < p["y"] + p["height"]:
                problems.append(f"{page}/{v['name']} covers another visual")
        boxes.append(p)

# 5. Microsoft's own description of each file.
checked = 0
if "--schemas" in sys.argv:
    import jsonschema
    from referencing import Registry, Resource
    base = "https://developer.microsoft.com/json-schemas/"
    folder = Path(sys.argv[sys.argv.index("--schemas") + 1])
    registry = Registry(retrieve=lambda uri: Resource.from_contents(load(folder / uri.removeprefix(base))))
    for f in [*ROOT.rglob("*.json"), *ROOT.rglob("*.pbi*"), *ROOT.rglob(".platform")]:
        if not f.is_file() or "StaticResources" in f.parts:
            continue
        data = load(f); checked += 1
        schema = load(folder / data["$schema"].removeprefix(base))
        for e in jsonschema.Draft7Validator(schema, registry=registry).iter_errors(data):
            problems.append(f"{f.relative_to(ROOT)}: {'/'.join(map(str, e.path))}: {e.message[:200]}")

print(f"{len(columns)} tables, {len(model['relationships'])} relationships, {len(measures)} measures, {count} visuals" + (f", {checked} files checked against Microsoft's schemas" if checked else ""))
print("\n".join(problems) if problems else "No problems found")
sys.exit(1 if problems else 0)
