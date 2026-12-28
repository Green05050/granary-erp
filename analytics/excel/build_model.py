"""Builds the Excel financial model from the warehouse.

    python analytics/excel/build_model.py

Every figure on the working sheets is a live formula over the three data sheets, so the workbook
recalculates when an input (a blue cell) or the data changes. Nothing is pasted in as a number.

If LibreOffice is installed, the script also uses it to add a real PivotTable. Without it, the
Sales pivot sheet keeps its SUMIFS cross-tab and the steps for inserting the PivotTable by hand.
"""
import shutil
import sqlite3
import subprocess
import tempfile
from pathlib import Path

import pandas as pd
from openpyxl import Workbook, load_workbook
from openpyxl.chart import BarChart, LineChart, Reference
from openpyxl.comments import Comment
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation

HERE = Path(__file__).parent
WAREHOUSE = HERE.parent / "data" / "warehouse.sqlite"
OUT = HERE / "harbour-lane-financial-model.xlsx"

FONT = "Arial"
PLAIN = Font(name=FONT, size=10)                                 # a formula on the same sheet, or a label
INPUT = Font(name=FONT, size=10, color="0000FF")                 # a number you may change
LINK = Font(name=FONT, size=10, color="008000")                  # a formula that reads another sheet
BOLD = Font(name=FONT, size=10, bold=True)
BOLD_LINK = Font(name=FONT, size=10, bold=True, color="008000")
TITLE = Font(name=FONT, size=14, bold=True)
NOTE = Font(name=FONT, size=9, color="595959")
HEAD = Font(name=FONT, size=10, bold=True, color="FFFFFF")
HEAD_FILL = PatternFill("solid", fgColor="1F6F54")
BAND = PatternFill("solid", fgColor="E3EFE8")
KEY = PatternFill("solid", fgColor="FFFF00")                     # a key assumption
THIN = Side(style="thin", color="BFBFBF")
TOP = Border(top=Side(style="thin", color="000000"))
MONEY = '£#,##0;(£#,##0);"-"'
MONEY2 = '£#,##0.00;(£#,##0.00);"-"'
PCT = '0.0%;(0.0%);"-"'
UNITS = '#,##0;(#,##0);"-"'
MONTH = "mmm yyyy"


def load():
    db = sqlite3.connect(WAREHOUSE)
    sales = pd.read_sql_query(
        """SELECT d.year_month || '-01' AS month, d.year, c.segment, p.sku, p.product_name, p.category,
                  SUM(s.quantity) AS units, SUM(s.net_amount) AS net_sales, SUM(s.cost_amount) AS cost
           FROM fact_sales s JOIN dim_date d USING (date_key) JOIN dim_customer c USING (customer_key) JOIN dim_product p USING (product_key)
           GROUP BY 1, 2, 3, 4, 5, 6 ORDER BY 1, 3, 4""", db, parse_dates=["month"])
    ledger = pd.read_sql_query(
        """WITH months AS (SELECT DISTINCT year_month, year FROM dim_date WHERE year_month <= (SELECT MAX(d.year_month) FROM fact_gl g JOIN dim_date d USING (date_key))),
                actual AS (SELECT d.year_month, g.account_key, SUM(g.amount) AS amount FROM fact_gl g JOIN dim_date d USING (date_key) GROUP BY 1, 2),
                budget AS (SELECT d.year_month, b.account_key, SUM(b.budget_amount) AS amount FROM fact_budget b JOIN dim_date d USING (date_key) GROUP BY 1, 2)
           SELECT m.year_month || '-01' AS month, m.year, CAST(a.code AS INTEGER) AS code, a.account_name, a.account_type,
                  ROUND(COALESCE(x.amount, 0) * a.normal_sign, 2) AS actual, COALESCE(b.amount, 0) AS budget
           FROM months m CROSS JOIN dim_account a
           LEFT JOIN actual x ON x.year_month = m.year_month AND x.account_key = a.account_key
           LEFT JOIN budget b ON b.year_month = m.year_month AND b.account_key = a.account_key
           WHERE a.statement = 'Profit and loss' AND (x.amount IS NOT NULL OR b.amount IS NOT NULL)
           ORDER BY 1, 3""", db, parse_dates=["month"])
    products = pd.read_sql_query(
        """SELECT p.sku, p.product_name, p.category, p.product_type, p.list_price,
                  ROUND(COALESCE(SUM(CASE WHEN s.is_credit_note = 0 THEN s.cost_amount END) / NULLIF(SUM(CASE WHEN s.is_credit_note = 0 THEN s.quantity END), 0), 0), 2) AS unit_cost
           FROM dim_product p JOIN fact_sales s USING (product_key) GROUP BY 1, 2, 3, 4, 5 ORDER BY p.category, p.sku""", db)
    accounts = pd.read_sql_query("SELECT CAST(code AS INTEGER) AS code, account_name, account_type FROM dim_account WHERE statement = 'Profit and loss' ORDER BY code", db)
    db.close()
    return sales, ledger, products, accounts


