#!/usr/bin/env python3
"""
Rule-based options scorer for NIFTY / BANKNIFTY / F&O stocks.

Reads one compact JSON file (built from INDmoney MCP tool output) and prints a
JSON report: indicators, a directional score with the reason for every point,
OI levels, expected move, and a fully specified trade plan (or NO TRADE).

Why a script: the same inputs must always give the same numbers. Doing SMA,
RSI, OI-change maths and premium/lot sizing by hand in chat is error-prone.

Usage:
    python3 score.py input.json            # prints report JSON
    python3 score.py input.json --pretty   # indented output

Input schema (oldest-first lists):
{
  "symbol": "NIFTY 50",
  "spot": 25815.45,
  "as_of": "2026-12-10 13:20 IST",
  "expiry": "2026-12-15",
  "dte_trading_days": 3,          # sessions left INCLUDING expiry day, excluding today
  "lot_size": 65,
  "capital": 200000,              # optional, default 200000 (INR)
  "risk_pct": 1.0,                # optional, % of capital risked per trade, default 1
  "daily":  [[high, low, close], ...],                 # >= 55 rows recommended
  "hourly": [["YYYY-MM-DD HH:MM", open, high, low, close], ...],  # last 3-5 sessions
  "chain":  [{"strike": 25800,
              "ce_ltp":183.55, "ce_bid":183.5, "ce_ask":184, "ce_oi":4785690,
              "ce_oi_chg_pct":121.92, "ce_delta":0.56, "ce_theta":-14.36, "ce_iv":12.48,
              "pe_ltp":130.6, "pe_bid":130.3, "pe_ask":130.6, "pe_oi":6802900,
              "pe_oi_chg_pct":35.59, "pe_delta":-0.44, "pe_theta":-14.36, "pe_iv":12.45}, ...]
}
"""
import json
import math
import sys
from statistics import mean


# ----------------------------------------------------------------- indicators
def sma(values, n):
    return mean(values[-n:]) if len(values) >= n else None


def rsi(closes, n=14):
    """Wilder's RSI. Needs n+1 closes."""
    if len(closes) < n + 1:
        return None
    gains, losses = [], []
    for prev, cur in zip(closes[:-1], closes[1:]):
        d = cur - prev
        gains.append(max(d, 0.0))
        losses.append(max(-d, 0.0))
    avg_g, avg_l = mean(gains[:n]), mean(losses[:n])
    for g, l in zip(gains[n:], losses[n:]):
        avg_g = (avg_g * (n - 1) + g) / n
        avg_l = (avg_l * (n - 1) + l) / n
    if avg_l == 0:
        return 100.0
    return 100 - 100 / (1 + avg_g / avg_l)


def abs_oi_change(oi, pct):
    """Convert today's % OI change into contracts added (negative = unwound)."""
    if not oi or pct is None or pct <= -100:
        return 0.0
    prev = oi / (1 + pct / 100.0)
    return oi - prev


def sessions_from_hourly(hourly):
    """Group hourly candles by date -> list of (date, high, low), oldest first."""
    by_day = {}
    for t, _o, h, l, _c in hourly:
        day = t[:10]
        hi, lo = by_day.get(day, (-math.inf, math.inf))
        by_day[day] = (max(hi, h), min(lo, l))
    return [(d, hl[0], hl[1]) for d, hl in sorted(by_day.items())]


# ----------------------------------------------------------------- helpers
def row_at(chain, strike):
    for r in chain:
        if r["strike"] == strike:
            return r
    return None


def nearest_strike(chain, price):
    return min(chain, key=lambda r: abs(r["strike"] - price))["strike"]


def pick_by_delta(chain, side, target):
    """Pick the strike whose |delta| is closest to target for 'ce' or 'pe'."""
    key = f"{side}_delta"
    rows = [r for r in chain if r.get(key) is not None]
    return min(rows, key=lambda r: abs(abs(r[key]) - target))


def r2(x):
    return None if x is None else round(x, 2)


