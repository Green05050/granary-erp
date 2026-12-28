"""Demand forecasting for Harbour Lane Coffee Roasters (synthetic data from the Granary demo company).

    python analytics/forecasting/forecast.py

For each finished product, and for the business as a whole, this script

  1. builds a weekly demand series from the warehouse,
  2. tests seven forecasting methods by rolling-origin validation,
  3. picks the method with the lowest error for that series,
  4. forecasts the next 12 weeks with it, and
  5. writes the scores, the forecasts and two charts to results/.

Rolling-origin validation is the honest way to test a forecast. Stand at a week in the past, forecast
the next four weeks using only what was known then, and compare with what happened. Move forward four
weeks and do it again. A method is only as good as its average miss over all of those attempts.
"""
from __future__ import annotations

import sqlite3
import warnings
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from statsmodels.tsa.arima.model import ARIMA
from statsmodels.tsa.holtwinters import ExponentialSmoothing, SimpleExpSmoothing

warnings.filterwarnings("ignore")  # statsmodels warns on every awkward fit; failures are handled below

HERE = Path(__file__).parent
WAREHOUSE = HERE.parent / "data" / "warehouse.sqlite"
RESULTS = HERE / "results"

SEASON = 52          # weeks in a year
HORIZON = 4          # forecast this many weeks ahead at each test
STEP = 4             # move the origin forward this many weeks between tests
FIRST_ORIGIN = 108   # two full years of history before the first test, so seasonal methods can be fitted
FUTURE = 12          # weeks to forecast beyond the end of the data


# ---------------------------------------------------------------- data

def load_series() -> pd.DataFrame:
    """Weekly demand: one column per finished product (units) plus net sales for the whole business (pounds)."""
    db = sqlite3.connect(WAREHOUSE)
    sales = pd.read_sql_query(
        """SELECT d.week_start, p.sku, p.product_type, s.quantity, s.net_amount
           FROM fact_sales s
           JOIN dim_date d ON d.date_key = s.date_key
           JOIN dim_product p ON p.product_key = s.product_key""",
        db, parse_dates=["week_start"])
    db.close()
    weeks = pd.date_range(sales.week_start.min(), sales.week_start.max(), freq="W-MON")
    made = sales[sales.product_type == "Made"]
    units = made.pivot_table(index="week_start", columns="sku", values="quantity", aggfunc="sum")
    frame = units.reindex(weeks).fillna(0.0)                      # a week with no sales is a zero, not a gap
    frame["ALL (net sales, £)"] = sales.groupby("week_start").net_amount.sum().reindex(weeks).fillna(0.0)
    # Drop the launch weeks before the first sale and the last week if it is incomplete.
    first = frame.index[(frame.sum(axis=1) > 0).argmax()]
    return frame.loc[first:].iloc[:-1]


# ---------------------------------------------------------------- methods
# Each takes the history as a numpy array and returns a forecast for the next `h` weeks.

def naive(y: np.ndarray, h: int) -> np.ndarray:
    """Next week will be the same as last week."""
    return np.repeat(y[-1], h)


def seasonal_naive(y: np.ndarray, h: int) -> np.ndarray:
    """Each week will be the same as that week a year ago."""
    return np.array([y[len(y) - SEASON + (i % SEASON)] for i in range(h)])


def moving_average(y: np.ndarray, h: int, window: int = 8) -> np.ndarray:
    """The average of the last eight weeks."""
    return np.repeat(y[-window:].mean(), h)


def exponential_smoothing(y: np.ndarray, h: int) -> np.ndarray:
    """A weighted average in which recent weeks count for more. The weight is fitted to the data."""
    return SimpleExpSmoothing(y, initialization_method="estimated").fit().forecast(h)


def holt(y: np.ndarray, h: int) -> np.ndarray:
    """Exponential smoothing with a trend. The trend is damped so it flattens out, not runs away."""
    return ExponentialSmoothing(y, trend="add", damped_trend=True, initialization_method="estimated").fit().forecast(h)


