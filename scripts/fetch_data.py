"""
AI Re-rating Radar — daily data pipeline (runs on GitHub Actions).

Outputs (data/):
  latest/technicals.csv   one row per ticker, all metrics as of the SAME cutoff session
  latest/eps_trend.csv    Yahoo EPS Trend (current / 7d / 30d / 60d / 90d ago) per period
  latest/eps_revisions.csv  up/down revision counts (7d / 30d) per period
  latest/prices.csv       1y daily OHLCV, long format (ticker,date,open,high,low,close,volume)
  latest/fiscal.csv       fiscal-year ends (FY-rollover checks), forward/trailing P/E, forward EPS, target, short %
  latest/meta.json        cutoff date, run time, coverage, failed tickers
  history/<cutoff>/...    dated copy of eps_trend + technicals (weekly comparisons, FY-rollover checks)

Rules: missing data stays empty (N/A). Nothing is estimated or forward-filled.
"""
import json, os, sys, time, datetime as dt
import numpy as np
import pandas as pd
import yfinance as yf

UNIVERSE = {
    "Compute": "NVDA AMD AVGO MRVL TSM ARM ALAB CRDO MPWR INTC",
    "Memory/Storage": "MU SNDK WDC STX",
    "Semicap": "ASML LRCX AMAT KLAC TER AMKR BESI.AS FORM",
    "Networking/Optical": "ANET CIEN LITE COHR AAOI FN CLS MTSI APH",
    "Servers": "DELL SMCI HPE",
    "Power/Cooling": "VRT ETN GEV PWR NVT MOD HUBB STRL",
    "Power Gen": "CEG VST TLN BE OKLO NRG",
    "Neocloud/DC": "CRWV NBIS ORCL IREN CIFR APLD WULF CORZ",
    "Hyperscaler": "MSFT GOOGL AMZN META",
    "Software": "PLTR SNOW DDOG NOW MDB NET",
}
BENCH = ["QQQ", "SMH", "SPY"]
GROUP = {t: g for g, ts in UNIVERSE.items() for t in ts.split()}
TICKERS = list(GROUP)
OUT = "data/latest"
os.makedirs(OUT, exist_ok=True)


def retry(fn, tries=3, wait=5):
    for i in range(tries):
        try:
            return fn()
        except Exception as e:  # noqa
            if i == tries - 1:
                raise
            time.sleep(wait * (i + 1))


# ---------------- 1) Prices (batch download, 1y + buffer) ----------------
raw = retry(lambda: yf.download(TICKERS + BENCH, period="15mo", interval="1d",
                                auto_adjust=True, group_by="ticker", progress=False, threads=True))
frames = []
for t in TICKERS + BENCH:
    try:
        d = raw[t].dropna(how="all").reset_index()
    except KeyError:
        continue
    if d.empty:
        continue
    d.columns = [c.lower() for c in d.columns]
    d["ticker"] = t
    frames.append(d[["ticker", "date", "open", "high", "low", "close", "volume"]])
prices = pd.concat(frames, ignore_index=True)
prices["date"] = pd.to_datetime(prices["date"]).dt.date

# Cutoff = latest COMPLETED US session. If the job runs while the US market is open
# (manual/push runs), today's partial bar is dropped so every metric uses a finished session.
from zoneinfo import ZoneInfo
now_et = dt.datetime.now(ZoneInfo("America/New_York"))
cutoff = prices.loc[prices.ticker == "QQQ", "date"].max()
if cutoff == now_et.date() and (now_et.hour, now_et.minute) < (16, 15):
    prices = prices[prices.date < cutoff]
    cutoff = prices.loc[prices.ticker == "QQQ", "date"].max()


# ---------------- 2) Technicals at the SAME cutoff ----------------
def rsi14(close: pd.Series) -> float:
    d = close.diff()
    up, dn = d.clip(lower=0), -d.clip(upper=0)
    au = up.ewm(alpha=1 / 14, adjust=False).mean()
    ad = dn.ewm(alpha=1 / 14, adjust=False).mean()
    rs = au / ad
    return float((100 - 100 / (1 + rs)).iloc[-1])


def ret(s: pd.Series, n: int) -> float:
    return float(s.iloc[-1] / s.iloc[-1 - n] - 1) if len(s) > n else np.nan


bench_close = {b: prices[prices.ticker == b].set_index("date")["close"] for b in BENCH}
rows, failed = [], []
for t in TICKERS:
    s = prices[(prices.ticker == t) & (prices.date <= cutoff)].dropna(subset=["close"]).set_index("date")
    if s.empty or s.index.max() != cutoff:
        failed.append(t)  # no bar for the cutoff session -> N/A (never forward-filled)
        rows.append({"ticker": t, "group": GROUP[t], "cutoff": cutoff})
        continue
    c, v = s["close"], s["volume"]
    last1y = s[s.index > (pd.Timestamp(cutoff) - pd.DateOffset(years=1)).date()]
    last6m = s[s.index > (pd.Timestamp(cutoff) - pd.DateOffset(months=6)).date()]
    q = bench_close["QQQ"].reindex(c.index)
    smh = bench_close["SMH"].reindex(c.index)
    chg = c.diff()
    up_vol20 = v.where(chg > 0, 0).tail(20).sum()
    dn_vol20 = v.where(chg < 0, 0).tail(20).sum()
    rows.append({
        "ticker": t, "group": GROUP[t], "cutoff": cutoff,
        "close": float(c.iloc[-1]),
        "high_52w": float(last1y["high"].max()), "low_52w": float(last1y["low"].min()),
        "high_6m_close": float(last6m["close"].max()),
        "dd_52w": float(c.iloc[-1] / last1y["high"].max() - 1),
        "dd_6m_close": float(c.iloc[-1] / last6m["close"].max() - 1),
        "off_low_52w": float(c.iloc[-1] / last1y["low"].min() - 1),
        "ma20": float(c.tail(20).mean()), "ma50": float(c.tail(50).mean()) if len(c) >= 50 else np.nan,
        "ma200": float(c.tail(200).mean()) if len(c) >= 200 else np.nan,
        "rsi14": rsi14(c) if len(c) > 30 else np.nan,
        "ret_5d": ret(c, 5), "ret_20d": ret(c, 20), "ret_60d": ret(c, 60),
        "rs_qqq_20d": ret(c, 20) - ret(q, 20), "rs_qqq_60d": ret(c, 60) - ret(q, 60),
        "rs_smh_20d": ret(c, 20) - ret(smh, 20), "rs_smh_60d": ret(c, 60) - ret(smh, 60),
        "vol_ratio_20d": float(v.iloc[-1] / v.tail(21).iloc[:-1].mean()) if len(v) > 21 else np.nan,
        "updown_vol_20d": float(up_vol20 / dn_vol20) if dn_vol20 > 0 else np.nan,
        "last_bar_date": s.index.max(),
    })
