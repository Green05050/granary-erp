"""Writes the Power BI project in report/: the data model, the measures and three report pages.

    python analytics/powerbi/build_report.py

Power BI Desktop can save a report as a folder of text files (a .pbip project) and open one written by
hand. This script writes those files, so the model and the pages can be read and reviewed like code.
The measures come from measures.dax, which stays the one place they are written down.
"""
import csv
import json
import re
import uuid
from pathlib import Path

HERE = Path(__file__).parent
CSV = HERE.parent / "data" / "csv"
OUT = HERE / "report"
NAME = "HarbourLane"
# Where the report reads its data from: the CSV files in the public repository. It is a parameter in the
# model, so it can be pointed at a folder on a computer or at another copy.
DATA = "https://raw.githubusercontent.com/Green05050/granary-erp/main/analytics/data/csv/"
SCHEMA = "https://developer.microsoft.com/json-schemas/fabric/"
INK, GREEN, PALE, SAND, RED, SOFT, RULE, PAPER = "#15231C", "#1F6F54", "#9CC4B1", "#C9B27A", "#A23B32", "#55655C", "#D3DBD3", "#F2F5F1"


def tag(*parts) -> str:
    """The same id every time for the same thing, so rebuilding changes nothing that has not changed."""
    return str(uuid.uuid5(uuid.NAMESPACE_URL, "granary/" + "/".join(parts)))


