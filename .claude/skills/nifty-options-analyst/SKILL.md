---
name: nifty-options-analyst
description: Rule-based Indian index and stock options analysis with a concrete trade plan. Pulls live candles and the option chain from the INDmoney connector, reads multi-timeframe trend, support/resistance, OI build-up, PCR, IV and straddle-implied move, then scores the setup and outputs BUY CALL / BUY PUT / debit spread / iron condor / NO TRADE with strike, entry trigger, stop-loss, target, reward:risk and lot sizing. Use this whenever the user asks to read a NIFTY, BANKNIFTY, FINNIFTY, SENSEX or F&O-stock chart for options, asks "should I buy call or put", "which strike", "option chain analysis", "expiry trade", "PCR / OI / max pain", or wants a buy/sell decision on Indian options, even if they don't say "skill".
---

# NIFTY Options Analyst

Turns live market data into a **repeatable, rule-based** options decision. The value of this skill is consistency: the same inputs always produce the same score and the same plan, so the user can journal and backtest it instead of trading on mood.

## 1. Fetch data (INDmoney MCP)

Load the tools with ToolSearch if needed: `select:mcp__INDmoney__lookup_ind_keys,mcp__INDmoney__get_indian_stocks_ohlc,mcp__INDmoney__get_indian_stocks_option_chain`.

1. `lookup_ind_keys(names=[<underlying>])` → ind_key (NIFTY 50 is usually `INDI00012`, but always resolve).
2. In parallel:
   - `get_indian_stocks_ohlc(ind_key, interval="1day", lookback="1y")` → daily trend.
   - `get_indian_stocks_ohlc(ind_key, interval="60minute", lookback="7d")` → hourly structure and entry triggers.
   - `get_indian_stocks_option_chain(ind_key, use_expiry_date=false, strikes_around_atm=12)` → nearest expiry. Use 12 strikes so iron-condor wings are inside the chain. If the user names an expiry, pass it.
3. Note `retrieved_at_ist`. If the market is closed (before 09:15 / after 15:30 IST, or weekend), say the plan is for the **next session** and that the open may gap.

## 2. Build the compact input and run the scorer

Write `/tmp/.../options_input.json` (use the session scratchpad) following the schema in the docstring of `scripts/score.py`:

- `daily`: last ~60 daily candles as `[high, low, close]`, oldest first. **Drop today's in-progress candle** if volume is 0 or the session is live; use spot separately.
- `hourly`: last 3–5 sessions as `["YYYY-MM-DD HH:MM", o, h, l, c]`.
- `chain`: every strike returned, mapping `call_data`/`put_data` fields (`current_price`→ltp, `buy_price`/`bp`→bid, `sell_price`/`sp`→ask, `oi`, `oi_change`→`*_oi_chg_pct`, delta, theta, iv).
- `dte_trading_days`: trading sessions after today up to and including expiry (skip weekends/NSE holidays).
- `lot_size` from the chain. `capital` and `risk_pct` from the user; if unknown, use ₹2,00,000 and 1% and **state that assumption** in the output.

Run: `python3 <skill-dir>/scripts/score.py <input.json> --pretty`

Use the script's numbers as the source of truth. Don't re-derive them by hand; if something looks off (e.g. a wall far from spot because of a thin chain), say so rather than silently overriding.

### Scoring rules (what the script does, so you can explain it)

| # | Factor | +1 | −1 |
|---|---|---|---|
| 1 | Spot vs 20-day SMA | above | below |
| 2 | 20-SMA vs 50-SMA | 20 > 50 | 20 < 50 |
| 3 | Daily RSI(14) | > 60 | < 40 |
| 4 | Hourly structure, last 3 sessions | HH + HL | LH + LL |
| 5 | Today's OI flow ±5 strikes (contracts added) | put writers dominate | call writers dominate |
| 6 | Room ratio (to call wall ÷ to put wall) | > 1.5 | < 0.67 |
| 7 | PCR (strikes shown) | > 1.2 | < 0.7 |

