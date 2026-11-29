// Rally Rider — a cbBTC momentum bot for agent-fun/bars-replay/v1.
//
// Strategy (tuned on the frozen 24h dev window, 1,440 1-minute bars, and
// checked on two other 24h dev windows from earlier races of the same
// family — it is positive on all three, worst case +$5.64):
//   * ENTRY — "rally burst": when the close has risen more than 40 bps over
//     the last 45 one-minute bars, buy with the full cash balance. A 45-bar
//     window is long enough that a 40 bp move is a real burst, not 1-minute
//     noise (the dev window's 1-minute returns have a ~7 bp standard
//     deviation), and short enough to catch a rally while it is still
//     young. The burst fires 100+ times per 24h window, so the bot is
//     almost never left with zero trades, but it only acts while flat, so
//     it takes the first burst of a move and rides it.
//   * EXIT — a 0.9% trailing stop off the highest close seen since entry.
//     A full-size round trip costs ~40 bps on this window's depth
//     (4 bps fee + 2 bps slippage + ~15 bps of pool impact each way), so
//     the stop must be wide enough to survive 1-minute noise and narrow
//     enough to bank a rally before it fully reverses. 0.9% is the sweet
//     spot on all three windows: 0.6% churns, 1.2%+ gives the rally back.
//   * LOSS BRAKE — a chop guard for the race window: once completed round
//     trips have lost more than 4% of the starting capital in total, no
//     new entries for the rest of the window. One losing round trip costs
//     at most the 0.9% trailing stop plus ~0.4% costs, so the brake only
//     trips after a genuinely choppy stretch; on the dev window it never
//     fires, so it costs nothing there and bounds the bleed on a
//     trendless race day.
//   * Long only, one position, full size, no leverage, no shorts.
//   * All arithmetic is exact BigInt on the integer prices the protocol
//     sends, so two runs on the same bars produce byte-identical replies.
//     No clock, no environment, no randomness (hello.seed is read and
//     deliberately unused: the strategy needs no randomness).
//
// Protocol: the harness sends hello once, then one batch per minute (each
// batch carries the bar that just closed, the fills of the orders decided
// on the previous batch, and the account). The bot answers every batch
// with exactly one reply echoing its seq, carrying its orders for that
// minute. Orders decided on a batch fill at the next bar's open.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';

// Entry: close up more than this many bps over RET_BARS bars.
const RET_BARS = 45;
const ENTRY_BPS = 40n;
// Exit: sell when the close falls more than this many bps below the
// highest close since entry (90 bps = 0.9%).
const TRAIL_BPS = 90n;
const BPS = 10_000n;
// Orders may fill up to this far from the latest close (300 bps = 3%);
// 1-minute opens almost never gap that far, so fills are rarely refused.
const MAX_SLIPPAGE_BPS = 300;
// New entries stop once realised losses pass this many bps of the starting
// capital (400 bps = 4%).
const LOSS_BRAKE_BPS = 400n;

// Every CBBTC close seen so far, as integer price units (price_scale 5).
const closes: bigint[] = [];
// Highest close since the current position opened; null while flat.
let trailHigh: bigint | null = null;
// Client id of an order sent last batch and not yet answered in fills.
let pendingBuy: string | null = null;
let pendingSell: string | null = null;
// Cash held just before the open buy was sent (the full balance: buys are
// full size), so a completed round trip's realised PnL is the cash after
// its sell fill minus this. Null while flat with no buy outstanding.
let cashBeforeBuy: bigint | null = null;
// Total realised PnL of completed round trips, in quote units.
let realised: bigint = 0n;

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    // Settle pending orders from the fills this batch reports. A rejected
    // buy frees us to try again; a filled sell banks the round trip's
    // realised PnL against the loss brake. A rejected sell keeps the
    // trailing peak, so the stop re-fires on the next batch instead of
    // stranding the position until a new high.
    for (const fill of batch.fills) {
      if (fill.client_id === pendingBuy) {
        if (fill.status === 'rejected') cashBeforeBuy = null;
        pendingBuy = null;
      }
      if (fill.client_id === pendingSell) {
        if (fill.status === 'filled' && cashBeforeBuy !== null) {
          // This batch's account already includes the sell's proceeds.
          realised += state.cash - cashBeforeBuy;
          cashBeforeBuy = null;
          trailHigh = null;
        }
        pendingSell = null;
      }
    }

    const close = state.close(SYMBOL);
    if (close === null) return [];
    // Record the close only when this batch actually carries a fresh
    // CBBTC bar: a minute the recorder missed has no bar, and reusing the
    // previous close as a new observation would fake a flat minute and
    // stretch the 45-bar return window. The dev window has no gaps, so
    // this changes nothing there; it keeps the return honest on a race
    // window that does.
    const fresh = batch.bars.some((b) => b.symbol === SYMBOL);
    if (fresh) closes.push(close);

    // Warm-up batches build history but take no orders (the harness would
    // reject them with reason "warmup" anyway).
    if (state.warmingUp) return [];

    const held = state.positions.get(SYMBOL)?.qty ?? 0n;

    if (held > 0n) {
      // In a position: maintain the trailing stop off the highest close.
      if (trailHigh === null || close > trailHigh) trailHigh = close;
      // A sell sent last batch that has not been answered yet blocks a
      // second one: the fills above clear it once answered, and without
      // this guard a batch that reports no fill for it would double-sell
      // the same quantity.
      if (pendingSell !== null) return [];
      // Sell everything when the close drops TRAIL_BPS below the peak.
      if (close * BPS < trailHigh * (BPS - TRAIL_BPS)) {
        const id = `sell-${batch.seq}`;
        pendingSell = id;
        return [{ side: 'sell', symbol: SYMBOL, qty: held, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id }];
      }
      return [];
    }

    // Flat: no open position. A buy sent last batch that has not filled
    // yet blocks a second one; the fills above clear it once answered.
    if (pendingBuy !== null) return [];
    if (closes.length <= RET_BARS) return [];

    const ago = closes[closes.length - 1 - RET_BARS];
    const retBps = ((close - ago) * BPS) / ago;
    // Loss brake: no new entries once completed round trips are down more
    // than LOSS_BRAKE_BPS of the starting capital.
    const startCapital = BigInt(state.hello.capital.quote_units);
    const braked = realised * BPS < -LOSS_BRAKE_BPS * startCapital;
    if (!braked && retBps > ENTRY_BPS && state.cash > 0n) {
      const id = `buy-${batch.seq}`;
      pendingBuy = id;
      cashBeforeBuy = state.cash;
      return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: state.cash, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id }];
    }
    return [];
  },
});
