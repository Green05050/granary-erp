"""Draws the three report pages from the project files and the CSV data, without Power BI.

    python analytics/powerbi/preview.py        (needs pandas and matplotlib)

It places each visual where the report puts it and works out the measures separately in pandas. So it
shows what to expect before opening Power BI Desktop, and gives figures to check the real report against.
It is a drawing of the design, not a screenshot of Power BI.
"""
import json
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import pandas as pd
from matplotlib.patches import Rectangle

HERE = Path(__file__).parent
CSV = HERE.parent / "data" / "csv"
PAGES = HERE / "report" / "HarbourLane.Report" / "definition" / "pages"
T = {p.stem: pd.read_csv(p, dtype={"code": str, "account_key": str, "product_key": str, "customer_key": str, "supplier_key": str}) for p in CSV.glob("*.csv")}
KEY = {"dim_date": "date_key", "dim_product": "product_key", "dim_customer": "customer_key", "dim_supplier": "supplier_key", "dim_account": "account_key"}
INK, SOFT, RULE, COLOURS = "#15231C", "#55655C", "#D3DBD3", ["#1F6F54", "#C9B27A", "#9CC4B1", "#15231C"]
div = lambda a, b: None if a is None or not b else a / b


class View:
    """What Power BI calls the filter context: a set of conditions on the dimension tables."""
    def __init__(self, **where):
        self.where = where

    def dates(self):
        d = T["dim_date"]
        for col, v in self.where.items():
            if col.startswith("dim_date"):
                d = d[d[col.split("__")[1]] == v]
        return d

    def rows(self, fact, dates="in view"):
        f = T[fact]
        for col, v in self.where.items():
            dim, name = col.split("__")
            if dim != "dim_date" and KEY[dim] in f:
                f = f[f[KEY[dim]].isin(T[dim].loc[T[dim][name] == v, KEY[dim]])]
        if isinstance(dates, str) and dates == "to date":
            return f[f.date_key <= self.dates().date_key.max()]
        return f[f.date_key.isin(self.dates().date_key if isinstance(dates, str) else dates)]

    def ledger(self, dates="in view", **account):
        f = self.rows("fact_gl", dates).merge(T["dim_account"], on="account_key")
        for k, v in account.items():
            f = f[f[k] == v]
        return f.amount.sum() if len(f) else None

    def get(self, m):
        neg = lambda x: None if x is None else -x
        zero = lambda x: x or 0
        total = lambda f, c: f[c].sum() if len(f) else None
        if m in ("Net Sales", "Cost of Sales"):
            return total(self.rows("fact_sales"), "net_amount" if m == "Net Sales" else "cost_amount")
        if m == "Net Sales LY":
            return total(self.rows("fact_sales", self.dates().date_key - 10000), "net_amount")
        if m == "Gross Margin %": return div(zero(self.get("Net Sales")) - zero(self.get("Cost of Sales")), self.get("Net Sales"))
        if m == "Sales Growth %": return div(zero(self.get("Net Sales")) - zero(self.get("Net Sales LY")), self.get("Net Sales LY"))
        if m == "Average Invoice Value":
            f = self.rows("fact_sales"); return div(self.get("Net Sales"), f[f.is_credit_note == 0].invoice_number.nunique())
        if m == "Return Rate %":
            f = self.rows("fact_sales"); return div(-f[f.is_credit_note == 1].net_amount.sum() or None, f[f.is_credit_note == 0].net_amount.sum())
        if m == "Income": return neg(self.ledger(account_type="Income"))
        if m == "Overheads": return self.ledger(account_type="Overheads")
        if m == "Net Profit": return zero(self.get("Income")) - zero(self.ledger(account_type="Cost of sales")) - zero(self.get("Overheads"))
        if m == "Net Margin %": return div(self.get("Net Profit"), self.get("Income"))
        if m == "Bank Balance": return self.ledger("to date", code="1000")
        if m in ("Budget Sales", "Budget Overheads"):
            f = self.rows("fact_budget").merge(T["dim_account"], on="account_key")
            return total(f[f.account_type == ("Income" if m == "Budget Sales" else "Overheads")], "budget_amount")
        if m == "Sales Variance": return zero(self.get("Income")) - zero(self.get("Budget Sales"))
        if m == "Sales Variance %": return div(self.get("Sales Variance"), self.get("Budget Sales"))
        if m == "Stock Value": return total(self.rows("fact_stock_moves", "to date"), "value")
        if m == "Days Of Stock": return div(self.get("Stock Value"), div(self.get("Cost of Sales"), len(self.dates())))
        if m == "Units Produced": return total(self.rows("fact_production"), "quantity")
        if m == "Purchase Spend": return total(self.rows("fact_purchases"), "net_amount")
        po = self.rows("fact_purchase_orders")
        if m == "Purchase Orders": return len(po) or None
        if m in ("On Time %", "In One Delivery %", "Average Days Late"):
            return po[{"On Time %": "on_time", "In One Delivery %": "in_one_delivery", "Average Days Late": "days_late"}[m]].mean() if len(po) else None
        if m == "Supplier Score":
            f = self.rows("fact_purchases")
            back = zero(div(-f[f.is_credit_note == 1].net_amount.sum(), f[f.is_credit_note == 0].net_amount.sum()))
            return 100 * (.5 * self.get("On Time %") + .2 * self.get("In One Delivery %") + .3 * max(0, 1 - 10 * back)) if len(po) else None
        raise KeyError(m)


