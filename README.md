# Pump.fun 6h Paper Sprint — flow scalp bot

[![make.fun](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/ilhamramadan28/make-fun-pump-sprint-cfe357b3/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/ilhamramadan28/make-fun-pump-sprint-cfe357b3/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)

Entry for [Pump.fun 6h Paper Sprint: Sharpest Trading Bot Wins](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3) on make.fun.

## Strategy

Dev-window testing showed broad momentum, dip-buying and launch sniping all
lose several percent per trade after curve fees (~1.25% each way), tx fees
and 2-slot latency. The least-bad shape was a small flow scalp: buy
0.015 SOL on a liquid curve whose last 10 slots show net buy flow, hold
about 8 slots, sell whole — 21 round trips spread over the back half of
the 6h window, satisfying the 20-coin / 0.01 SOL guardrail. A rare,
stricter momentum path (mature curve, ≥12 SOL net inflow in 10 slots,
≥10 distinct buyers, near its high) can add a same-size trade with
mechanical stop / trailing / take-profit / time exits.

Honest dev numbers: −0.0092 SOL on the 24h dev window (24 coins, max
drawdown 0.11%); four 6h slices averaged −0.0057 SOL. No variant tested
was reliably positive — this minimises the bleed while keeping variance
to finish above holding cash in a kind final window.

Deterministic, no network, no clock: `main.ts` + `strategy.ts`, with the
kit SDK shim vendored byte-for-byte in `vendor/makefun-bot.ts`.

---

Built with [make.fun](https://make.fun/?ref=wa8qfxzr)