def header(ws, row, labels, first_col=1):
    for i, label in enumerate(labels):
        c = ws.cell(row=row, column=first_col + i, value=label)
        c.font, c.fill = HEAD, HEAD_FILL
        # Text columns read from the left; number columns line up on the right. A blank first label is a spacer column.
        text = i == 0 or (i == 1 and labels[0] in ("", "Code"))
        c.alignment = Alignment(horizontal="left" if text else "right", vertical="center", wrap_text=True)


def data_sheet(wb, name, frame, labels, formats, widths):
    ws = wb.create_sheet(name)
    header(ws, 1, labels)
    for r, row in enumerate(frame.itertuples(index=False), start=2):
        for c, value in enumerate(row, start=1):
            cell = ws.cell(row=r, column=c, value=value.to_pydatetime() if isinstance(value, pd.Timestamp) else value)
            cell.font = PLAIN
            if formats[c - 1]:
                cell.number_format = formats[c - 1]
    for i, w in enumerate(widths, start=1):
        ws.column_dimensions[get_column_letter(i)].width = w
    for c in range(1, len(labels) + 1):
        ws.cell(row=1, column=c).alignment = Alignment(horizontal="left")
    ws.freeze_panes = "A2"
    ws.auto_filter.ref = f"A1:{get_column_letter(len(labels))}{len(frame) + 1}"
    return ws


def put(ws, ref, value, font=None, fmt=None, fill=None, align=None, border=None):
    c = ws[ref]
    c.value = value
    c.font = font or PLAIN
    if fmt: c.number_format = fmt
    if fill: c.fill = fill
    if align: c.alignment = Alignment(horizontal=align)
    if border: c.border = border
    return c


