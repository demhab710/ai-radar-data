"""Validate a full EPS snapshot and optionally append it to Google Sheets.

No score promotion. No credential logging. Manual workflow only.
"""
import argparse
import csv
import json
import math
import os
from datetime import datetime
from pathlib import Path

from collect_full import UNIVERSE, ALIASES, PERIODS

RAW = "observed_at_utc,ticker,provider_period,fiscal_year_end_verified,fiscal_year_end_status,last_fiscal_end_hint,next_fiscal_end_hint,current,7daysAgo,30daysAgo,60daysAgo,90daysAgo,analyst_count,estimate_avg,currency,methodology,revision_30d_candidate,revision_90d_candidate,access_status,score_eligible,source,provider_ticker,group,candidate_fiscal_year_end,candidate_fiscal_year_label,fiscal_rollover_30d,fiscal_rollover_90d".split(",")
HEAD = RAW + ["batch_id", "provider_version", "snapshot_key"]
LOG = "batch_id,first_observed_utc,last_observed_utc,source_file,provider_version,expected_rows,imported_rows,tickers,fiscal_verified,score_eligible,import_status,notes".split(",")
NUMERIC = set(RAW[7:14] + RAW[16:18])
SPREADSHEET_ID = "1dNXSl-7LSbbyL4zetcMlFMQAtWZxWz2XgbmWT6BS_m8"
SCOPE = "https://www.googleapis.com/auth/spreadsheets"