def write(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


# ---------------------------------------------------------------- the data model

WHOLE = {"date_key", "year", "quarter", "month", "day_of_week", "is_weekend", "is_credit_note", "terms_days", "lead_time_days", "deliveries",
         "quoted_lead_days", "actual_lead_days", "days_late", "on_time", "in_one_delivery", "normal_sign"}
DATES = {"date", "week_start", "order_date", "promised_date", "received_date"}
NUMBERS = {"list_price", "purchase_price", "reorder_point", "reorder_qty", "quantity", "unit_price", "net_amount", "tax_amount", "cost_amount",
           "order_value", "value", "debit", "credit", "amount", "budget_amount", "total_cost", "unit_cost"}
SORT_BY = {"month_name": "month", "day_name": "day_of_week"}

RELATIONSHIPS = [
    ("fact_sales", "date_key", "dim_date"), ("fact_sales", "product_key", "dim_product"), ("fact_sales", "customer_key", "dim_customer"),
    ("fact_purchases", "date_key", "dim_date"), ("fact_purchases", "product_key", "dim_product"), ("fact_purchases", "supplier_key", "dim_supplier"),
    ("fact_purchase_orders", "date_key", "dim_date"), ("fact_purchase_orders", "supplier_key", "dim_supplier"),
    ("fact_stock_moves", "date_key", "dim_date"), ("fact_stock_moves", "product_key", "dim_product"),
    ("fact_gl", "date_key", "dim_date"), ("fact_gl", "account_key", "dim_account"),
    ("fact_budget", "date_key", "dim_date"), ("fact_budget", "account_key", "dim_account"),
    ("fact_production", "date_key", "dim_date"), ("fact_production", "product_key", "dim_product"),
]
# Which table each group of measures is shown under.
HOME = {"Sales": "fact_sales", "Time intelligence": "fact_sales", "Finance": "fact_gl", "Budget": "fact_budget", "Stock": "fact_stock_moves", "Production": "fact_production", "Suppliers": "fact_purchase_orders"}
COUNTS = {"Units Sold", "Units Produced", "Invoices", "Purchase Orders", "Stock Quantity", "Supplier Score", "Days Of Stock"}


def measures() -> list[dict]:
    """Reads measures.dax: a // ---------- heading ---------- starts a group, and `Name = expression` a measure."""
    out, group = [], ""
    for line in (HERE / "measures.dax").read_text(encoding="utf-8").splitlines():
        heading = re.match(r"// -+ ([A-Za-z ]+)", line)
        start = re.match(r"^([A-Z][A-Za-z0-9 %()]*?) =\s*(.*)$", line)
        if heading:
            group = heading.group(1).strip()
        elif start and not line.startswith("//"):
            out.append({"name": start.group(1), "group": group, "lines": [start.group(2)] if start.group(2) else []})
        elif line.startswith((" ", ")")) and out:
            out[-1]["lines"].append(line)
    return out


def number_format(name: str) -> str:
    if name.endswith("%"):
        return "0.0%"
    if name in COUNTS:
        return "#,0"
    if name == "Average Days Late":
        return "0.0"
    return "£#,0"


def table(name: str, all_measures: list[dict]) -> dict:
    columns = next(csv.reader(open(CSV / f"{name}.csv", encoding="utf-8")))
    types, cols = [], []
    for c in columns:
        kind, m = ("int64", "Int64.Type") if c in WHOLE else ("dateTime", "type date") if c in DATES else ("double", "type number") if c in NUMBERS else ("string", "type text")
        types.append(f'{{"{c}", {m}}}')
        col = {"name": c, "dataType": kind, "sourceColumn": c, "summarizeBy": "none", "lineageTag": tag(name, c)}
        if kind == "dateTime":
            col["formatString"] = "dd mmm yyyy"
        if name == "dim_date" and c == "date":
            col["isKey"] = True                     # together with dataCategory Time, this marks the date table
        if name == "dim_date" and c in SORT_BY:
            col["sortByColumn"] = SORT_BY[c]
        if c.endswith("_key") or c.endswith("_id"):
            col["isHidden"] = True                  # joins the tables together; not something to put on a chart
        cols.append(col)
    out = {"name": name, "lineageTag": tag(name), "columns": cols, "partitions": [{
        "name": name, "mode": "import", "source": {"type": "m", "expression": [
            "let",
            f'    Source = Csv.Document(Web.Contents(DataFolder & "{name}.csv"), [Delimiter = ",", Encoding = 65001, QuoteStyle = QuoteStyle.Csv]),',
            "    Headers = Table.PromoteHeaders(Source, [PromoteAllScalars = true]),",
            f'    Typed = Table.TransformColumnTypes(Headers, {{{", ".join(types)}}}, "en-GB")',
            "in",
            "    Typed",
        ]}}]}
    if name == "dim_date":
        out["dataCategory"] = "Time"
    mine = [m for m in all_measures if HOME[m["group"]] == name]
    if mine:
        out["measures"] = [{"name": m["name"], "expression": m["lines"], "formatString": number_format(m["name"]), "displayFolder": m["group"], "lineageTag": tag("measure", m["name"])} for m in mine]
    return out


def model(all_measures: list[dict]) -> dict:
    names = sorted(p.stem for p in CSV.glob("*.csv"))
    return {"compatibilityLevel": 1567, "model": {
        "culture": "en-GB", "sourceQueryCulture": "en-GB", "defaultPowerBIDataSourceVersion": "powerBI_V3", "discourageImplicitMeasures": True,
        "dataAccessOptions": {"legacyRedirects": True, "returnErrorValuesAsNull": True},
        "expressions": [{"name": "DataFolder", "kind": "m", "lineageTag": tag("DataFolder"), "annotations": [{"name": "PBI_ResultType", "value": "Text"}],
                         "expression": f'"{DATA}" meta [IsParameterQuery = true, Type = "Text", IsParameterQueryRequired = true]'}],
        "tables": [table(n, all_measures) for n in names],
        "relationships": [{"name": tag("rel", f, c), "fromTable": f, "fromColumn": c, "toTable": t, "toColumn": c} for f, c, t in RELATIONSHIPS],
        "annotations": [{"name": "__PBI_TimeIntelligenceEnabled", "value": "0"}, {"name": "PBI_QueryOrder", "value": json.dumps(["DataFolder", *names])}],
    }}


# ---------------------------------------------------------------- the report

def lit(value) -> dict:
    text = "true" if value is True else "false" if value is False else f"{value}D" if isinstance(value, (int, float)) else "'" + str(value).replace("'", "''") + "'"
    return {"expr": {"Literal": {"Value": text}}}


def colour(hex_code: str) -> dict:
    return {"solid": {"color": lit(hex_code)}}


class Report:
    def __init__(self, all_measures):
        self.home = {m["name"]: HOME[m["group"]] for m in all_measures}
        self.pages = []

    def field(self, ref: str, label: str | None = None) -> dict:
        """'dim_date.year' is a column; anything without a dot is a measure."""
        if "." in ref:
            entity, prop = ref.split(".")
            f = {"field": {"Column": {"Expression": {"SourceRef": {"Entity": entity}}, "Property": prop}}, "queryRef": ref}
        else:
            entity = self.home[ref]
            f = {"field": {"Measure": {"Expression": {"SourceRef": {"Entity": entity}}, "Property": ref}}, "queryRef": f"{entity}.{ref}"}
        return {**f, **({"displayName": label} if label else {})}

    def page(self, key: str, title: str, subtitle: str, slicers: list[tuple[str, str]]):
        self.current = {"key": key, "title": title, "visuals": []}
        self.pages.append(self.current)
        self.text(title, subtitle)
        for i, (ref, label) in enumerate(slicers):
            self.slicer(ref, label, 1264 - 176 * (len(slicers) - i))

    def add(self, kind, x, y, w, h, *, roles=None, title=None, sort=None, objects=None, plain=False):
        n = len(self.current["visuals"])
        name = tag("visual", self.current["key"], str(n)).replace("-", "")[:20]
        v: dict = {"visualType": kind}
        if roles:
            state = {}
            for role, refs in roles.items():
                state[role] = {"projections": [self.field(*r) if isinstance(r, tuple) else self.field(r) for r in refs]}
                if role in ("Category", "Rows") or kind == "slicer":
                    for p in state[role]["projections"]:
                        p["active"] = True
            v["query"] = {"queryState": state}
            if sort:
                ref, direction = sort
                v["query"]["sortDefinition"] = {"sort": [{"field": self.field(ref)["field"], "direction": direction}]}
        if objects:
            v["objects"] = objects
        box = {} if plain else {"title": [{"properties": {"show": lit(bool(title)), **({"text": lit(title)} if title else {})}}]}
        if plain:
            box = {"background": [{"properties": {"show": lit(False)}}], "border": [{"properties": {"show": lit(False)}}], "title": [{"properties": {"show": lit(False)}}]}
        v["visualContainerObjects"] = box
        v["drillFilterOtherVisuals"] = True
        self.current["visuals"].append({
            "$schema": SCHEMA + "item/report/definition/visualContainer/2.0.0/schema.json", "name": name,
            "position": {"x": x, "y": y, "z": n * 1000, "width": w, "height": h, "tabOrder": n * 1000}, "visual": v})

    def text(self, title, subtitle):
        run = lambda t, size, hex_code, weight="normal": {"textRuns": [{"value": t, "textStyle": {"fontSize": size, "color": hex_code, "fontWeight": weight}}]}
        self.add("textbox", 16, 8, 680, 72, objects={"general": [{"properties": {"paragraphs": [run(title, "20pt", INK, "bold"), run(subtitle, "10pt", SOFT)]}}]}, plain=True)

    def slicer(self, ref, label, x):
        entity, prop = ref.split(".")
        objects = {"data": [{"properties": {"mode": lit("Dropdown")}}], "header": [{"properties": {"show": lit(True), "text": lit(label)}}]}
        if prop == "year":   # the report opens on 2026, the latest year with sales in it
            column = {"Column": {"Expression": {"SourceRef": {"Source": "d"}}, "Property": prop}}
            objects["general"] = [{"properties": {"filter": {"filter": {"Version": 2, "From": [{"Name": "d", "Entity": entity, "Type": 0}],
                "Where": [{"Condition": {"In": {"Expressions": [column], "Values": [[{"Literal": {"Value": "2026L"}}]]}}}]}}}}]
        self.add("slicer", x, 12, 160, 64, roles={"Values": [(ref, label)]}, sort=(ref, "Ascending"), objects=objects)

    def cards(self, refs):
        w = (1248 - 16 * (len(refs) - 1)) / len(refs)
        for i, r in enumerate(refs):
            self.add("card", 16 + i * (w + 16), 92, w, 96, roles={"Values": [r]}, objects={
                "labels": [{"properties": {"fontSize": lit(24), "color": colour(INK), "labelDisplayUnits": lit(1)}}],
                "categoryLabels": [{"properties": {"show": lit(True), "fontSize": lit(10), "color": colour(SOFT)}}]})

    def save(self, folder: Path):
        root = folder / "definition"
        write(folder / "definition.pbir", {"$schema": SCHEMA + "item/report/definitionProperties/2.0.0/schema.json", "version": "4.0", "datasetReference": {"byPath": {"path": f"../{NAME}.SemanticModel"}}})
        write(root / "version.json", {"$schema": SCHEMA + "item/report/definition/versionMetadata/1.0.0/schema.json", "version": "2.0.0"})
        write(root / "report.json", {
            "$schema": SCHEMA + "item/report/definition/report/2.0.0/schema.json",
            "themeCollection": {"baseTheme": {"name": "CY24SU10", "reportVersionAtImport": "5.61", "type": "SharedResources"},
                                "customTheme": {"name": "Granary.json", "reportVersionAtImport": "5.61", "type": "RegisteredResources"}},
            "objects": {"outspacePane": [{"properties": {"expanded": lit(False)}}]},
            "resourcePackages": [
                {"name": "SharedResources", "type": "SharedResources", "items": [{"name": "CY24SU10", "path": "BaseThemes/CY24SU10.json", "type": "BaseTheme"}]},
                {"name": "RegisteredResources", "type": "RegisteredResources", "items": [{"name": "Granary.json", "path": "Granary.json", "type": "CustomTheme"}]}],
            "settings": {"useStylableVisualContainerHeader": True, "exportDataMode": "AllowSummarized", "defaultDrillFilterOtherVisuals": True, "allowChangeFilterTypes": True, "useEnhancedTooltips": True}})
        write(folder / "StaticResources" / "RegisteredResources" / "Granary.json", {
            "name": "Granary", "dataColors": [GREEN, SAND, PALE, INK, RED, "#5B8DB8", "#8A6FA8", SOFT],
            "good": GREEN, "neutral": SAND, "bad": RED, "background": "#FFFFFF", "foreground": INK, "tableAccent": GREEN,
            "visualStyles": {"*": {"*": {
                "background": [{"show": True, "color": {"solid": {"color": "#FFFFFF"}}, "transparency": 0}],
                "border": [{"show": True, "color": {"solid": {"color": RULE}}, "radius": 3}],
                "title": [{"fontColor": {"solid": {"color": INK}}, "fontSize": 11, "bold": True}]}},
                "page": {"*": {"background": [{"color": {"solid": {"color": PAPER}}, "transparency": 0}]}}}})
        write(root / "pages" / "pages.json", {"$schema": SCHEMA + "item/report/definition/pagesMetadata/1.0.0/schema.json", "pageOrder": [p["key"] for p in self.pages], "activePageName": self.pages[0]["key"]})
        for p in self.pages:
            write(root / "pages" / p["key"] / "page.json", {"$schema": SCHEMA + "item/report/definition/page/2.0.0/schema.json", "name": p["key"], "displayName": p["title"], "displayOption": "FitToPage", "height": 720, "width": 1280})
            for v in p["visuals"]:
                write(root / "pages" / p["key"] / "visuals" / v["name"] / "visual.json", v)


def build_pages(r: Report):
    year, month = ("dim_date.year", "Year"), "dim_date.year_month"
    legend = {"legend": [{"properties": {"show": lit(True), "position": lit("Top")}}]}
    values = {"labels": [{"properties": {"show": lit(True)}}]}

    r.page("sales", "Sales overview", "Who buys what, and is it growing?", [year, ("dim_product.category", "Category"), ("dim_customer.segment", "Customer type")])
    r.cards(["Net Sales", "Gross Margin %", ("Sales Growth %", "Growth on last year"), "Average Invoice Value"])
    r.add("lineChart", 16, 204, 780, 244, title="Net sales by month, against the year before", roles={"Category": [(month, "Month")], "Y": ["Net Sales", ("Net Sales LY", "A year earlier")]}, sort=(month, "Ascending"), objects=legend)
    r.add("clusteredBarChart", 812, 204, 452, 244, title="Net sales by customer type", roles={"Category": [("dim_customer.segment", "Customer type")], "Y": ["Net Sales"]}, sort=("Net Sales", "Descending"), objects=values)
    r.add("clusteredBarChart", 16, 464, 560, 240, title="Net sales by product", roles={"Category": [("dim_product.product_name", "Product")], "Y": ["Net Sales"]}, sort=("Net Sales", "Descending"), objects=values)
    r.add("tableEx", 592, 464, 672, 240, title="Customers", roles={"Values": [("dim_customer.customer_name", "Customer"), "Net Sales", "Gross Margin %", "Return Rate %"]}, sort=("Net Sales", "Descending"))

    r.page("finance", "Finance", "Is the business making money, and is it on plan?", [year])
    r.cards(["Income", "Net Profit", "Net Margin %", ("Bank Balance", "In the bank at the end")])
    r.add("clusteredColumnChart", 16, 204, 740, 244, title="Sales against budget by month", roles={"Category": [(month, "Month")], "Y": [("Income", "Actual sales"), ("Budget Sales", "Budget")]}, sort=(month, "Ascending"), objects=legend)
    r.add("lineChart", 16, 464, 740, 240, title="Bank balance at the end of each month", roles={"Category": [(month, "Month")], "Y": ["Bank Balance"]}, sort=(month, "Ascending"))
    r.add("tableEx", 772, 204, 492, 244, title="Difference from budget, by month", roles={"Values": [(month, "Month"), ("Sales Variance", "Sales, over or under"), ("Sales Variance %", "Per cent")]}, sort=(month, "Ascending"))
    r.add("clusteredBarChart", 772, 464, 492, 240, title="Overheads against budget", roles={"Category": [("dim_account.account_name", "Account")], "Y": [("Overheads", "Actual"), ("Budget Overheads", "Budget")]}, sort=("Overheads", "Descending"), objects=legend)

    r.page("operations", "Operations", "Is stock under control, and are suppliers reliable?", [year])
    r.cards([("Stock Value", "Stock at the end"), ("Purchase Orders", "Purchase orders received"), ("On Time %", "Delivered on time"), ("Purchase Spend", "Bought from suppliers")])
    r.add("tableEx", 16, 204, 740, 244, title="Suppliers, best score first", roles={"Values": [("dim_supplier.supplier_name", "Supplier"), ("Purchase Orders", "Orders"), "On Time %", ("In One Delivery %", "In one delivery"), ("Average Days Late", "Days late"), ("Supplier Score", "Score")]}, sort=("Supplier Score", "Descending"))
    r.add("clusteredColumnChart", 772, 204, 492, 244, title="Units produced by month", roles={"Category": [(month, "Month")], "Y": [("Units Produced", "Units")]}, sort=(month, "Ascending"))
    r.add("lineChart", 16, 464, 740, 240, title="Value of stock at the end of each month", roles={"Category": [(month, "Month")], "Series": [("dim_product.product_type", "Type")], "Y": ["Stock Value"]}, sort=(month, "Ascending"), objects=legend)
    r.add("clusteredBarChart", 772, 464, 492, 240, title="Days of stock held, by product", roles={"Category": [("dim_product.product_name", "Product")], "Y": ["Days Of Stock"]}, sort=("Days Of Stock", "Descending"), objects=values)


def main():
    found = measures()
    semantic = OUT / f"{NAME}.SemanticModel"
    write(semantic / "definition.pbism", {"$schema": SCHEMA + "item/semanticModel/definitionProperties/1.0.0/schema.json", "version": "4.0", "settings": {}})
    write(semantic / "model.bim", model(found))
    r = Report(found)
    build_pages(r)
    r.save(OUT / f"{NAME}.Report")
    for kind, folder in (("SemanticModel", semantic), ("Report", OUT / f"{NAME}.Report")):
        write(folder / ".platform", {"$schema": SCHEMA + "gitIntegration/platformProperties/2.0.0/schema.json", "metadata": {"type": kind, "displayName": NAME}, "config": {"version": "2.0", "logicalId": tag("item", kind)}})
    write(OUT / f"{NAME}.pbip", {"$schema": SCHEMA + "pbip/pbipProperties/1.0.0/schema.json", "version": "1.0", "artifacts": [{"report": {"path": f"{NAME}.Report"}}], "settings": {"enableAutoRecovery": True}})
    print(f"{len(found)} measures, {len(r.pages)} pages, {sum(len(p['visuals']) for p in r.pages)} visuals")


if __name__ == "__main__":
    main()
