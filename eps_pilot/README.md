# EPS data pilot

Personal research test only. Yahoo Finance via yfinance is unofficial; availability, licensing and professional-use rights are not assured. Do not use this data for client or commercial work without appropriate permission.

Five tickers, two fiscal-year labels (0y, +1y), 10 rows. The script requests EPS trends and earnings estimates; it checks matching current values, currency, methodology, analyst count, missing/nonpositive values, and records fiscal-date hints. Missing metadata is not silently assumed. The provider's relative-year label is not an independently validated absolute fiscal year; every row remains score_eligible=NO until that validation is done. The date hints do not resolve 30/90-day fiscal rollovers. Candidate revisions for positive EPS only are diagnostic. No financial decisions or Google Sheets changes.

Run GitHub Actions > EPS data pilot > Run workflow. Download private artifact eps-pilot-result (retained 7 days). status.json describes coverage; eps_candidates.csv contains the candidate observations. A failed run can still contain diagnostics. No recurring schedule or secrets required.

Local: python -m pip install -r eps_pilot/requirements.txt; python eps_pilot/collect.py --self-test; python eps_pilot/collect.py.