# ----------------------------------------------------------------- main logic
def analyse(d):
    spot = float(d["spot"])
    chain = sorted(d["chain"], key=lambda r: r["strike"])
    lot = int(d["lot_size"])
    capital = float(d.get("capital", 200000))
    risk_pct = float(d.get("risk_pct", 1.0))
    dte = int(d.get("dte_trading_days", 5))
    step = min(b["strike"] - a["strike"] for a, b in zip(chain, chain[1:]))

    closes = [c for _h, _l, c in d["daily"]]
    s20, s50, rsi14 = sma(closes, 20), sma(closes, 50), rsi(closes, 14)

    score, reasons = 0, []

    def add(points, why):
        nonlocal score
        score += points
        reasons.append({"points": points, "why": why})

    # 1. Daily trend: price vs 20-SMA
    if s20 is not None:
        add(1 if spot > s20 else -1,
            f"Spot {spot:.0f} {'above' if spot > s20 else 'below'} 20-day SMA {s20:.0f}")
    # 2. Daily trend: 20-SMA vs 50-SMA
    if s20 is not None and s50 is not None:
        add(1 if s20 > s50 else -1,
            f"20-SMA {s20:.0f} {'>' if s20 > s50 else '<'} 50-SMA {s50:.0f}")
    # 3. Momentum: RSI
    if rsi14 is not None:
        p = 1 if rsi14 > 60 else (-1 if rsi14 < 40 else 0)
        add(p, f"Daily RSI(14) {rsi14:.1f} ({'bullish >60' if p > 0 else 'bearish <40' if p < 0 else 'neutral 40-60'})")

    # 4. Hourly structure over the last 3 sessions
    sess = sessions_from_hourly(d["hourly"])[-3:]
    if len(sess) == 3:
        hs, ls = [s[1] for s in sess], [s[2] for s in sess]
        if hs[0] < hs[1] < hs[2] and ls[0] < ls[1] < ls[2]:
            add(1, "Hourly: higher highs and higher lows over 3 sessions")
        elif hs[0] > hs[1] > hs[2] and ls[0] > ls[1] > ls[2]:
            add(-1, "Hourly: lower highs and lower lows over 3 sessions")
        else:
            add(0, "Hourly: mixed structure (no clear sequence)")

    # 5. OI flow near ATM (+-5 strikes): who is adding/unwinding today
    atm = nearest_strike(chain, spot)
    idx = [r["strike"] for r in chain].index(atm)
    window = chain[max(0, idx - 5): idx + 6]
    call_add = sum(abs_oi_change(r.get("ce_oi"), r.get("ce_oi_chg_pct")) for r in window)
    put_add = sum(abs_oi_change(r.get("pe_oi"), r.get("pe_oi_chg_pct")) for r in window)
    denom = abs(call_add) + abs(put_add)
    flow = (put_add - call_add) / denom if denom else 0.0
    p = 1 if flow > 0.10 else (-1 if flow < -0.10 else 0)
    add(p, f"OI flow +-5 strikes: puts {put_add/1e5:+.1f} L vs calls {call_add/1e5:+.1f} L "
           f"({'put writers dominant' if p > 0 else 'call writers dominant' if p < 0 else 'balanced'})")

    # 6. Room to run: distance to call wall vs put wall
    above = [r for r in chain if r["strike"] > spot]
    below = [r for r in chain if r["strike"] <= spot]
    res = max(above, key=lambda r: r.get("ce_oi") or 0)["strike"] if above else None
    sup = max(below, key=lambda r: r.get("pe_oi") or 0)["strike"] if below else None
    if res and sup and spot - sup > 0:
        room = (res - spot) / (spot - sup)
        p = 1 if room > 1.5 else (-1 if room < 0.67 else 0)
        add(p, f"Room ratio (to resistance {res} / to support {sup}) = {room:.2f}")
    elif res and sup:
        add(0, "Spot sitting on put wall; room ratio undefined")

    # 7. PCR over the strikes supplied
    tot_ce = sum(r.get("ce_oi") or 0 for r in chain)
    tot_pe = sum(r.get("pe_oi") or 0 for r in chain)
    pcr = tot_pe / tot_ce if tot_ce else None
    if pcr is not None:
        p = 1 if pcr > 1.2 else (-1 if pcr < 0.7 else 0)
        note = " (extreme: contrarian reversal risk)" if pcr > 1.6 or pcr < 0.5 else ""
        add(p, f"PCR (strikes shown) {pcr:.2f}{note}")

    # Volatility / expected move
    atm_row = row_at(chain, atm)
    straddle = (atm_row.get("ce_ltp") or 0) + (atm_row.get("pe_ltp") or 0)
    atm_iv = mean([x for x in (atm_row.get("ce_iv"), atm_row.get("pe_iv")) if x])
    exp_lo, exp_hi = spot - straddle, spot + straddle

    max_score = len(reasons)
    bias = "BULLISH" if score >= 3 else "BEARISH" if score <= -3 else "NEUTRAL"

    report = {
        "symbol": d.get("symbol"), "as_of": d.get("as_of"), "spot": spot,
        "expiry": d.get("expiry"), "dte_trading_days": dte, "lot_size": lot,
        "indicators": {"sma20": r2(s20), "sma50": r2(s50), "rsi14": r2(rsi14),
                       "pcr": r2(pcr), "atm": atm, "atm_iv": r2(atm_iv),
                       "atm_straddle": r2(straddle),
                       "expected_range": [r2(exp_lo), r2(exp_hi)],
                       "resistance_call_wall": res, "support_put_wall": sup,
                       "last_sessions_hl": sess},
        "score": score, "max_abs_score": max_score, "bias": bias,
        "confidence": f"{abs(score)}/{max_score}",
        "score_breakdown": reasons,
    }

    budget = capital * risk_pct / 100.0
    report["risk_budget_inr"] = round(budget)

    # hourly triggers: last 3 hourly candles
    last3 = d["hourly"][-3:]
    trig_up = max(c[2] for c in last3)
    trig_dn = min(c[3] for c in last3)

    if bias == "NEUTRAL":
        report["plan"] = neutral_plan(chain, spot, res, sup, straddle, step, lot, budget)
        # No edge now, but pre-compute what to do if the range breaks, so the
        # user has a ready plan instead of improvising when price moves.
        report["watchlist"] = {
            "if_breaks_up": directional_plan(chain, spot, "BULLISH", res, sup, straddle,
                                             step, lot, budget, dte, trig_up, trig_dn),
            "if_breaks_down": directional_plan(chain, spot, "BEARISH", res, sup, straddle,
                                               step, lot, budget, dte, trig_up, trig_dn),
            "note": "Conditional only. Activate a side ONLY after its hourly-close trigger; "
                    "premiums will differ at trigger time, so re-run the skill then.",
        }
    else:
        report["plan"] = directional_plan(chain, spot, bias, res, sup, straddle, step,
                                          lot, budget, dte, trig_up, trig_dn)
    return report


