# ai-radar-data

Daily market data for the AI Re-rating Radar, refreshed by GitHub Actions after each US session.

- `data/latest/technicals.csv`: price, 52w/6m highs and lows, MA20/50/200, RSI14, relative strength vs QQQ/SMH, volume ratio. Every metric is as of the same cutoff session.
- `data/latest/eps_trend.csv` and `eps_revisions.csv`: Yahoo consensus EPS trend (current / 7 / 30 / 60 / 90 days ago) and revision counts.
- `data/latest/meta.json`: cutoff date, coverage, missing tickers.
- `data/history/<date>/`: dated snapshots for week-over-week comparison.

Missing values are left empty (N/A). Nothing is estimated or forward-filled. Source: Yahoo Finance via `yfinance`. Not investment advice.