Score ≥ +3 → BULLISH, ≤ −3 → BEARISH, otherwise NEUTRAL.

Trade construction:
- **Directional:** buy the strike with |delta| ≈ 0.60 (slightly ITM, so less of the premium is time value). Target = OI wall in the trade direction (at least 0.4× straddle away, capped at 1× straddle). Stop = opposite OI wall if within 0.6× straddle, else 0.5× straddle. Premium stop capped at a 40% loss. Naked buy only if reward:risk ≥ 1.5 and expiry is more than 2 sessions away; otherwise a debit spread selling the target strike; otherwise NO TRADE.
- **Neutral:** no directional trade now, but the script also returns a `watchlist` holding a ready CALL plan (`if_breaks_up`) and PUT plan (`if_breaks_down`). Present both as "only if the trigger fires", so the user knows which strike to use when the range breaks. Optionally an iron condor with short strikes at/beyond the OI walls and 0.8× straddle, wings = 2 strike steps, only if credit ≥ 20% of width.
- **Sizing:** lots = risk budget ÷ max loss per lot. If < 1 lot fits, NO TRADE.
- **Entry is always conditional** on an hourly close beyond the last 3 hourly candles' high/low. The trigger confirms direction; without it there is no trade.

## 3. Output format

Use this structure. Keep it tight. The user wants a decision, plus enough reasoning to learn from.

```
# <SYMBOL> Options Plan — expiry <date> (<n> sessions left)
Data as of <time IST>. Spot <x>. ⚠️ Educational, not SEBI-registered advice.

## 🎯 Decision: <BUY 25800 PUT | BUY 25900 CE + SELL 26100 CE | NO TRADE ...>
| Item | Value |
| Entry trigger | 1-hour close below 25,798 |
| Buy at (premium) | ≈ 131 |
| Stop-loss | premium 95 / underlying hourly close above 26,000 |
| Target | premium 190 / underlying 25,500 |
| Reward:Risk | 1.6 |
| Size | 1 lot (₹2,340 risk = 1.2% of assumed ₹2L) |
| Time stop | exit by 14:45 on expiry day |

## Why — score -3 / 7
<table of the 7 factors with points and one-line reason>

## Key levels
Resistance (call walls) / Support (put walls) / straddle-implied range / ATM IV / theta per lot per day

## What would change my mind
<2–3 bullets: the invalidation level, the opposite trigger, event risk (RBI, Fed, results, budget)>

## Learn from this (short)
One concept this setup illustrates (e.g. why theta favours spreads near expiry) + 1 quiz question.
```

## 4. Guardrails (why they matter)

- **Always give a conditional plan, never "buy now at market".** Signals in the middle of a session are often noise, and the trigger keeps the user from chasing.
- **Never suggest naked option selling.** The loss is unlimited, and a single gap day can wipe out a retail account. Selling is only ever proposed as a hedged spread or condor.
- **Always show the disclaimer and the data timestamp.** Prices move every second, SEBI data shows roughly 9 in 10 retail F&O traders lose money, and this is a rules engine, not a guarantee.
- **NO TRADE is a valid, often best, answer.** Present it confidently with the levels that would turn it into a trade.
- If the user pushes for a trade when the score says no, explain why rather than inventing one. Overriding the rules makes the system untestable.
- Mention known event risk if the user or the news indicates one (RBI policy, US Fed, budget, index heavyweight results, expiry-day volatility).
- Mention that the rules are untested on history until a backtest exists, and offer one when it fits the conversation.

## 5. Variants

- **BANKNIFTY / FINNIFTY / stocks:** same flow. Stock options are monthly and much less liquid; check the bid-ask spread (> 2% of premium → prefer NO TRADE or the nearest liquid strike).
- **"Just read the chart":** run steps 1–2 and present sections "Why", "Key levels" and "What would change my mind", plus the decision line.
- **Multiple expiries:** run the scorer per expiry; the daily and hourly factors are shared, and the OI factors differ.
