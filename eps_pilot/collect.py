"""Personal research pilot; no trading, no Google Sheets writes."""
import csv
import json
import math
import os
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

SYMBOLS = ("NVDA", "CRDO", "MU", "VRT", "CRWV")
PERIODS = ("0y", "+1y")
FIELDS = ("current", "7daysAgo", "30daysAgo", "60daysAgo", "90daysAgo")

def num(value):
    try:
        value = float(value)
        return value if math.isfinite(value) else None
    except (ValueError, TypeError):
        return None

def revision(current, old):
    # Ordinary EPS growth is undefined for non-positive EPS.
    if current is None or old is None or current <= 0 or old <= 0:
        return None
    return current / old - 1

def row_at(frame, period):
    if frame is None or frame.empty or period not in frame.index:
        return {}
    return frame.loc[period].to_dict()

def label(value):
    if value is None or str(value).lower() in ("nan", "none", "<na>"):
        return ""
    return str(value)

def build_row(symbol, period, trend, estimate, fiscal, timestamp):
    values = {k: num(trend.get(k)) for k in FIELDS}
    current = values["current"]
    avg = num(estimate.get("avg"))
    count = num(estimate.get("numberOfAnalysts"))
    currency = label(trend.get("currency"))
    methodology = label(trend.get("methodology"))
    same = (
        current is not None and avg is not None
        and math.isclose(current, avg, rel_tol=0.005, abs_tol=0.01)
        and bool(currency) and currency == label(estimate.get("currency"))
        and bool(methodology) and methodology == label(estimate.get("methodology"))
        and count is not None and count > 0
    )
    complete = all(v is not None for v in values.values())
    status = "CANDIDATE" if complete and same else "INCOMPLETE_OR_MISMATCH"
    if complete and same and any(v <= 0 for v in values.values()):
        status = "CANDIDATE_NONPOSITIVE_EPS"
    return {
        "observed_at_utc": timestamp, "ticker": symbol, "provider_period": period,
        "fiscal_year_end_verified": "", "fiscal_year_end_status": "UNVERIFIED",
        "last_fiscal_end_hint": fiscal.get("lastFiscalYearEnd", ""),
        "next_fiscal_end_hint": fiscal.get("nextFiscalYearEnd", ""),
        **values, "analyst_count": count, "estimate_avg": avg,
        "currency": currency, "methodology": methodology,
        "revision_30d_candidate": revision(current, values["30daysAgo"]),
        "revision_90d_candidate": revision(current, values["90daysAgo"]),
        "access_status": status, "score_eligible": "NO",
        "source": f"https://finance.yahoo.com/quote/{symbol}/analysis/",
    }

def self_test():
    assert revision(12, 10) is not None and math.isclose(revision(12, 10), .2)
    assert revision(-2, -4) is None and revision(3, 0) is None
    assert num("NaN") is None and num(float("inf")) is None
    t = dict.fromkeys(FIELDS, 10)
    t.update(currency="USD", methodology="normalized")
    e = dict(avg=10, numberOfAnalysts=12, currency="USD", methodology="normalized")
    row = build_row("TEST", "+1y", t, e, {}, "TEST")
    assert row["access_status"] == "CANDIDATE" and row["score_eligible"] == "NO"
    assert build_row("TEST", "+1y", t, dict(e, avg=20), {}, "TEST")["access_status"] != "CANDIDATE"
    assert build_row("TEST", "+1y", {}, {}, {}, "TEST")["access_status"] == "INCOMPLETE_OR_MISMATCH"
    print("Offline tests passed.")

def run():
    import yfinance as yf
    output = Path("eps_pilot/output")
    output.mkdir(parents=True, exist_ok=True)
    records, errors = [], []
    for symbol in SYMBOLS:
        timestamp = datetime.now(timezone.utc).isoformat(timespec="seconds")
        ticker = yf.Ticker(symbol)
        try:
            trend = ticker.get_eps_trend()
            estimate = ticker.get_earnings_estimate()
        except Exception as exc:
            errors.append({"ticker": symbol, "error": type(exc).__name__, "message": str(exc)[:300]})
            trend, estimate = None, None
        fiscal = {}
        try:
            info = ticker.get_info()
            for key in ("lastFiscalYearEnd", "nextFiscalYearEnd"):
                ts = num(info.get(key))
                if ts is not None:
                    fiscal[key] = datetime.fromtimestamp(ts, timezone.utc).date().isoformat()
        except Exception as exc:
            errors.append({"ticker": symbol, "error": "FISCAL_HINT_UNAVAILABLE", "message": str(exc)[:300]})
        for period in PERIODS:
            records.append(build_row(symbol, period, row_at(trend, period), row_at(estimate, period), fiscal, timestamp))
        time.sleep(2)
    with (output / "eps_candidates.csv").open("w", newline="", encoding="utf-8") as file:
        writer = csv.DictWriter(file, fieldnames=list(records[0]))
        writer.writeheader()
        writer.writerows(records)
    ready = [r for r in records if r["access_status"].startswith("CANDIDATE")]
    result = {"yfinance_version": yf.__version__, "expected_rows": 10,
              "candidate_rows": len(ready), "candidate_tickers": sorted({r["ticker"] for r in ready}),
              "verified_fiscal_period_rows": 0, "score_eligible_rows": 0,
              "statuses": [{"ticker": r["ticker"], "period": r["provider_period"], "status": r["access_status"]} for r in records],
              "errors": errors}
    (output / "status.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
    summary = f"EPS access candidates: {len(ready)}/10; fiscal periods verified: 0/10; score eligible: 0/10."
    print(summary)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as f:
            f.write(summary + "\n\nDownload the private artifact for detailed validation.\n")
    return 0 if len(ready) == 10 else 2

if __name__ == "__main__":
    if "--self-test" in sys.argv:
        self_test()
    else:
        sys.exit(run())