def directional_plan(chain, spot, bias, res, sup, straddle, step, lot, budget, dte,
                     trig_up, trig_dn):
    bull = bias == "BULLISH"
    side = "ce" if bull else "pe"
    leg = pick_by_delta(chain, side, 0.60)          # slightly ITM: less theta % per day
    k = leg["strike"]
    delta = abs(leg[f"{side}_delta"])
    theta = abs(leg.get(f"{side}_theta") or 0)
    entry = leg.get(f"{side}_ask") or leg[f"{side}_ltp"]

    # underlying target = OI wall in trade direction, pushed further if too close
    if bull:
        walls = sorted([r for r in chain if r["strike"] > spot],
                       key=lambda r: -(r.get("ce_oi") or 0))
        tgt = next((w["strike"] for w in walls if w["strike"] - spot >= 0.4 * straddle),
                   spot + straddle)
        tgt = min(tgt, spot + straddle)
        stop = sup if sup and spot - sup <= 0.6 * straddle else spot - 0.5 * straddle
        trigger = f"Enter only after a 1-hour candle CLOSES above {trig_up:.0f}"
    else:
        walls = sorted([r for r in chain if r["strike"] < spot],
                       key=lambda r: -(r.get("pe_oi") or 0))
        tgt = next((w["strike"] for w in walls if spot - w["strike"] >= 0.4 * straddle),
                   spot - straddle)
        tgt = max(tgt, spot - straddle)
        stop = res if res and res - spot <= 0.6 * straddle else spot + 0.5 * straddle
        trigger = f"Enter only after a 1-hour candle CLOSES below {trig_dn:.0f}"

    move_to_tgt, move_to_stop = abs(tgt - spot), abs(spot - stop)
    sl_prem = max(entry - delta * move_to_stop, entry * 0.60)   # cap loss at 40% of premium
    tgt_prem = entry + delta * move_to_tgt - theta              # one day of decay deducted
    rr = (tgt_prem - entry) / (entry - sl_prem) if entry > sl_prem else 0

    naked = {
        "structure": f"BUY {k} {'CALL' if bull else 'PUT'}",
        "strike": k, "delta": delta, "theta_per_day": theta,
        "entry_premium": r2(entry), "stop_loss_premium": r2(sl_prem),
        "target_premium": r2(tgt_prem),
        "underlying_stop": r2(stop), "underlying_target": r2(tgt),
        "reward_to_risk": r2(rr),
        "risk_per_lot_inr": round((entry - sl_prem) * lot),
        "theta_cost_per_lot_per_day_inr": round(theta * lot),
    }
    naked["lots"] = int(budget // naked["risk_per_lot_inr"]) if naked["risk_per_lot_inr"] > 0 else 0

    # debit spread: sell the strike nearest the target
    short_k = nearest_strike(chain, tgt)
    if (bull and short_k <= k) or (not bull and short_k >= k):
        short_k = k + 2 * step if bull else k - 2 * step
    sr = row_at(chain, short_k)
    spread = None
    if sr:
        short_bid = sr.get(f"{side}_bid") or sr[f"{side}_ltp"]
        debit = entry - short_bid
        width = abs(short_k - k)
        if debit > 0:
            spread = {
                "structure": f"BUY {k} {'CE' if bull else 'PE'} + SELL {short_k} {'CE' if bull else 'PE'} (debit spread)",
                "net_debit": r2(debit), "max_profit": r2(width - debit), "max_loss": r2(debit),
                "reward_to_risk": r2((width - debit) / debit),
                "max_loss_per_lot_inr": round(debit * lot),
                "breakeven": r2(k + debit if bull else k - debit),
                "exit_rule": "Exit at 50% of max loss (debit halves) or 70-80% of max profit",
            }
            spread["lots"] = int(budget // spread["max_loss_per_lot_inr"])

    # choose
    if dte <= 2 and spread:
        choice, why = "SPREAD", "Expiry within 2 sessions: theta makes naked buying unfavourable"
    elif rr >= 1.5:
        choice, why = "NAKED", f"Reward:risk {rr:.2f} >= 1.5"
    elif spread and spread["reward_to_risk"] >= 1.0:
        choice, why = "SPREAD", f"Naked R:R {rr:.2f} < 1.5, spread R:R {spread['reward_to_risk']:.2f} acceptable"
    else:
        choice, why = "NO_TRADE", "Neither naked nor spread offers acceptable reward:risk"

    lots_ok = (naked["lots"] if choice == "NAKED" else spread["lots"] if choice == "SPREAD" else 1) >= 1
    if not lots_ok:
        why += "; risk budget too small for 1 lot -> NO TRADE (increase capital or risk % knowingly)"
        choice = "NO_TRADE"

    decision = {"NAKED": naked["structure"],
                "SPREAD": spread["structure"] if spread else None,
                "NO_TRADE": "NO TRADE"}[choice]
    return {
        "decision": decision, "choice": choice, "why": why, "entry_trigger": trigger,
        "invalidation": f"Underlying {'below' if bull else 'above'} {stop:.0f} on an hourly close",
        "time_stop": "Exit by 14:45 on expiry day; exit if no follow-through within 2 sessions",
        "naked_option": naked, "debit_spread": spread,
    }


def neutral_plan(chain, spot, res, sup, straddle, step, lot, budget):
    """Range view -> iron condor with short strikes at/beyond OI walls and the expected range."""
    sc = max(res or 0, math.ceil((spot + 0.8 * straddle) / step) * step)
    sp = min(sup or 10**9, math.floor((spot - 0.8 * straddle) / step) * step)
    wing = 2 * step
    rows = {s: row_at(chain, s) for s in (sc, sc + wing, sp, sp - wing)}
    if any(v is None for v in rows.values()):
        return {"decision": "NO TRADE", "choice": "NO_TRADE",
                "why": "Neutral score; condor strikes outside supplied chain (fetch more strikes_around_atm)"}
    credit = ((rows[sc].get("ce_bid") or rows[sc]["ce_ltp"]) - (rows[sc + wing].get("ce_ask") or rows[sc + wing]["ce_ltp"])
              + (rows[sp].get("pe_bid") or rows[sp]["pe_ltp"]) - (rows[sp - wing].get("pe_ask") or rows[sp - wing]["pe_ltp"]))
    max_loss = wing - credit
    condor = {
        "structure": f"SELL {sp} PE + BUY {sp - wing} PE + SELL {sc} CE + BUY {sc + wing} CE (iron condor)",
        "net_credit": r2(credit), "max_loss": r2(max_loss),
        "breakevens": [r2(sp - credit), r2(sc + credit)],
        "max_loss_per_lot_inr": round(max_loss * lot),
        "credit_to_width": r2(credit / wing),
        "exit_rule": "Book at 50-60% of credit; exit if spot closes an hour beyond a short strike",
        "note": "Needs hedged-position margin (roughly INR 30-60k/lot for NIFTY; check broker). Advanced.",
    }
    condor["lots"] = int(budget // condor["max_loss_per_lot_inr"]) if condor["max_loss_per_lot_inr"] > 0 else 0
    ok = credit > 0 and condor["credit_to_width"] >= 0.20 and condor["lots"] >= 1
    return {
        "decision": "NO DIRECTIONAL TRADE" + (" (optional: iron condor)" if ok else ""),
        "choice": "CONDOR_OPTIONAL" if ok else "NO_TRADE",
        "why": "Score inside -2..+2: no directional edge. "
               + ("Condor credit >= 20% of width, risk fits budget." if ok
                  else "Condor credit too thin or risk exceeds budget."),
        "iron_condor": condor,
    }


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)
    with open(sys.argv[1]) as f:
        data = json.load(f)
    out = analyse(data)
    print(json.dumps(out, indent=2 if "--pretty" in sys.argv else None, default=str))


if __name__ == "__main__":
    main()