def holt_winters(y: np.ndarray, h: int) -> np.ndarray:
    """Holt's method plus a repeating yearly pattern: level, trend and season."""
    model = ExponentialSmoothing(y, trend="add", damped_trend=True, seasonal="add", seasonal_periods=SEASON, initialization_method="estimated")
    return model.fit().forecast(h)


ARIMA_ORDERS = [(0, 1, 1), (1, 1, 0), (1, 1, 1), (2, 1, 1), (1, 0, 0), (1, 0, 1), (2, 0, 1)]
_chosen_order: dict[int, tuple[int, int, int]] = {}


def arima(y: np.ndarray, h: int, key: int = 0) -> np.ndarray:
    """ARIMA: forecasts from the series' own recent values and recent errors.

    The order (p, d, q) is chosen once per series, on the first training window, by the lowest AIC.
    After that only the coefficients are refitted, which is what would happen in routine use.
    """
    if key not in _chosen_order:
        best, best_aic = ARIMA_ORDERS[0], np.inf
        for order in ARIMA_ORDERS:
            try:
                aic = ARIMA(y, order=order).fit().aic
            except Exception:
                continue
            if aic < best_aic:
                best, best_aic = order, aic
        _chosen_order[key] = best
    return ARIMA(y, order=_chosen_order[key]).fit().forecast(h)


METHODS = {
    "Naive": naive,
    "Seasonal naive": seasonal_naive,
    "Moving average (8 weeks)": moving_average,
    "Exponential smoothing": exponential_smoothing,
    "Holt (damped trend)": holt,
    "Holt-Winters": holt_winters,
    "ARIMA": arima,
}


def run(name: str, y: np.ndarray, h: int, key: int) -> np.ndarray:
    """Runs one method. Demand cannot be negative, and a method that fails to fit falls back to the naive forecast."""
    try:
        f = arima(y, h, key) if name == "ARIMA" else METHODS[name](y, h)
        f = np.asarray(f, dtype=float)
        if not np.all(np.isfinite(f)):
            raise ValueError("not finite")
    except Exception:
        f = naive(y, h)
    return np.clip(f, 0, None)


# ---------------------------------------------------------------- validation

def validate(y: np.ndarray, key: int) -> pd.DataFrame:
    """Rolling-origin test of every method on one series. Returns one row per method."""
    origins = range(FIRST_ORIGIN, len(y) - HORIZON + 1, STEP)
    errors: dict[str, list[np.ndarray]] = {m: [] for m in METHODS}
    for origin in origins:
        train, actual = y[:origin], y[origin:origin + HORIZON]
        for m in METHODS:
            errors[m].append(run(m, train, HORIZON, key) - actual)
    # MASE compares each method with the naive forecast's one-week-ahead error over the same history.
    # Below 1 means better than guessing "same as last week".
    scale = np.abs(np.diff(y[:FIRST_ORIGIN])).mean()
    rows = []
    for m, errs in errors.items():
        e = np.concatenate(errs)
        rows.append({
            "method": m,
            "mae": np.abs(e).mean(),
            "rmse": np.sqrt((e ** 2).mean()),
            "mase": np.abs(e).mean() / scale if scale else np.nan,
            "bias": e.mean(),            # above zero: forecasts too high on average
            "tests": len(errs),
        })
    return pd.DataFrame(rows).sort_values("mae").reset_index(drop=True)


# ---------------------------------------------------------------- output

INK, GREEN, PALE, SAND = "#15231c", "#1f6f54", "#9cc4b1", "#c9b27a"