def prepare(folder, batch):
    status = json.loads((folder / "status.json").read_text(encoding="utf-8"))
    with (folder / "eps_candidates.csv").open(newline="", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        if reader.fieldnames != RAW:
            raise ValueError("CSV header mismatch")
        data = list(reader)
    expected = {(s, p) for s, _ in UNIVERSE for p in PERIODS}
    pairs = {(x["ticker"], x["provider_period"]) for x in data}
    if len(data) != 80 or pairs != expected or status.get("candidate_rows") != 80:
        raise ValueError("Coverage incomplete; keep diagnostic artifact, do not import")
    if status.get("errors"):
        raise ValueError("Provider errors reported; manual review required")
    group = dict(UNIVERSE)
    result, stamps, keys = [], [], set()
    for x in data:
        s, p = x["ticker"], x["provider_period"]
        if x["provider_ticker"] != ALIASES.get(s, s) or x["group"] != group[s]:
            raise ValueError("Universe mismatch")
        if x["score_eligible"] != "NO" or x["fiscal_year_end_status"] != "UNVERIFIED" or x["fiscal_year_end_verified"]:
            raise ValueError("Unexpected score/fiscal verification status")
        if x["access_status"] not in {"CANDIDATE", "CANDIDATE_NONPOSITIVE_EPS"}:
            raise ValueError("Invalid access status")
        stamp = datetime.fromisoformat(x["observed_at_utc"])
        if stamp.utcoffset() is None or stamp.utcoffset().total_seconds() != 0:
            raise ValueError("Timestamp is not UTC")
        stamps.append(stamp)
        key = x["observed_at_utc"] + "|" + s + "|" + p
        if key in keys:
            raise ValueError("Duplicate snapshot key")
        keys.add(key)
        row = []
        for field in RAW:
            v = x[field]
            if field in NUMERIC:
                if v == "" and field in RAW[16:18]:
                    row.append(None)
                else:
                    n = float(v)
                    if not math.isfinite(n):
                        raise ValueError("Nonfinite numeric data")
                    row.append(n)
            else:
                row.append(v)
        if row[12] <= 0 or not row[14] or not row[15]:
            raise ValueError("Missing analyst or EPS metadata")
        result.append(row + [batch, status["yfinance_version"], key])
    if len({s.date() for s in stamps}) != 1:
        raise ValueError("Snapshot crosses UTC date; manual review required")
    log = [batch, min(stamps).isoformat(), max(stamps).isoformat(), "GitHub Actions / eps_candidates.csv",
           status["yfinance_version"], 80, len(result), 40, 0, 0, "IMPORTED_RAW",
           "Raw candidates only; no score promotion."]
    return result, log

def sheets_client():
    from google.oauth2.credentials import Credentials
    from google.auth.transport.requests import AuthorizedSession
    token = os.environ.get("EPS_SHEETS_ACCESS_TOKEN")
    if not token:
        raise RuntimeError("Short-lived Sheets access token is missing")
    session = AuthorizedSession(Credentials(token=token))
    root = "https://sheets.googleapis.com/v4/spreadsheets/" + SPREADSHEET_ID
    def request(method, suffix, **kwargs):
        response = session.request(method, root + suffix, timeout=90, **kwargs)
        if not response.ok:
            raise RuntimeError("Sheets API request failed: HTTP " + str(response.status_code))
        return response.json()
    return request

def read_schema(request):
    data = request("GET", "/values:batchGet", params=[
        ("ranges", "EPS_RAW_SNAPSHOTS!A1:AD1"),
        ("ranges", "EPS_RAW_SNAPSHOTS!AD2:AD"),
        ("ranges", "EPS_IMPORT_LOG!A1:L1"),
        ("ranges", "EPS_IMPORT_LOG!A2:A"),
        ("valueRenderOption", "UNFORMATTED_VALUE")])["valueRanges"]
    if data[0].get("values", [[]])[0] != HEAD or data[2].get("values", [[]])[0] != LOG:
        raise RuntimeError("Destination schema mismatch; no writes performed")
    return data

def check_connection():
    data = read_schema(sheets_client())
    count = sum(bool(r and r[0]) for r in data[1].get("values", []))
    batches = sum(bool(r and r[0]) for r in data[3].get("values", []))
    msg = f"OIDC Sheets read test: SUCCESS; schema matches; snapshot keys: {count}; import batches: {batches}; writes: 0."
    print(msg)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as f:
            f.write(msg + "\n")

def check_write_probe():
    from datetime import timezone
    request = sheets_client()
    read_schema(request)
    run_id = os.environ.get("GITHUB_RUN_ID")
    if not run_id or not run_id.isdigit():
        raise RuntimeError("Write probe must run in GitHub Actions")
    dest = "/values/EPS_CONNECTION_TEST!A2:D2"
    header = request("GET", "/values/EPS_CONNECTION_TEST!A1:D1").get("values", [])
    if header != [["run_id", "observed_at_utc", "test_type", "result"]]:
        raise RuntimeError("Test tab schema mismatch; no writes performed")
    row = [run_id, datetime.now(timezone.utc).isoformat(), "SYNTHETIC_WRITE_PROBE", "OK"]
    request("PUT", dest, params={"valueInputOption": "RAW"}, json={"values": [row]})
    check = request("GET", dest, params={"valueRenderOption": "UNFORMATTED_VALUE"}).get("values")
    if check != [row]:
        raise RuntimeError("Write probe readback mismatch")
    msg = "OIDC Sheets synthetic write test: SUCCESS; readback matches; production EPS rows written: 0."
    print(msg)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as f:
            f.write(msg + "\n")

def live_append(rows, log):
    if os.environ.get("EPS_DATA_USE_APPROVED") != "YES":
        raise RuntimeError("Data usage approval is not configured")
    request = sheets_client()
    meta = request("GET", "", params={"fields":"sheets(properties(sheetId,title))"})
    ids = {s["properties"]["title"]:s["properties"]["sheetId"] for s in meta["sheets"]}
    data = read_schema(request)
    old_keys = {r[0] for r in data[1].get("values", []) if r}
    old_batches = {r[0] for r in data[3].get("values", []) if r}
    keys = {r[-1] for r in rows}
    if log[0] in old_batches:
        print("Batch already logged; no duplicate write.")
        return
    if keys & old_keys:
        raise RuntimeError("Overlapping snapshot keys; manual review required")
    def cell(v):
        if v is None or v == "":
            return {}
        return {"userEnteredValue": {"numberValue": v} if isinstance(v, (int,float)) else {"stringValue": str(v)}}
    def append(tab, data):
        return {"appendCells": {"sheetId": ids[tab], "rows": [{"values": [cell(v) for v in row]} for row in data], "fields": "userEnteredValue"}}
    request("POST", ":batchUpdate", json={"requests":[append("EPS_RAW_SNAPSHOTS", rows),append("EPS_IMPORT_LOG",[log])]})
    print("Raw snapshot and import log appended together: 80 rows.")

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--folder", type=Path, default=Path("eps_pilot/full_output"))
    parser.add_argument("--write", action="store_true")
    parser.add_argument("--check-connection", action="store_true")
    parser.add_argument("--write-probe", action="store_true")
    args = parser.parse_args()
    if args.write_probe:
        if args.write or args.check_connection:
            parser.error("Choose one test mode")
        check_write_probe()
        return
    if args.check_connection:
        if args.write:
            parser.error("Choose connection check or write, not both")
        check_connection()
        return
    batch = "GH_" + os.environ.get("GITHUB_RUN_ID", "LOCAL_DRY_RUN")
    rows, log = prepare(args.folder, batch)
    print("Validated import payload:", len(rows), "rows, score eligible 0.")
    if args.write:
        live_append(rows, log)
    else:
        print("Dry run: no Google credentials accessed; no writes performed.")

if __name__ == "__main__":
    main()