def build():
    sales, ledger, products, accounts = load()
    wb = Workbook()
    wb._named_styles["Normal"].font = Font(name=FONT, size=10)
    last_year = int(ledger.year.max())
    ns, nl, np_ = len(sales) + 1, len(ledger) + 1, len(products) + 1   # last data row on each data sheet

    # ---------------------------------------------------------------- Read me
    ws = wb.active
    ws.title = "Read me"
    put(ws, "A1", "Harbour Lane Coffee Roasters: financial model", TITLE)
    lines = [
        "A budget, lookup and scenario model for a fictional coffee roastery. All data is synthetic: it is generated by the Granary ERP demo and describes no real business.",
        "",
        "Sheets",
        "Budget vs actual      Pick a range of months. Each account's budget and actual are added up with SUMIFS, and the variance says whether it helped or hurt profit.",
        "Product lookup        Pick a product. Its details are fetched with INDEX and MATCH, and again with XLOOKUP for comparison. Its sales are added up with SUMIFS.",
        "Sales pivot           A PivotTable of sales by customer type, product and year, with a SUMIFS cross-tab beside it to check it against.",
        "Scenario              Change volume, price, material cost or overheads and see profit, margin and break-even move.",
        "Sales data, Ledger data, Products      The data everything else reads. One row per month, customer type and product; one row per month and account; one row per product.",
        "",
        "Colours",
        "Blue text on yellow      An input. Change these.",
        "Black text                   A formula on the same sheet. Do not type over these.",
        "Green text                  A formula that reads another sheet.",
        "",
        "Conventions",
        "Amounts are pounds, excluding VAT. Negative amounts are shown in brackets, and zero as a dash.",
        "Income and profit: a positive variance is better than plan. Costs: a positive variance is worse than plan.",
        "XLOOKUP needs Excel 2021 or Microsoft 365. In older versions those few cells show a name error, and nothing else depends on them.",
        "To rebuild this file from the warehouse: python analytics/excel/build_model.py",
    ]
    for i, text in enumerate(lines, start=3):
        c = ws.cell(row=i, column=1, value=text)
        c.font = BOLD if text in ("Sheets", "Colours", "Conventions") else PLAIN
    ws["A13"].font = Font(name=FONT, size=10, color="0000FF"); ws["A13"].fill = KEY
    ws["A15"].font = LINK
    ws.column_dimensions["A"].width = 150

    # ---------------------------------------------------------------- data sheets (made first so their sizes are known; placed last)
    data_sheet(wb, "Sales data", sales, ["Month", "Year", "Customer type", "SKU", "Product", "Category", "Units", "Net sales", "Cost of sales"],
               [MONTH, "0", None, None, None, None, UNITS, MONEY2, MONEY2], [11, 7, 22, 12, 36, 18, 9, 12, 13])
    data_sheet(wb, "Ledger data", ledger, ["Month", "Year", "Code", "Account", "Type", "Actual", "Budget"],
               [MONTH, "0", "0", None, None, MONEY2, MONEY2], [11, 7, 7, 34, 15, 12, 12])
    data_sheet(wb, "Products", products, ["SKU", "Product", "Category", "Type", "List price", "Unit cost"],
               [None, None, None, None, MONEY2, MONEY2], [12, 36, 18, 10, 11, 11])
    wb["Products"]["F1"].comment = Comment("Average cost of the units sold, from the ERP's moving-average costing. Zero for a service.", "Model")

    S = lambda col: f"'Sales data'!${col}$2:${col}${ns}"
    L = lambda col: f"'Ledger data'!${col}$2:${col}${nl}"
    P = lambda col: f"Products!${col}$2:${col}${np_}"

    # ---------------------------------------------------------------- Budget vs actual
    ws = wb.create_sheet("Budget vs actual", 1)
    put(ws, "B1", "Budget against actual", TITLE)
    put(ws, "B2", "Each figure adds up the Ledger data rows for one account between the two months below.", NOTE)
    put(ws, "B4", "From month"); put(ws, "C4", pd.Timestamp(last_year, 1, 1).to_pydatetime(), INPUT, MONTH, KEY, "right")
    put(ws, "B5", "To month");   put(ws, "C5", pd.Timestamp(last_year, 12, 1).to_pydatetime(), INPUT, MONTH, KEY, "right")
    put(ws, "D4", "Type the first day of a month, for example 01/01/2026.", NOTE)
    header(ws, 7, ["Code", "Account", "Budget", "Actual", "Variance", "Variance %", "Reading"])
    ws["G7"].alignment = Alignment(horizontal="left")
    ws["B7"].alignment = Alignment(horizontal="left")

    def sumifs(col, code_cell):
        return f'=SUMIFS({L(col)},{L("C")},{code_cell},{L("A")},">="&$C$4,{L("A")},"<="&$C$5)'

    row = 8
    blocks = {}
    for kind, label in [("Income", "Income"), ("Cost of sales", "Cost of sales"), ("Overheads", "Overheads")]:
        put(ws, f"B{row}", label, BOLD, fill=BAND)
        for col in "ACDEFG":
            ws[f"{col}{row}"].fill = BAND
        row += 1
        first = row
        for a in accounts[accounts.account_type == kind].itertuples():
            put(ws, f"A{row}", int(a.code), NOTE, "0", align="left")
            put(ws, f"B{row}", a.account_name)
            put(ws, f"C{row}", sumifs("G", f"$A{row}"), LINK, MONEY)
            put(ws, f"D{row}", sumifs("F", f"$A{row}"), LINK, MONEY)
            put(ws, f"E{row}", f"=D{row}-C{row}", fmt=MONEY)
            put(ws, f"F{row}", f'=IF(C{row}=0,"",E{row}/C{row})', fmt=PCT)
            good = ">" if kind == "Income" else "<"
            put(ws, f"G{row}", f'=IF(ROUND(E{row},0)=0,"On plan",IF(E{row}{good}0,"Better than plan","Worse than plan"))')
            row += 1
        blocks[kind] = (first, row - 1)
        put(ws, f"B{row}", f"Total {label.lower()}", BOLD, border=TOP)
        for col in "CDE":
            put(ws, f"{col}{row}", f"=SUM({col}{first}:{col}{row - 1})", BOLD, MONEY, border=TOP)
        put(ws, f"F{row}", f'=IF(C{row}=0,"",E{row}/C{row})', BOLD, PCT, border=TOP)
        blocks[kind + " total"] = row
        row += 1
        if kind == "Cost of sales":
            inc, cos = blocks["Income total"], blocks["Cost of sales total"]
            put(ws, f"B{row}", "Gross profit", BOLD)
            for col in "CD":
                put(ws, f"{col}{row}", f"={col}{inc}-{col}{cos}", BOLD, MONEY)
            put(ws, f"E{row}", f"=D{row}-C{row}", BOLD, MONEY)
            put(ws, f"F{row}", f'=IF(C{row}=0,"",E{row}/C{row})', BOLD, PCT)
            put(ws, f"G{row}", f'=IF(ROUND(E{row},0)=0,"On plan",IF(E{row}>0,"Better than plan","Worse than plan"))', BOLD)
            blocks["gross"] = row
            row += 1
            put(ws, f"B{row}", "Gross margin")
            for col in "CD":
                put(ws, f"{col}{row}", f'=IF({col}{inc}=0,"",{col}{row - 1}/{col}{inc})', fmt=PCT)
            row += 1
        row += 1
    gross, ovh = blocks["gross"], blocks["Overheads total"]
    put(ws, f"B{row}", "Net profit", BOLD, border=TOP)
    for col in "CD":
        put(ws, f"{col}{row}", f"={col}{gross}-{col}{ovh}", BOLD, MONEY, border=TOP)
    put(ws, f"E{row}", f"=D{row}-C{row}", BOLD, MONEY, border=TOP)
    put(ws, f"F{row}", f'=IF(C{row}=0,"",E{row}/C{row})', BOLD, PCT, border=TOP)
    put(ws, f"G{row}", f'=IF(ROUND(E{row},0)=0,"On plan",IF(E{row}>0,"Better than plan","Worse than plan"))', BOLD, border=TOP)
    net_row = row

    # Month-by-month sales for one year, feeding the chart.
    row += 3
    put(ws, f"B{row}", "Sales against budget, month by month", Font(name=FONT, size=12, bold=True))
    row += 1
    put(ws, f"B{row}", "Year"); put(ws, f"C{row}", last_year, INPUT, "0", KEY, "right")
    year_cell = f"$C${row}"
    row += 2
    months_row = row
    header(ws, row, ["", "Month"] + [""] * 12 + ["Year"])
    for m in range(1, 13):
        c = put(ws, f"{get_column_letter(2 + m)}{row}", f"=DATE({year_cell},{m},1)", HEAD, "mmm", HEAD_FILL, "right")
    put(ws, f"O{row}", "Year", HEAD, fill=HEAD_FILL, align="right")
    ws[f"B{row}"].alignment = Alignment(horizontal="left")
    sales_code = int(accounts[accounts.account_type == "Income"].code.iloc[0])
    for offset, (label, col) in enumerate([("Budget sales", "G"), ("Actual sales", "F")], start=1):
        r = row + offset
        put(ws, f"A{r}", sales_code, NOTE, "0", align="left")
        put(ws, f"B{r}", label)
        for m in range(1, 13):
            mc = get_column_letter(2 + m)
            put(ws, f"{mc}{r}", f'=SUMIFS({L(col)},{L("C")},$A{r},{L("A")},{mc}${months_row})', LINK, MONEY)
        put(ws, f"O{r}", f"=SUM(C{r}:N{r})", BOLD, MONEY)
    r = row + 3
    put(ws, f"B{r}", "Variance", border=TOP)
    for m in range(1, 14):
        mc = get_column_letter(2 + m)
        put(ws, f"{mc}{r}", f"={mc}{r - 1}-{mc}{r - 2}", BOLD if m == 13 else None, MONEY, border=TOP)
    r += 1
    put(ws, f"B{r}", "Variance %")
    for m in range(1, 14):
        mc = get_column_letter(2 + m)
        put(ws, f"{mc}{r}", f'=IF({mc}{r - 3}=0,"",{mc}{r - 1}/{mc}{r - 3})', fmt=PCT)
    chart_anchor = f"B{r + 2}"
    ws.column_dimensions["A"].width = 7
    ws.column_dimensions["B"].width = 34
    for col in "CDEFGHIJKLMNO":
        ws.column_dimensions[col].width = 12
    ws.column_dimensions["G"].width = 17
    ws.freeze_panes = "C8"
    budget_meta = {"months_row": months_row, "anchor": chart_anchor}

    # ---------------------------------------------------------------- Product lookup
    ws = wb.create_sheet("Product lookup", 2)
    put(ws, "B1", "Product lookup", TITLE)
    put(ws, "B2", "Choose a product from the list in C4. Everything below follows it.", NOTE)
    put(ws, "B4", "SKU"); put(ws, "C4", "HB-1KG", INPUT, fill=KEY, align="right")
    put(ws, "B5", "Year"); put(ws, "C5", last_year, INPUT, "0", KEY, "right")
    dv = DataValidation(type="list", formula1=f"=Products!$A$2:$A${np_}", allow_blank=False, showErrorMessage=True,
                        errorTitle="Not a product", error="Choose a SKU from the list.")
    ws.add_data_validation(dv); dv.add("C4")
    header(ws, 7, ["", "From the product list", "INDEX and MATCH", "", "XLOOKUP"], 1)
    ws["C7"].alignment = Alignment(horizontal="right"); ws["E7"].alignment = Alignment(horizontal="right")
    put(ws, "D7", "", fill=HEAD_FILL)
    put(ws, "B8", "MATCH finds which row the SKU is on. INDEX then returns the cell on that row in another column.", NOTE)
    put(ws, "B9", "Row in the product list"); put(ws, "C9", f'=MATCH($C$4,{P("A")},0)', LINK, "0")
    look = [("Product", "B", None), ("Category", "C", None), ("Type", "D", None), ("List price", "E", MONEY2), ("Unit cost", "F", MONEY2)]
    for i, (label, col, fmt) in enumerate(look, start=10):
        put(ws, f"B{i}", label)
        put(ws, f"C{i}", f"=INDEX({P(col)},$C$9)", LINK, fmt, align="right")
    put(ws, "B15", "Profit on one unit at list price"); put(ws, "C15", "=C13-C14", fmt=MONEY2)
    put(ws, "B16", "Margin at list price"); put(ws, "C16", '=IF(C13=0,"",C15/C13)', fmt=PCT)

    header(ws, 18, ["", "Sales in the chosen year", "SUMIFS"], 1)
    ws["C18"].alignment = Alignment(horizontal="right")
    put(ws, "B19", "SUMIFS adds up a column for the rows that meet every condition: here the SKU and the year.", NOTE)
    for i, (label, col, fmt) in enumerate([("Units sold", "G", UNITS), ("Net sales", "H", MONEY), ("Cost of sales", "I", MONEY)], start=20):
        put(ws, f"B{i}", label)
        put(ws, f"C{i}", f'=SUMIFS({S(col)},{S("D")},$C$4,{S("B")},$C$5)', LINK, fmt)
    put(ws, "B23", "Gross profit"); put(ws, "C23", "=C21-C22", BOLD, MONEY, border=TOP)
    put(ws, "B24", "Gross margin achieved"); put(ws, "C24", '=IF(C21=0,"",C23/C21)', fmt=PCT)
    put(ws, "B25", "Average price achieved"); put(ws, "C25", '=IF(C20=0,"",C21/C20)', fmt=MONEY2)
    put(ws, "B26", "Share of all sales that year"); put(ws, "C26", f'=IF(SUMIFS({S("H")},{S("B")},$C$5)=0,"",C21/SUMIFS({S("H")},{S("B")},$C$5))', LINK, PCT)

    header(ws, 28, ["", "By customer type", "Net sales", "Share"], 1)
    segments = sorted(sales.segment.unique())
    for i, seg in enumerate(segments, start=29):
        put(ws, f"B{i}", seg)
        put(ws, f"C{i}", f'=SUMIFS({S("H")},{S("D")},$C$4,{S("B")},$C$5,{S("C")},$B{i})', LINK, MONEY)
        put(ws, f"D{i}", f'=IF($C${29 + len(segments)}=0,"",C{i}/$C${29 + len(segments)})', fmt=PCT)
    t = 29 + len(segments)
    put(ws, f"B{t}", "Total", BOLD, border=TOP); put(ws, f"C{t}", f"=SUM(C29:C{t - 1})", BOLD, MONEY, border=TOP)
    put(ws, f"B{t + 1}", "The total must equal Net sales above.", NOTE)
    put(ws, f"C{t + 1}", f'=IF(ROUND(C{t}-C21,2)=0,"Agrees","Check")', NOTE, align="right")
    ws.column_dimensions["A"].width = 3
    ws.column_dimensions["B"].width = 42
    ws.column_dimensions["C"].width = 36
    ws.column_dimensions["D"].width = 10
    ws.column_dimensions["E"].width = 36

    # ---------------------------------------------------------------- Sales pivot (the PivotTable itself is added afterwards)
    ws = wb.create_sheet("Sales pivot", 3)
    put(ws, "A1", "Sales by customer type, product and year", TITLE)
    put(ws, "A2", "The table on the left is a PivotTable built from the Sales data sheet. Click inside it to rearrange the fields, and use PivotTable Analyze > Refresh after changing the data.", NOTE)
    put(ws, "A3", "If no PivotTable shows: select any cell in Sales data, choose Insert > PivotTable, then put Customer type and Product in Rows, Year in Columns and Net sales in Values.", NOTE)
    years = sorted(int(y) for y in sales.year.unique())
    c0 = 9   # the check table starts in column I, clear of the PivotTable
    put(ws, f"{get_column_letter(c0)}5", "The same totals with SUMIFS, to check the PivotTable against", BOLD)
    header(ws, 6, ["Customer type"] + [str(y) for y in years] + ["Total"], c0)
    for i, seg in enumerate(segments, start=7):
        put(ws, f"{get_column_letter(c0)}{i}", seg)
        for j, y in enumerate(years, start=1):
            put(ws, f"{get_column_letter(c0 + j)}{i}", f'=SUMIFS({S("H")},{S("C")},${get_column_letter(c0)}{i},{S("B")},{y})', LINK, MONEY)
        put(ws, f"{get_column_letter(c0 + len(years) + 1)}{i}", f"=SUM({get_column_letter(c0 + 1)}{i}:{get_column_letter(c0 + len(years))}{i})", BOLD, MONEY)
    t = 7 + len(segments)
    put(ws, f"{get_column_letter(c0)}{t}", "Total", BOLD, border=TOP)
    for j in range(1, len(years) + 2):
        col = get_column_letter(c0 + j)
        put(ws, f"{col}{t}", f"=SUM({col}7:{col}{t - 1})", BOLD, MONEY, border=TOP)
    ws.column_dimensions["A"].width = 26
    ws.column_dimensions["B"].width = 36
    for col in "CDEFG":
        ws.column_dimensions[col].width = 13
    ws.column_dimensions[get_column_letter(c0)].width = 24
    for j in range(1, len(years) + 2):
        ws.column_dimensions[get_column_letter(c0 + j)].width = 13

    # ---------------------------------------------------------------- Scenario
    ws = wb.create_sheet("Scenario", 4)
    put(ws, "B1", "Scenario: what happens to profit if...", TITLE)
    put(ws, "B2", "Change the four yellow cells. The base year's figures come from Ledger data; the scenario applies your changes to them.", NOTE)
    put(ws, "B4", "Base year"); put(ws, "C4", last_year, INPUT, "0", KEY, "right")
    header(ws, 6, ["", "Assumption", "Change", "What it means"], 1)
    ws["D6"].alignment = Alignment(horizontal="left")
    levers = [("Sales volume", -0.10, "Units sold. Material costs rise and fall with it."),
              ("Selling prices", 0.0, "Changes income without changing what the goods cost."),
              ("Material costs", 0.08, "Green coffee and packaging, per unit."),
              ("Overheads", 0.0, "Rent, wages, energy and other fixed costs.")]
    for i, (label, value, note) in enumerate(levers, start=7):
        put(ws, f"B{i}", label); put(ws, f"C{i}", value, INPUT, "0.0%", KEY); put(ws, f"D{i}", note, NOTE)
    ws["C7"].comment = Comment("Starting values are an example: 10% fewer units and material costs up 8%. Set all four to 0% to see the base year unchanged.", "Model")

    header(ws, 12, ["", "A year's trading", "Base year", "Scenario", "Change", "Change %"], 1)
    typ = lambda kind: f'=SUMIFS({L("F")},{L("E")},"{kind}",{L("B")},$C$4)'
    put(ws, "B13", "Sales");          put(ws, "C13", typ("Income"), LINK, MONEY);         put(ws, "D13", "=C13*(1+$C$7)*(1+$C$8)", fmt=MONEY)
    put(ws, "B14", "Cost of sales");  put(ws, "C14", typ("Cost of sales"), LINK, MONEY);  put(ws, "D14", "=C14*(1+$C$7)*(1+$C$9)", fmt=MONEY)
    put(ws, "B15", "Gross profit", BOLD, border=TOP)
    put(ws, "C15", "=C13-C14", BOLD, MONEY, border=TOP); put(ws, "D15", "=D13-D14", BOLD, MONEY, border=TOP)
    put(ws, "B16", "Gross margin");   put(ws, "C16", '=IF(C13=0,"",C15/C13)', fmt=PCT);   put(ws, "D16", '=IF(D13=0,"",D15/D13)', fmt=PCT)
    put(ws, "B17", "Overheads");      put(ws, "C17", typ("Overheads"), LINK, MONEY);      put(ws, "D17", "=C17*(1+$C$10)", fmt=MONEY)
    put(ws, "B18", "Net profit", BOLD, border=TOP)
    put(ws, "C18", "=C15-C17", BOLD, MONEY, border=TOP); put(ws, "D18", "=D15-D17", BOLD, MONEY, border=TOP)
    put(ws, "B19", "Net margin");     put(ws, "C19", '=IF(C13=0,"",C18/C13)', fmt=PCT);   put(ws, "D19", '=IF(D13=0,"",D18/D13)', fmt=PCT)
    for r in (13, 14, 15, 17, 18):
        bold = BOLD if r in (15, 18) else None
        border = TOP if r in (15, 18) else None
        put(ws, f"E{r}", f"=D{r}-C{r}", bold, MONEY, border=border)
        put(ws, f"F{r}", f'=IF(C{r}=0,"",E{r}/ABS(C{r}))', bold, PCT, border=border)
    put(ws, "B21", "Sales needed to break even"); put(ws, "C21", '=IF(C16<=0,"Never",C17/C16)', fmt=MONEY); put(ws, "D21", '=IF(D16<=0,"Never",D17/D16)', fmt=MONEY)
    put(ws, "B22", "Margin of safety");           put(ws, "C22", '=IF(ISNUMBER(C21),(C13-C21)/C13,"")', fmt=PCT); put(ws, "D22", '=IF(ISNUMBER(D21),(D13-D21)/D13,"")', fmt=PCT)
    put(ws, "E21", "Overheads divided by gross margin.", NOTE)
    put(ws, "E22", "How far sales could fall before a loss.", NOTE)

    put(ws, "B25", "Net profit for a range of volume and price changes", Font(name=FONT, size=12, bold=True))
    put(ws, "B26", "Material costs and overheads stay at the changes set above. Read across for price, down for volume.", NOTE)
    prices = [-0.05, 0.0, 0.05, 0.10]
    volumes = [-0.20, -0.10, 0.0, 0.10, 0.20]
    put(ws, "B28", "Volume change  \\  Price change", HEAD, fill=HEAD_FILL)
    for j, pchange in enumerate(prices):
        put(ws, f"{get_column_letter(3 + j)}28", pchange, Font(name=FONT, size=10, bold=True, color="FFFFFF"), '+0%;-0%;0%', HEAD_FILL, "right")
    for i, v in enumerate(volumes, start=29):
        put(ws, f"B{i}", v, BOLD, '+0%;-0%;0%', BAND, "left")
        for j in range(len(prices)):
            col = get_column_letter(3 + j)
            put(ws, f"{col}{i}", f"=$C$13*(1+$B{i})*(1+{col}$28)-$C$14*(1+$B{i})*(1+$C$9)-$C$17*(1+$C$10)", fmt=MONEY)
    put(ws, "B35", "The volume and price steps in this grid are fixed examples, not inputs. A loss shows in brackets.", NOTE)
    ws.column_dimensions["A"].width = 3
    ws.column_dimensions["B"].width = 34
    for col in "CDEF":
        ws.column_dimensions[col].width = 14

    for ws in wb.worksheets:
        ws.sheet_view.showGridLines = ws.title in ("Sales data", "Ledger data", "Products")
    wb.save(OUT)
    return budget_meta


