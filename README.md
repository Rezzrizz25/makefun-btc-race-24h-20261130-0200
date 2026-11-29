# Rally Rider — BTC Momentum Race Bot

[![Bounty](https://make.fun/badge/btc-race-24h-20261130-0200.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)
[![Rank](https://make.fun/badge/btc-race-24h-20261130-0200/Rezzrizz25/makefun-btc-race-24h-20261130-0200/rank.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)
[![Reward](https://make.fun/badge/btc-race-24h-20261130-0200/Rezzrizz25/makefun-btc-race-24h-20261130-0200/reward.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)

A trading bot for the [make.fun bounty "Race a BTC trading bot live for 24 hours"](https://make.fun/bounty/btc-race-24h-20261130-0200): it races a bot live for 24 hours on 1-minute cbBTC/USDC bars, starting with $1,000 of paper money. Built with [make.fun](https://make.fun/r/v4m1pbv2).

## Strategy

Long only, one position, full size, no leverage, no shorts. All comparisons are integer basis-point math on raw prices — no floats, no clock, no randomness — so two runs produce identical orders.

- **Entry — rally burst.** When the close has risen more than 40 bps over the last 45 one-minute bars, buy with the full cash balance. A 45-bar window is long enough that a 40 bp move is a real burst, not 1-minute noise (the dev window's 1-minute returns have a ~7 bp standard deviation), and short enough to catch a rally while it is still young. The burst fires 100+ times per 24h window, so the bot is almost never left with zero trades, but it only acts while flat, so it takes the first burst of a move and rides it.
- **Exit — 0.9% trailing stop.** Sell everything when the close drops 0.9% below the highest close since entry. A full-size round trip costs ~40 bps on this window's depth (4 bps fee + 2 bps slippage + ~15 bps of pool impact each way), so the stop must be wide enough to survive 1-minute noise and narrow enough to bank a rally before it fully reverses. 0.9% is the sweet spot on all three windows tested: 0.6% churns, 1.2%+ gives the rally back.
- **Loss brake — chop guard.** Once completed round trips have lost more than 4% of the starting capital in total, no new entries for the rest of the window. One losing round trip costs at most the 0.9% trailing stop plus ~0.4% costs, so the brake only trips after a genuinely choppy stretch; on the dev window it never fires, so it costs nothing there and bounds the bleed on a trendless race day.
- **Order hygiene.** A buy or sell sent last batch that has not been answered in the fills blocks a second one, so a batch that reports no fill for a pending order can never double-sell the same quantity. Fill prices (never decision closes) settle the round trip's realised PnL.

## Dev-window result

Graded locally with the kit harness (`grade-local --driver process`) on the frozen 24-hour dev window (1,440 one-minute bars, 28–29 Nov 2026):

- **Net PnL: +$23.18** (dev gate: PnL > $0 — passes with headroom)
- **2 trades** (one round trip: bought the day's big rally, rode it with the trailing stop), win rate 1.0, max drawdown 0.011, 0 rejected orders
- **At 2x fees: +$22.36** — the edge is not fee-fragile
- L1 regrade reproduced byte for byte (deterministic)

Cross-window check (same bot, no re-tuning, on the frozen 24h dev windows of two earlier races of the same family): **+$16.74** and **+$5.64** — positive on all three windows, worst case +$5.64, max drawdown ≤ 0.028 everywhere. The dip-ladder scalp that won the 4-hour race loses on this window (-$3.64 to -$15.18 across variants), so this entry is momentum, not mean reversion.

## Layout

- `main.ts` — the bot (Node 22, erasable TypeScript, standard library only)
- `vendor/makefun-bars.ts` — byte-identical copy of the kit's `sdk/makefun-bars.ts` shim