def chart_forecasts(data: pd.DataFrame, forecasts: pd.DataFrame, best: dict[str, str]) -> None:
    columns = list(data.columns)
    fig, axes = plt.subplots(len(columns), 1, figsize=(9, 2.3 * len(columns)), sharex=True)
    for ax, column in zip(axes, columns):
        history = data[column]
        f = forecasts[forecasts.series == column]
        ax.plot(history.index, history.values, color=PALE, linewidth=1)
        ax.plot(history.index, history.rolling(8, min_periods=1).mean(), color=INK, linewidth=1.2)
        ax.fill_between(f.week_start, f.low, f.high, color=GREEN, alpha=0.15, linewidth=0)
        ax.plot(f.week_start, f.forecast, color=GREEN, linewidth=2)
        ax.set_title(f"{column}: {best[column]}", loc="left", fontsize=10, color=INK)
        ax.spines[["top", "right"]].set_visible(False)
        ax.tick_params(labelsize=8, colors=INK)
        ax.set_ylim(bottom=0)
    axes[0].legend(["Weekly demand", "8-week average", "Typical miss either side", "Forecast"], fontsize=8, frameon=False, ncol=4, loc="upper left", bbox_to_anchor=(0, 1.55))
    fig.tight_layout()
    fig.savefig(RESULTS / "forecasts.png", dpi=130)
    plt.close(fig)


def chart_accuracy(scores: pd.DataFrame) -> None:
    table = scores.pivot(index="method", columns="series", values="mase")
    order = table.mean(axis=1).sort_values().index
    fig, ax = plt.subplots(figsize=(9, 3.6))
    means = table.loc[order].mean(axis=1)
    bars = ax.barh(order[::-1], means[::-1], color=[GREEN if m == order[0] else PALE for m in order[::-1]])
    ax.axvline(1, color=INK, linewidth=1)
    ax.text(0.99, len(order) - 0.45, "the naive forecast, one week ahead", fontsize=8, color=INK, va="bottom", ha="right")
    for bar, value in zip(bars, means[::-1]):
        ax.text(value + 0.01, bar.get_y() + bar.get_height() / 2, f"{value:.2f}", va="center", fontsize=9, color=INK)
    ax.set_xlabel("Average scaled error across all series (MASE). Lower is better.", fontsize=9)
    ax.spines[["top", "right"]].set_visible(False)
    ax.tick_params(labelsize=9, colors=INK)
    fig.tight_layout()
    fig.savefig(RESULTS / "accuracy.png", dpi=130)
    plt.close(fig)


def main() -> None:
    RESULTS.mkdir(exist_ok=True)
    data = load_series()
    print(f"{len(data)} weeks from {data.index[0].date()} to {data.index[-1].date()}, {len(data.columns)} series\n")

    all_scores, all_forecasts, best = [], [], {}
    for key, column in enumerate(data.columns):
        y = data[column].to_numpy()
        scores = validate(y, key)
        scores.insert(0, "series", column)
        all_scores.append(scores)
        winner = scores.iloc[0]
        best[column] = winner.method
        print(f"{column:<22} best: {winner.method:<26} MAE {winner.mae:8.1f}   MASE {winner.mase:.2f}   naive MAE {scores[scores.method == 'Naive'].mae.iloc[0]:8.1f}")

        # Forecast the future with the winner, refitted on everything. The band is plus or minus
        # the winner's typical miss in testing (RMSE): simple, and honest about how wrong it has been.
        f = run(winner.method, y, FUTURE, key)
        weeks = pd.date_range(data.index[-1] + pd.Timedelta(weeks=1), periods=FUTURE, freq="W-MON")
        all_forecasts.append(pd.DataFrame({
            "series": column, "week_start": weeks, "method": winner.method, "forecast": f.round(1),
            "low": np.clip(f - winner.rmse, 0, None).round(1), "high": (f + winner.rmse).round(1),
        }))

    scores = pd.concat(all_scores, ignore_index=True)
    forecasts = pd.concat(all_forecasts, ignore_index=True)
    scores.round(3).to_csv(RESULTS / "accuracy.csv", index=False)
    forecasts.to_csv(RESULTS / "forecasts.csv", index=False)
    chart_forecasts(data, forecasts, best)
    chart_accuracy(scores)

    print("\nAverage scaled error by method (MASE, lower is better):")
    print(scores.groupby("method").mase.mean().sort_values().round(2).to_string())
    print(f"\nWrote accuracy.csv, forecasts.csv, forecasts.png and accuracy.png to {RESULTS.relative_to(HERE.parent.parent)}/")


if __name__ == "__main__":
    main()