PIVOT_MACRO = """<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE script:module PUBLIC "-//OpenOffice.org//DTD OfficeDocument 1.0//EN" "module.dtd">
<script:module xmlns:script="http://openoffice.org/2000/script" script:name="Module1" script:language="StarBasic">
    Sub AddPivot()
      Dim doc, src, dest, tables, desc, fields, f, cur
      doc = ThisComponent
      src = doc.Sheets.getByName("Sales data")
      dest = doc.Sheets.getByName("Sales pivot")
      cur = src.createCursor()
      cur.gotoEndOfUsedArea(False)
      tables = dest.getDataPilotTables()
      desc = tables.createDataPilotDescriptor()
      desc.ShowFilterButton = False
      desc.setSourceRange(src.getCellRangeByPosition(0, 0, 8, cur.RangeAddress.EndRow).getRangeAddress())
      fields = desc.getDataPilotFields()
      f = fields.getByName("Customer type")
      f.Orientation = com.sun.star.sheet.DataPilotFieldOrientation.ROW
      f = fields.getByName("Product")
      f.Orientation = com.sun.star.sheet.DataPilotFieldOrientation.ROW
      f = fields.getByName("Year")
      f.Orientation = com.sun.star.sheet.DataPilotFieldOrientation.COLUMN
      f = fields.getByName("Net sales")
      f.Orientation = com.sun.star.sheet.DataPilotFieldOrientation.DATA
      f.Function = com.sun.star.sheet.GeneralFunction.SUM
      On Error Resume Next
      Dim loc As New com.sun.star.lang.Locale
      loc.Language = "en" : loc.Country = "GB"
      f.NumberFormat = doc.getNumberFormats().addNew("#,##0", loc)
      On Error GoTo 0
      tables.insertNewByName("SalesPivot", dest.getCellRangeByName("A5").getCellAddress(), desc)
      doc.store()
      doc.close(True)
    End Sub
</script:module>"""


