"""Expanded read-only EPS research test; no scoring, no Sheets writes."""
import csv
import json
import os
import sys
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from collect import build_row, num, row_at, self_test as pilot_self_test

GROUPS = {
    "Compute & Semiconductor": "NVDA AVGO AMD TSM ARM ASML",
    "Memory & Equipment": "MU SNDK LRCX AMAT KLAC BESI",
    "Networking & Optical": "ANET CRDO AAOI LITE FN ALAB APH",
    "Data Center Infrastructure": "VRT CLS DELL SMCI ETN NVT",
    "Power & Energy": "GEV CEG VST PWR LEU BE",
    "Neocloud & High Beta": "CRWV NBIS IREN APLD TEM",
    "Hyperscalers": "MSFT AMZN GOOGL META",
}
UNIVERSE = [(s, g) for g, symbols in GROUPS.items() for s in symbols.split()]
ALIASES = {"BESI": "BESI.AS"}
PERIODS = ("0y", "+1y")

def fiscal_flags(row):
    try:
        today = datetime.fromisoformat(row["observed_at_utc"]).date()
        last = date.fromisoformat(row["last_fiscal_end_hint"])
        nxt = date.fromisoformat(row["next_fiscal_end_hint"])
        if not (last <= today < nxt and 350 <= (nxt-last).days <= 380):
            raise ValueError("inconsistent fiscal hints")
        row["candidate_fiscal_year_end"] = nxt.isoformat() if row["provider_period"] == "0y" else ""
        row["candidate_fiscal_year_label"] = str(nxt.year if row["provider_period"] == "0y" else nxt.year + 1)
        for days in (30, 90):
            row[f"fiscal_rollover_{days}d"] = "REVIEW" if today-timedelta(days=days) <= last else "NOT_DETECTED"
    except (ValueError, TypeError, KeyError):
        row["candidate_fiscal_year_end"] = ""
        row["candidate_fiscal_year_label"] = ""
        row["fiscal_rollover_30d"] = row["fiscal_rollover_90d"] = "UNKNOWN"
    # Provider labels and date hints are not absolute-period or vintage verification.
    row["score_eligible"] = "NO"
    return row

def self_test():
    pilot_self_test()
    assert len(UNIVERSE) == len({s for s, _ in UNIVERSE}) == 40
    assert ALIASES["BESI"] == "BESI.AS"
    row = fiscal_flags({"observed_at_utc": "2026-11-25T14:00:00+00:00",
        "last_fiscal_end_hint": "2026-09-03", "next_fiscal_end_hint": "2027-09-03", "provider_period": "0y"})
    assert row["fiscal_rollover_90d"] == "REVIEW"
    assert row["fiscal_rollover_30d"] == "NOT_DETECTED"
    assert row["score_eligible"] == "NO"
    print("Full universe offline tests passed.")

def run():
    import yfinance as yf
    output = Path("eps_pilot/full_output")
    output.mkdir(parents=True, exist_ok=True)
    records, errors = [], []
    for symbol, group in UNIVERSE:
        provider = ALIASES.get(symbol, symbol)
        stamp = datetime.now(timezone.utc).isoformat(timespec="seconds")
        trend, estimate, fiscal = None, None, {}
        try:
            ticker = yf.Ticker(provider)
            trend = ticker.get_eps_trend()
            estimate = ticker.get_earnings_estimate()
        except Exception as exc:
            errors.append({"ticker": symbol, "stage": "EPS", "error": type(exc).__name__, "message": str(exc)[:240]})
        try:
            info = ticker.get_info()
            for key in ("lastFiscalYearEnd", "nextFiscalYearEnd"):
                ts = num(info.get(key))
                if ts is not None:
                    fiscal[key] = datetime.fromtimestamp(ts, timezone.utc).date().isoformat()
        except Exception as exc:
            errors.append({"ticker": symbol, "stage": "FISCAL_HINT", "error": type(exc).__name__, "message": str(exc)[:240]})
        for period in PERIODS:
            try:
                row = build_row(provider, period, row_at(trend, period), row_at(estimate, period), fiscal, stamp)
            except Exception as exc:
                errors.append({"ticker": symbol, "period": period, "stage": "ROW", "error": type(exc).__name__})
                row = build_row(provider, period, {}, {}, fiscal, stamp)
            row.update(ticker=symbol, provider_ticker=provider, group=group)
            records.append(fiscal_flags(row))
        print(symbol + ": " + ", ".join(r["access_status"] for r in records[-2:]), flush=True)
        time.sleep(2)
    with (output / "eps_candidates.csv").open("w", newline="", encoding="utf-8") as file:
        writer = csv.DictWriter(file, fieldnames=list(records[0]))
        writer.writeheader()
        writer.writerows(records)
    ready = [r for r in records if r["access_status"].startswith("CANDIDATE")]
    full = [s for s, _ in UNIVERSE if sum(r["ticker"] == s for r in ready) == 2]
    summary = {"yfinance_version": yf.__version__, "expected_rows": 80,
        "candidate_rows": len(ready), "complete_tickers": full, "complete_ticker_count": len(full),
        "missing_or_incomplete_tickers": [s for s, _ in UNIVERSE if s not in full],
        "rollover_review_rows": sum(r["fiscal_rollover_90d"] == "REVIEW" for r in records),
        "verified_fiscal_period_rows": 0, "score_eligible_rows": 0, "errors": errors}
    (output / "status.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    msg = f"EPS access candidates: {len(ready)}/80; complete tickers: {len(full)}/40; fiscal periods verified: 0/80; score eligible: 0/80."
    print(msg)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as f:
            f.write(msg + "\n\nMissing/incomplete: " + (", ".join(summary["missing_or_incomplete_tickers"]) or "None") + "\n")
    return 0 if len(full) == 40 else 2

if __name__ == "__main__":
    if "--self-test" in sys.argv:
        self_test()
    else:
        sys.exit(run())