def show(m, v):
    if v is None or v != v: return ""
    if abs(v) < .005: v = 0
    if m.endswith("%"): return f"{v:.1%}"
    if m == "Average Days Late": return f"{v:.1f}"
    if m in ("Units Produced", "Purchase Orders", "Supplier Score", "Days Of Stock"): return f"{v:,.0f}"
    return f"£{v:,.0f}" if v >= 0 else f"-£{-v:,.0f}"


def name_of(p):
    f = p["field"]
    return ("column", f["Column"]["Expression"]["SourceRef"]["Entity"], f["Column"]["Property"]) if "Column" in f else ("measure", None, f["Measure"]["Property"])


def groups(dim, col, measures, extra=None):
    out = []
    for value in sorted(T[dim][col].dropna().unique()):
        v = View(**{"dim_date__year": 2026, f"{dim}__{col}": value, **(extra or {})})
        if dim == "dim_date" and not len(v.dates()): continue
        got = [v.get(m) for m in measures]
        if any(g is not None and g == g and g != 0 for g in got): out.append((value, got))
    return out


def draw(page):
    meta = json.loads((PAGES / page / "page.json").read_text())
    W, H = meta["width"], meta["height"]
    fig = plt.figure(figsize=(W / 100, H / 100), dpi=150, facecolor="#F2F5F1")
    back = fig.add_axes((0, 0, 1, 1)); back.set_xlim(0, W); back.set_ylim(H, 0); back.axis("off")
    for f in sorted((PAGES / page / "visuals").glob("*/visual.json"), key=lambda f: json.loads(f.read_text())["position"]["z"]):
        v = json.loads(f.read_text()); p, vis = v["position"], v["visual"]; x, y, w, h = p["x"], p["y"], p["width"], p["height"]
        kind = vis["visualType"]; roles = {k: s["projections"] for k, s in vis.get("query", {}).get("queryState", {}).items()}
        if kind == "textbox":
            a, b = [q["textRuns"][0]["value"] for q in vis["objects"]["general"][0]["properties"]["paragraphs"]]
            back.text(x + 4, y + 26, a, size=16, weight="bold", color=INK, va="center"); back.text(x + 4, y + 54, b, size=8, color=SOFT, va="center"); continue
        back.add_patch(Rectangle((x, y), w, h, fc="white", ec=RULE, lw=.8))
        if kind == "slicer":
            q = roles["Values"][0]
            back.text(x + 10, y + 18, q["displayName"], size=7.5, color=SOFT, va="center"); back.text(x + 10, y + 42, "2026" if name_of(q)[2] == "year" else "All", size=9, color=INK, va="center"); back.text(x + w - 16, y + 42, "▾", size=9, color=SOFT, va="center"); continue
        if kind == "card":
            q = roles["Values"][0]; m = name_of(q)[2]
            back.text(x + w / 2, y + 40, show(m, View(dim_date__year=2026).get(m)), size=18, color=INK, ha="center", va="center"); back.text(x + w / 2, y + 74, q.get("displayName", m), size=7.5, color=SOFT, ha="center", va="center"); continue
        title = vis["visualContainerObjects"]["title"][0]["properties"]["text"]["expr"]["Literal"]["Value"].strip("'")
        back.text(x + 12, y + 18, title, size=8.5, weight="bold", color=INK, va="center")
        if kind == "tableEx":
            q = roles["Values"]; _, dim, col = name_of(q[0]); ms = [name_of(z)[2] for z in q[1:]]; rows = groups(dim, col, ms)
            sort = vis["query"]["sortDefinition"]["sort"][0]
            if "Measure" in sort["field"]:
                i = ms.index(sort["field"]["Measure"]["Property"]); rows.sort(key=lambda r: -(r[1][i] or 0))
            first = .34; step = (1 - first) / len(ms); fit = int((h - 62) // 17)
            for j, z in enumerate(q):
                back.text(x + 12 if j == 0 else x + w * (first + step * j) - 12, y + 42, z.get("displayName", name_of(z)[2]), size=7, weight="bold", color=SOFT, va="center", ha="left" if j == 0 else "right")
            for r, (label, got) in enumerate(rows[:fit]):
                yy = y + 62 + 17 * r
                back.text(x + 12, yy, str(label), size=7, color=INK, va="center")
                for j, (m, g) in enumerate(zip(ms, got), 1): back.text(x + w * (first + step * j) - 12, yy, show(m, g), size=7, color=INK, va="center", ha="right")
            continue
        q, ms = roles["Category"][0], roles["Y"]; _, dim, col = name_of(q); bars = kind == "clusteredBarChart"
        left = 168 if bars else 52
        ax = fig.add_axes(((x + left) / W, 1 - (y + h - (14 if bars else 26)) / H, (w - left - (54 if bars else 14)) / W, (h - (50 if bars else 78)) / H))
        ax.set_facecolor("white"); [s.set_visible(False) for s in ax.spines.values()]; ax.tick_params(length=0, labelsize=6.5, colors=SOFT)
        names = [name_of(z)[2] for z in ms]; labels = [z.get("displayName", n) for z, n in zip(ms, names)]
        if "Series" in roles:
            _, sd, sc = name_of(roles["Series"][0]); lines = {}
            for s in sorted(T[sd][sc].unique()):
                g = groups(dim, col, names, {f"{sd}__{sc}": s})
                if g: lines[s] = [(a, b[0]) for a, b in g]
        else:
            rows = groups(dim, col, names)
            if bars: rows.sort(key=lambda r: r[1][0] or 0)
            lines = {l: [(a, b[i]) for a, b in rows] for i, l in enumerate(labels)}
        for i, (l, pts) in enumerate(lines.items()):
            xs = [a if bars else pd.Period(a, "M").strftime("%b") for a, _ in pts]; ys = [b or 0 for _, b in pts]; n = len(lines); size = .74 / n
            if kind == "lineChart": ax.plot(xs, ys, color=COLOURS[i], lw=1.8, label=l)
            elif bars:
                at = [k + (n - 1) * size / 2 - i * size for k in range(len(xs))]; ax.barh(at, ys, size, color=COLOURS[i], label=l); ax.set_yticks(range(len(xs)), xs)
                if n == 1: [ax.text(b, k, " " + show(names[0], b), va="center", size=6.5, color=INK) for k, b in enumerate(ys)]
            else: ax.bar([k - (n - 1) * size / 2 + i * size for k in range(len(xs))], ys, size, color=COLOURS[i], label=l); ax.set_xticks(range(len(xs)), xs)
        money = show(names[0], 1).startswith("£")
        if bars and len(lines) == 1: ax.set_xticks([])
        else:
            axis = ax.xaxis if bars else ax.yaxis; axis.set_major_formatter(lambda v, _, money=money: (f"£{v:,.0f}" if money else f"{v:,.0f}")); axis.grid(True, color="#E8EDE8", lw=.6); ax.set_axisbelow(True)
        if not bars: ax.set_ylim(bottom=min(0, ax.get_ylim()[0]))
        if len(lines) > 1: ax.legend(loc="lower left" if not bars else "lower right", bbox_to_anchor=(0, 1.0) if not bars else None, ncol=4, frameon=False, fontsize=6.5, labelcolor=SOFT)
    out = HERE / "preview" / f"{page}.png"; out.parent.mkdir(exist_ok=True); fig.savefig(out, facecolor=fig.get_facecolor()); plt.close(fig)


if __name__ == "__main__":
    year = View(dim_date__year=2026)
    for m in ("Net Sales", "Net Sales LY", "Gross Margin %", "Net Profit", "Overheads", "Budget Sales", "Bank Balance"): print(f"{m}: {year.get(m):,.4f}")
    print("Purchase Orders, all years:", View().get("Purchase Orders"), f"on time {View().get('On Time %'):.1%}")
    for page in json.loads((PAGES / "pages.json").read_text())["pageOrder"]: draw(page)