tech = pd.DataFrame(rows)

# ---------------- 3) EPS trend + revisions (Yahoo consensus) ----------------
trend_rows, rev_rows, eps_failed = [], [], []
for t in TICKERS:
    tk = yf.Ticker(t)
    try:
        et = retry(lambda: tk.eps_trend, tries=2)
        if et is None or len(et) == 0:
            raise ValueError("empty")
        et = et.reset_index().rename(columns={"index": "period"})
        et.insert(0, "ticker", t)
        # keep the fiscal period end dates so FY roll-overs are detectable downstream
        try:
            ee = tk.earnings_estimate
            if ee is not None and "endDate" in getattr(ee, "columns", []):
                et = et.merge(ee[["endDate"]].reset_index().rename(columns={"index": "period"}), on="period", how="left")
        except Exception:
            pass
        trend_rows.append(et)
    except Exception:
        eps_failed.append(t)
    try:
        er = retry(lambda: tk.eps_revisions, tries=2)
        if er is not None and len(er):
            er = er.reset_index().rename(columns={"index": "period"})
            er.insert(0, "ticker", t)
            rev_rows.append(er)
    except Exception:
        pass
    time.sleep(0.6)  # be polite to Yahoo

# Fiscal calendar per ticker (for FY-rollover detection downstream)
fis_rows = []
for t in TICKERS:
    try:
        inf = retry(lambda: yf.Ticker(t).info, tries=2)
        conv = lambda x: str(dt.datetime.fromtimestamp(x, dt.timezone.utc).date()) if isinstance(x, (int, float)) else None
        fis_rows.append({"ticker": t, "lastFiscalYearEnd": conv(inf.get("lastFiscalYearEnd")),
                         "nextFiscalYearEnd": conv(inf.get("nextFiscalYearEnd")),
                         "mostRecentQuarter": conv(inf.get("mostRecentQuarter")),
                         "forwardPE": inf.get("forwardPE"), "trailingPE": inf.get("trailingPE"),
                         "forwardEps": inf.get("forwardEps"), "targetMeanPrice": inf.get("targetMeanPrice"),
                         "shortPercentOfFloat": inf.get("shortPercentOfFloat"),
                         "recommendationKey": inf.get("recommendationKey")})
    except Exception:
        fis_rows.append({"ticker": t})
    time.sleep(0.4)
fiscal = pd.DataFrame(fis_rows)

eps_trend = pd.concat(trend_rows, ignore_index=True) if trend_rows else pd.DataFrame()
eps_rev = pd.concat(rev_rows, ignore_index=True) if rev_rows else pd.DataFrame()
for df_ in (eps_trend, eps_rev):
    if len(df_):
        df_["cutoff"] = cutoff

# ---------------- 4) Write ----------------
prices[prices.date > (pd.Timestamp(cutoff) - pd.DateOffset(months=15)).date()].to_csv(f"{OUT}/prices.csv", index=False)
tech.to_csv(f"{OUT}/technicals.csv", index=False)
eps_trend.to_csv(f"{OUT}/eps_trend.csv", index=False)
eps_rev.to_csv(f"{OUT}/eps_revisions.csv", index=False)
fiscal.to_csv(f"{OUT}/fiscal.csv", index=False)

meta = {
    "cutoff": str(cutoff),
    "run_utc": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
    "universe": len(TICKERS),
    "price_coverage": round(1 - len(failed) / len(TICKERS), 3),
    "eps_coverage": round(1 - len(eps_failed) / len(TICKERS), 3),
    "price_missing": failed,
    "eps_missing": eps_failed,
    "yfinance": yf.__version__,
}
json.dump(meta, open(f"{OUT}/meta.json", "w"), indent=2)

hist = f"data/history/{cutoff}"
os.makedirs(hist, exist_ok=True)
tech.to_csv(f"{hist}/technicals.csv", index=False)
eps_trend.to_csv(f"{hist}/eps_trend.csv", index=False)
eps_rev.to_csv(f"{hist}/eps_revisions.csv", index=False)
fiscal.to_csv(f"{hist}/fiscal.csv", index=False)

print(json.dumps(meta, indent=2))
# Fail the job (so GitHub emails you) only if the pipeline is mostly broken
if meta["price_coverage"] < 0.5:
    sys.exit(1)
