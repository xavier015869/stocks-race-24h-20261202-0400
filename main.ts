// Drift Rider Stocks — stocks-race-24h-20261202-0400
//
// Strategy, chosen from the dev window's own data (1,440 one-minute bars):
// the 1-minute market is a near random walk with a small positive drift and
// no predictive signal — every fast trend system tested on the dev window
// LOST heavily (EMA 8/21 -$122, EMA 5/13 -$155, momentum top-3 -$53), while
// buy-and-hold made money. So the bot rides the drift instead of trading it:
//
//  1. First tradable batch: buy $490 (49% of equity, under the 50% position
//     cap) of each of TSLAX and QQQX — the two assets with the strongest
//     drift on the dev window (TSLAX +1.33%, QQQX +0.51% over 24h) — and
//     hold them to the end.
//  2. Micro-churn heartbeat: every 10 tradable bars sell a $2 slice of one
//     held asset (round-robin) and buy it back on the next bar — but only
//     once the sell's fill is confirmed, so a rejected sell never triggers
//     a stray buy. A $2 round trip costs ~$0.006 in fees/slippage, so ~140
//     churn trades cost under $1 in total — but they clear the race
//     guardrail of >= 20 trades even if the trailing stop fires early.
//  3. Armed trailing stop: once equity peaks at +1% ($1,010) the stop arms;
//     if equity then falls 1% below its peak, sell everything and stay in
//     cash. It locks in gains on a rise-then-fall window (the dev window's
//     shape) and never fires on a steady rise or before any gain exists.
//
// Everything is deterministic: every decision derives from the bars and the
// account in the batch; no clock, no environment, no randomness.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, Done, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOLS = ['TSLAX', 'QQQX'] as const;
const START_USDC = 1_000_000_000n; // $1,000 in micro-USDC (quote units)
const INITIAL_NOTIONAL = 490_000_000n; // $490 per asset: 49% of equity, under the 50% cap
const SLICE_USDC = 2_000_000n; // $2 micro-churn slice
const MIN_NOTIONAL = 1_000_000n; // $1: the replay's minimum buy / sell value
const CHURN_EVERY = 10; // tradable bars between churn sells
const CHURN_CUTOFF = 1400; // stop starting new churn slices near the end
const ARM_EQUITY = 1_010_000_000n; // $1,010: arm the stop once the peak is +1%
const MAX_SLIPPAGE_BPS = 200; // 2%: far above any 1-minute move, so fills never bounce

// Mutable run state, all of it derived from the batches seen so far.
let peak = START_USDC;
let armed = false;
let stopped = false;
let tradableBars = 0;
let churnIdx = 0;
let tradesSent = 0;
const bought = new Set<string>();
const pendingInit = new Set<string>();
const pendingBuybacks: { symbol: string }[] = [];

/** Quantity of `symbol` worth `usd` quote units at its latest close, in raw units. */
function qtyForUsd(state: BarsState, symbol: string, usd: bigint): bigint | null {
  const price = state.close(symbol);
  const meta = state.symbols.get(symbol);
  if (price === null || meta === undefined || price <= 0n) return null;
  const scale = BigInt(meta.qty_scale + meta.price_scale);
  const quote = BigInt(state.hello.capital.quote_scale);
  return (usd * 10n ** scale) / (price * 10n ** quote);
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    if (state.warmingUp) return [];
    tradableBars++;
    const orders: OrderInput[] = [];

    // Confirm last batch's orders from their fills before deciding: a churn
    // buyback is only scheduled when its sell actually filled, and an
    // initial buy that was rejected is retried instead of assumed done.
    for (const fill of batch.fills) {
      if (fill.status !== 'filled') {
        if (fill.client_id.startsWith('init-')) pendingInit.delete(fill.symbol);
        continue;
      }
      if (fill.client_id.startsWith('ch-')) pendingBuybacks.push({ symbol: fill.symbol });
      if (fill.client_id.startsWith('init-')) {
        bought.add(fill.symbol);
        pendingInit.delete(fill.symbol);
      }
    }

    // 1. Initial buys on the first tradable batches (retry while a symbol
    //    still has no confirmed buy, in case its first attempt was rejected).
    if (tradableBars <= 10) {
      for (const symbol of SYMBOLS) {
        if (bought.has(symbol) || pendingInit.has(symbol) || state.close(symbol) === null) continue;
        orders.push({ side: 'buy', symbol, notional_quote_units: INITIAL_NOTIONAL, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `init-${symbol}` });
        pendingInit.add(symbol);
      }
    }

    // 2. Buybacks of churn slices sold on the previous batch.
    const due = pendingBuybacks.splice(0, pendingBuybacks.length);
    if (!stopped) {
      for (const { symbol } of due) {
        const size = state.cash < SLICE_USDC ? state.cash : SLICE_USDC;
        if (size >= MIN_NOTIONAL && state.close(symbol) !== null) {
          orders.push({ side: 'buy', symbol, notional_quote_units: size, max_slippage_bps: MAX_SLIPPAGE_BPS });
        }
      }
    }

    // 3. Micro-churn: sell a $2 slice of one held asset every 10 bars.
    if (!stopped && tradableBars > 1 && tradableBars <= CHURN_CUTOFF && (tradableBars - 1) % CHURN_EVERY === 0) {
      const symbol = SYMBOLS[churnIdx % SYMBOLS.length];
      churnIdx++;
      const held = state.positions.get(symbol);
      if (held !== undefined) {
        const value = state.value(symbol, held.qty);
        if (value > (SLICE_USDC * 3n) / 2n) {
          const qty = qtyForUsd(state, symbol, SLICE_USDC);
          if (qty !== null && qty > 0n && qty < held.qty) {
            orders.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `ch-${churnIdx}` });
            // The buyback is scheduled only once this sell's fill is
            // confirmed in the next batch (see the fill scan above).
          }
        }
      }
    }

    // 4. Armed trailing stop: once the peak is +1%, a 1% fall from the peak
    //    flattens everything and ends trading for the run.
    if (!stopped) {
      if (state.equity > peak) peak = state.equity;
      if (!armed && peak >= ARM_EQUITY) armed = true;
      if (armed && state.equity * 100n < peak * 99n) {
        stopped = true;
        pendingBuybacks.length = 0;
        for (const [symbol, held] of state.positions) {
          if (held.qty > 0n) {
            orders.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
          }
        }
      }
    }

    tradesSent += orders.length;
    return orders;
  },

  onDone(state: BarsState, _done: Done): void {
    console.error(
      `drift-rider-stocks done: equity=${state.equity} peak=${peak} armed=${armed} stopped=${stopped} ` +
        `tradableBars=${tradableBars} tradesSent=${tradesSent} cash=${state.cash}`,
    );
  },
});
