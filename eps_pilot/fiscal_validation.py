"""Provider-neutral, offline fiscal-period / point-in-time EPS gate.
No network calls, no credentials, no Sheets writes. Run --self-test.
Input records must be explicitly reviewed against licensed provider evidence.
"""
import argparse
import json
import math
from datetime import date, datetime, timedelta, timezone

KEY_FIELDS = ("provider", "instrument_id", "fiscal_period_end", "currency",
              "eps_methodology", "per_share_basis", "split_basis_id")

def stamp(value):
    t = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if t.utcoffset() is None:
        raise ValueError("Timestamp must include offset")
    return t.astimezone(timezone.utc)

def key(row):
    if row.get("period_type") != "ANNUAL":
        raise ValueError("Not an annual estimate")
    if row.get("period_status") != "VERIFIED" or row.get("license_status") != "APPROVED":
        raise ValueError("Period or data rights unverified")
    for f in (*KEY_FIELDS, "period_evidence", "vintage_evidence", "license_evidence"):
        if not isinstance(row.get(f), str) or not row[f].strip():
            raise ValueError("Missing " + f)
    date.fromisoformat(row["fiscal_period_end"])
    if stamp(row["available_at_utc"]) < stamp(row["estimate_asof_utc"]):
        raise ValueError("Invalid availability timestamp")
    v = float(row["eps"])
    n = float(row["analyst_count"])
    if not math.isfinite(v) or not math.isfinite(n) or n < 1 or n != int(n):
        raise ValueError("Invalid estimate or coverage")
    return tuple(row[f] for f in KEY_FIELDS)

def revision_report(current, history, cutoff_utc, tolerance_days=4):
    """Calendar-day lookback; use latest known vintage at or before each target.
    No later observation or different fiscal period can substitute.
    Tolerance is a documented provisional design choice, not backtested.
    """
    if not isinstance(tolerance_days, int) or not 0 <= tolerance_days <= 4:
        raise ValueError("Tolerance must be 0–4 calendar days")
    result = {"status": "UNVERIFIED", "score_eligible": False, "reasons": [], "revision_30d": None, "revision_90d": None}
    try:
        k = key(current)
        cutoff = stamp(cutoff_utc)
        now = stamp(current["estimate_asof_utc"])
        available = stamp(current["available_at_utc"])
        if available > cutoff or now > cutoff:
            raise ValueError("Look-ahead: current estimate after cutoff")
        if cutoff - now > timedelta(days=4):
            raise ValueError("Current estimate stale")
        if date.fromisoformat(current["fiscal_period_end"]) <= cutoff.date():
            raise ValueError("Fiscal period no longer forward")
        eps = float(current["eps"])
        if eps <= 0:
            result["status"] = "NONPOSITIVE_EPS"
            result["reasons"].append("Use separately validated forward revenue and EV/Sales; no EPS growth score")
            return result
    except (ValueError, TypeError, KeyError, OverflowError) as exc:
        result["reasons"].append(str(exc))
        return result
    for days in (30, 90):
        target = now - timedelta(days=days)
        possible = []
        for old in history:
            try:
                if key(old) != k:
                    continue
                asof, known = stamp(old["estimate_asof_utc"]), stamp(old["available_at_utc"])
                if target-timedelta(days=tolerance_days) <= asof <= target and known <= target:
                    possible.append((asof, known, float(old["eps"]), old))
            except (ValueError, TypeError, KeyError, OverflowError):
                continue
        if not possible:
            result["reasons"].append(f"No matching {days}d vintage")
            continue
        latest = max((p[0], p[1]) for p in possible)
        matches = [p for p in possible if p[:2] == latest]
        if len({p[2] for p in matches}) != 1:
            result["reasons"].append(f"Conflicting {days}d vintage")
            continue
        asof, known, old_eps, old = matches[0]
        if old_eps <= 0:
            result["reasons"].append(f"Nonpositive {days}d EPS")
            continue
        result[f"revision_{days}d"] = eps / old_eps - 1
        result[f"vintage_{days}d"] = asof.isoformat()
        result[f"available_{days}d"] = known.isoformat()
    if all(result[f"revision_{d}d"] is not None for d in (30,90)):
        result["status"] = "VALIDATED"
        result["score_eligible"] = True
        r = result["revision_90d"]
        result["candidate_eps_score"] = 15 if r >= .10 else 12 if r >= .03 else 8 if r >= -.03 else 3 if r >= -.10 else 0
        result["phase2_eps_gate"] = result["revision_30d"] >= -.03 and r >= -.03
    return result

def self_test():
    base = dict(provider="SYNTHETIC", instrument_id="TEST", fiscal_period_end="2028-01-31",
                currency="USD", eps_methodology="NORMALIZED", per_share_basis="DILUTED_COMMON",
                split_basis_id="SYNTHETIC_V1", period_type="ANNUAL", period_status="VERIFIED",
                license_status="APPROVED", period_evidence="synthetic", vintage_evidence="synthetic",
                license_evidence="synthetic", analyst_count=10)
    now = datetime(2026, 11, 25, 20, tzinfo=timezone.utc)
    def row(d, eps, **changes):
        s = (now-timedelta(days=d)).isoformat()
        return dict(base, estimate_asof_utc=s, available_at_utc=s, eps=eps, **changes)
    current = row(0, 12)
    hist = [row(30, 11), row(90, 10)]
    run = lambda c,h: revision_report(c,h,now.isoformat())
    a=run(current,hist)
    assert a["score_eligible"] and a["candidate_eps_score"] == 15
    assert math.isclose(a["revision_90d"], .2)
    for field, value in [("fiscal_period_end","2029-01-31"),("currency","EUR"),("eps_methodology","GAAP"),
                         ("split_basis_id","V2"),("provider","OTHER"),("instrument_id","OTHER")]:
        wrong = dict(hist[1]); wrong[field] = value
        assert not run(current,[hist[0],wrong])["score_eligible"]
    assert not run(current,[hist[0],row(89,10)])["score_eligible"]
    assert not run(current,[hist[0],row(95,10)])["score_eligible"]
    assert not run(current,[hist[0],row(90,10),row(90,9)])["score_eligible"]
    late = dict(hist[1], available_at_utc=now.isoformat())
    assert not run(current,[hist[0],late])["score_eligible"]
    assert not run(dict(current,license_status="UNKNOWN"),hist)["score_eligible"]
    assert not run(dict(current,period_status="UNVERIFIED"),hist)["score_eligible"]
    assert not run(dict(current,eps=-1),hist)["score_eligible"]
    assert not run(dict(current,eps=float("nan")),hist)["score_eligible"]
    assert not run(dict(current,available_at_utc=(now+timedelta(seconds=1)).isoformat()),hist)["score_eligible"]
    assert run(current,[hist[0],row(94,10)])["score_eligible"]
    print("Synthetic fiscal validation tests passed.")

if __name__ == "__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--self-test",action="store_true")
    parser.add_argument("--input")
    args=parser.parse_args()
    if args.self_test:
        self_test()
    elif args.input:
        with open(args.input,encoding="utf-8") as f:
            payload=json.load(f)
        print(json.dumps(revision_report(payload["current"],payload["history"],payload["cutoff_utc"]),indent=2))
    else:
        parser.error("Use --self-test or --input")
