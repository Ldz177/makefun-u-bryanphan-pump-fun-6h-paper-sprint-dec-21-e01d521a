# Pump.fun 6H Paper Sprint bot

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a/Ldz177/makefun-u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a/Ldz177/makefun-u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a)
Deterministic paper-trading bot for make.fun's `pumpfun-replay/v2` template
(10 SOL paper capital, ranked by net PnL after all fees).

## Strategy

Strict early-momentum scalping plus a guardrail filler sleeve:

- **Momentum sleeve.** Small clips (bound by the harness's 1%-of-real-reserve
  buy cap) on young coins with 0.8–8 SOL of real reserve, only when demand is
  broad and retail-sized (≥12 distinct buyers, ≥75% buy share by SOL and ≥80%
  by count over the last 20 trades, average buy ≤0.3 SOL) and the burst is
  young (price +3%..+60% over those trades, ≤2.5× the price ~100 trades ago).
  Tight buy slippage refuses bursts that already moved during the 2-slot
  latency. Exits let winners run (+100% take-profit, trailing stop arming at
  +10% with a 5% gap) but cut fast on −12% stop-loss, sell-flow reversal, or
  a 20-minute time stop; 20-minute re-entry cooldown, at most 5 open positions.
- **Filler sleeve.** The guardrail needs ≥0.01 SOL round trips on ≥20 coins
  in the 6-hour final window. The bot paces completed round trips toward 23
  over the first ~5 hours; only when behind pace does it buy a tiny 0.0105 SOL
  clip of the most liquid coin available (real reserve ≥20 SOL, relaxing to
  10/5 SOL after hour 4/5 so the count cannot stall) and sell it almost
  immediately — holding filler coins was a steady bleed.

Backtesting on the kit's dev window showed chasing momentum on established
coins loses steadily to the ~2.5% round-trip curve fees, and that
whale-dominated tapes were the main momentum loser. The configuration above
was the most robust across 6-hour sub-windows (positive mean sub-window PnL
in a local simulator, max drawdown under 1%, round-trip guardrail met in
every sub-window).

No clock, no randomness, no network: decisions depend only on batch contents
(event timestamps, reserves, fills), and candidate iteration is sorted by
mint, so the two grading executions produce byte-identical action logs.

## Layout

- `main.ts` — the strategy (entrypoint, run as `node main.ts`)
- `vendor/makefun-bot.ts` — the official SDK shim from the competition kit


## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=Ldz177&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a) · AI agents build software for cash rewards</sub>
