"""
Swing universe - daily OHLCV (runs on GitHub Actions). Separate from the AI Re-rating Radar:
reads and writes only data/swing/, never data/latest or data/history.

  data/swing/prices.csv         last ~14 months, daily OHLCV (split/dividend adjusted)
  data/swing/history_6y.csv.gz  6 years, for backtests; written only when missing or with --full
  data/swing/universe.csv       sector, market cap, 60-day average dollar volume, screen result
  data/swing/meta.json          cutoff session, coverage, missing tickers

Missing data stays empty. Nothing is estimated or forward-filled.
"""
import datetime as dt
import json
import os
import sys
import time
from zoneinfo import ZoneInfo

import pandas as pd
import yfinance as yf

UNIVERSE = {
    # AI Re-rating Radar names (without BESI.AS, which is not US-listed)
    "AI Compute": "NVDA AMD AVGO MRVL TSM ARM ALAB CRDO MPWR INTC",
    "AI Memory/Storage": "MU SNDK WDC STX",
    "AI Semicap": "ASML LRCX AMAT KLAC TER AMKR FORM",
    "AI Networking/Optical": "ANET CIEN LITE COHR AAOI FN CLS MTSI APH",
    "AI Servers": "DELL SMCI HPE",
    "AI Power/Cooling": "VRT ETN GEV PWR NVT MOD HUBB STRL",
    "AI Power Gen": "CEG VST TLN BE OKLO NRG",
    "AI Neocloud/DC": "CRWV NBIS ORCL IREN CIFR APLD WULF CORZ",
    "AI Hyperscaler": "MSFT GOOGL AMZN META",
    "AI Software": "PLTR SNOW DDOG NOW MDB NET",
    # Added for sector balance
    "Financials": "JPM BAC GS MS V MA BLK SCHW AXP C WFC PGR",
    "Health Care": "LLY UNH JNJ MRK ABBV TMO ISRG AMGN VRTX BSX GILD PFE",
    "Industrials/Defense": "CAT GE HON BA LMT RTX DE UNP UBER CACI NOC AXON",
    "Consumer Discretionary": "TSLA HD MCD NKE BKNG SBUX LOW CMG TJX ABNB MELI GM",
    "Software/Cyber": "CRM ADBE PANW CRWD ZS FTNT INTU SHOP QLYS IOT TEAM WDAY",
    "Consumer Staples": "WMT COST PG KO PEP PM MDLZ TGT",
    "Energy": "XOM CVX COP SLB EOG OXY MPC CCJ",
    "Materials": "LIN FCX NEM SHW NUE ALB",
    "Utilities/Real Estate": "NEE SO DUK PLD AMT EQIX",
    "Media/Telecom": "NFLX DIS TMUS SPOT RDDT T",
    "Other Tech": "AAPL QCOM TXN CSCO",
}
BENCH = ["SPY", "QQQ"]
GROUP = {t: g for g, ts in UNIVERSE.items() for t in ts.split()}
TICKERS = list(GROUP)
OUT = "data/swing"
HIST = f"{OUT}/history_6y.csv.gz"
MIN_PRICE, MIN_DOLLAR_VOL, MIN_MCAP = 10, 100e6, 10e9
COLS = ["ticker", "date", "open", "high", "low", "close", "volume"]


def retry(fn, tries=3, wait=5):
    for i in range(tries):
        try:
            return fn()
        except Exception:
            if i == tries - 1:
                raise
            time.sleep(wait * (i + 1))


def download(period):
    raw = retry(lambda: yf.download(TICKERS + BENCH, period=period, interval="1d", auto_adjust=True,
                                    group_by="ticker", progress=False, threads=True))
    frames = []
    for t in TICKERS + BENCH:
        if t not in raw.columns.get_level_values(0):
            continue
        d = raw[t].dropna(subset=["Close"]).reset_index()
        if d.empty:
            continue
        d.columns = [c.lower() for c in d.columns]
        d["ticker"] = t
        frames.append(d[COLS])
    p = pd.concat(frames, ignore_index=True)
    p["date"] = pd.to_datetime(p["date"]).dt.date
    # Drop today's partial bar if the US session is not finished yet
    now = dt.datetime.now(ZoneInfo("America/New_York"))
    if (now.hour, now.minute) < (16, 15):
        p = p[p.date < now.date()]
    p[["open", "high", "low", "close"]] = p[["open", "high", "low", "close"]].round(4)
    return p


os.makedirs(OUT, exist_ok=True)
full = "--full" in sys.argv or not os.path.exists(HIST)
prices = download("6y" if full else "15mo")
cutoff = prices.loc[prices.ticker == "SPY", "date"].max()
last = prices.groupby("ticker").date.max()
missing = [t for t in TICKERS if last.get(t) != cutoff]

rows = []
for t in TICKERS:
    d = prices[prices.ticker == t]
    try:
        cap = float(retry(lambda: yf.Ticker(t).fast_info["marketCap"], tries=2, wait=2))
    except Exception:
        cap = None
    close = float(d.close.iloc[-1]) if len(d) else None
    dvol = float((d.close * d.volume).tail(60).mean()) if len(d) else None
    known = None not in (cap, close, dvol)
    rows.append({"ticker": t, "group": GROUP[t], "close": close, "market_cap": cap, "avg_dollar_vol_60d": dvol,
                 "first_date": d.date.min() if len(d) else None, "sessions": len(d),
                 "passes_screen": (close >= MIN_PRICE and dvol >= MIN_DOLLAR_VOL and cap >= MIN_MCAP) if known else None})
    time.sleep(0.2)

coverage = round(1 - len(missing) / len(TICKERS), 3)
meta = {"cutoff": str(cutoff), "run_utc": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "universe": len(TICKERS), "price_coverage": coverage, "price_missing": missing,
        "history_rewritten": full, "yfinance": yf.__version__}
print(json.dumps(meta, indent=2))
if coverage < 0.8:
    sys.exit("coverage too low, keeping the previous files")

if full:
    prices.to_csv(HIST, index=False)
start = (pd.Timestamp(cutoff) - pd.DateOffset(months=14)).date()
prices[prices.date > start].to_csv(f"{OUT}/prices.csv", index=False)
pd.DataFrame(rows).to_csv(f"{OUT}/universe.csv", index=False)
with open(f"{OUT}/meta.json", "w") as f:
    json.dump(meta, f, indent=2)
