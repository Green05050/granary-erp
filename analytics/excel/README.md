# Excel financial model

**The business problem.** The owner of Harbour Lane Coffee Roasters wants three things on one
screen without learning a new tool: is the business on budget, how is each product doing, and what
happens to profit if sales fall or coffee gets dearer.

**The solution.** One workbook,
[`harbour-lane-financial-model.xlsx`](harbour-lane-financial-model.xlsx), in which every figure is a
live formula over three data sheets. Change a yellow cell and everything that depends on it
recalculates.

All data is synthetic. It comes from the Granary demo company through the reporting model in
[`../sql/`](../sql/).

## The sheets

| Sheet | What it does | Excel skill it shows |
|---|---|---|
| Budget vs actual | Pick a range of months. Budget, actual and variance for every account, and whether each variance helped or hurt profit. A chart of sales against budget by month | `SUMIFS` with date conditions |
| Product lookup | Pick a product from a list. Its details, its sales for a year, and the split by customer type | `INDEX` and `MATCH`, `XLOOKUP`, data validation |
| Sales pivot | Sales by customer type, product and year, with a `SUMIFS` cross-tab beside it to check against | PivotTable |
| Scenario | Change volume, price, material cost or overheads. Profit, margin, break-even and a grid of outcomes | Financial modelling with separate assumptions |
| Sales data, Ledger data, Products | The data: one row per month, customer type and product; one per month and account; one per product | |

```mermaid
flowchart LR
  W[(warehouse.sqlite)] -->|build_model.py| D[Sales data, Ledger data, Products]
  D -->|SUMIFS| B[Budget vs actual]
  D -->|INDEX, MATCH, XLOOKUP, SUMIFS| L[Product lookup]
  D -->|PivotTable| P[Sales pivot]
  D -->|SUMIFS| S[Scenario]
  I[Yellow input cells] --> B & L & S
```

## How it is laid out

The workbook follows the usual conventions for a financial model, so someone else can audit it.

- **Blue text on yellow** is an input. These are the only cells meant to be changed.
- **Black text** is a formula on the same sheet. **Green text** is a formula that reads another sheet.
- No number is typed into a formula. Every assumption sits in its own labelled cell.
- Amounts are pounds excluding VAT. Negatives are in brackets and zero is a dash.

## Check it against the ERP

With the range set to January to December 2026, the Budget vs actual sheet shows sales of
£118,701 against a budget of £113,650, and a net profit of £11,628. Those are the same figures the
SQL answers give (questions 14 and 15), because all three read the same ledger.

## Two things to know

- **`XLOOKUP` needs Excel 2021 or Microsoft 365.** The five `XLOOKUP` cells sit beside the same
  lookups done with `INDEX` and `MATCH`. They were not calculated when the file was built, because
  the tool that checked the formulas does not have that function; Excel fills them in on opening.
  Nothing else depends on them.
- **The PivotTable was created by LibreOffice**, not by Excel, and the file has not been opened in
  Excel itself. If Excel reports a problem with the PivotTable, delete it and insert a new one: the
  steps are on the sheet, and the `SUMIFS` table beside it shows what the totals should be.

## Rebuild it

```bash
pip install pandas openpyxl
python analytics/excel/build_model.py
```