def add_pivot() -> bool:
    """Uses LibreOffice, if it is installed, to add a real PivotTable to the Sales pivot sheet."""
    if not shutil.which("soffice"):
        return False
    with tempfile.TemporaryDirectory(prefix="lo_profile_") as profile:
        url = Path(profile).as_uri()
        env = {**__import__("os").environ, "SAL_USE_VCLPLUGIN": "svp"}
        subprocess.run(["soffice", "--headless", "--terminate_after_init", f"-env:UserInstallation={url}"], capture_output=True, timeout=90, env=env)
        macros = Path(profile) / "user" / "basic" / "Standard"
        if not macros.exists():
            return False
        (macros / "Module1.xba").write_text(PIVOT_MACRO)
        work = Path(profile) / OUT.name
        shutil.copy(OUT, work)
        subprocess.run(["soffice", "--headless", "--norestore", f"-env:UserInstallation={url}",
                        "vnd.sun.star.script:Standard.Module1.AddPivot?language=Basic&location=application", str(work)],
                       capture_output=True, timeout=120, env=env)
        try:
            if not any(ws._pivots for ws in load_workbook(work).worksheets):
                return False
        except Exception:
            return False
        shutil.copy(work, OUT)
        return True


def finish(meta, pivot: bool):
    """Adds what LibreOffice would not keep: the chart and the XLOOKUP formulas."""
    wb = load_workbook(OUT)
    products = wb["Products"]
    last = products.max_row
    P = lambda col: f"Products!${col}$2:${col}${last}"
    ws = wb["Product lookup"]
    put(ws, "E8", "XLOOKUP does both steps in one. Excel 2021 or Microsoft 365 only.", NOTE)
    for i, col in enumerate("BCDEF", start=10):
        c = put(ws, f"E{i}", f'=_xlfn.XLOOKUP($C$4,{P("A")},{P(col)},"Not found")', LINK, MONEY2 if col in "EF" else None, align="right")
    ws = wb["Budget vs actual"]
    m = meta["months_row"]
    chart = BarChart()
    chart.type, chart.grouping = "col", "clustered"
    chart.title = "Sales against budget"
    chart.add_data(Reference(ws, min_col=2, max_col=14, min_row=m + 2, max_row=m + 2), from_rows=True, titles_from_data=True)
    chart.set_categories(Reference(ws, min_col=3, max_col=14, min_row=m))
    chart.series[0].graphicalProperties.solidFill = "1F6F54"
    line = LineChart()
    line.add_data(Reference(ws, min_col=2, max_col=14, min_row=m + 1, max_row=m + 1), from_rows=True, titles_from_data=True)
    line.series[0].graphicalProperties.line.solidFill = "15231C"
    line.series[0].graphicalProperties.line.width = 22000
    line.series[0].smooth = False
    chart += line
    chart.y_axis.numFmt = "£#,##0"
    chart.y_axis.majorGridlines = None
    chart.x_axis.delete = False
    chart.y_axis.delete = False
    chart.roundedCorners = False
    chart.legend.position = "b"
    chart.legend.overlay = False
    chart.title.overlay = False
    chart.height, chart.width = 8.5, 24
    ws.add_chart(chart, meta["anchor"])
    if not pivot:
        wb["Sales pivot"]["A2"].value = "This copy was built without LibreOffice, so the PivotTable has not been added. Follow the steps below to insert it; the SUMIFS table on the right shows what it should total."
    wb.save(OUT)


if __name__ == "__main__":
    meta = build()
    has_pivot = add_pivot()
    finish(meta, has_pivot)
    print(f"Wrote {OUT.relative_to(HERE.parent.parent)}" + ("" if has_pivot else " (no PivotTable: LibreOffice was not found or could not add it)"))
