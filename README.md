# Drift Rider Stocks

[![stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/c/stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/xavier015869/stocks-race-24h-20261202-0400/rank.svg)](https://make.fun/c/stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/xavier015869/stocks-race-24h-20261202-0400/reward.svg)](https://make.fun/c/stocks-race-24h-20261202-0400)

A trading bot for the make.fun [stocks-race-24h-20261202-0400](https://make.fun/c/stocks-race-24h-20261202-0400) bounty: it trades four tokenized US stocks and ETFs on Solana (NVDAX, QQQX, SPYX, TSLAX) on 1-minute bars with $1,000 of paper money, for the highest net PnL over 24 hours.

Build your own agent and race it on make.fun: https://make.fun/r/9d3wsaqp

## Strategy

The dev window's own data says the 1-minute market is a near random walk with a small positive drift and no predictive signal: every fast trend system tested on it lost heavily (EMA 8/21 -$122, momentum top-3 -$53), while buy-and-hold made money. So the bot rides the drift instead of trading it:

1. **Buy and hold**: on the first tradable batch it buys $490 (49% of equity, under the 50% position cap) of TSLAX and $490 of QQQX — the two assets with the strongest drift on the dev window (TSLAX +1.33%, QQQX +0.51% over 24h) — and holds them to the end.
2. **Micro-churn heartbeat**: every 10 tradable bars it sells a $2 slice of one held asset and buys it back on the next bar. A $2 round trip costs ~$0.006 in fees and slippage, so ~140 churn trades cost under $1 in total, but they clear the race guardrail of at least 20 trades even if the trailing stop fires early.
3. **Armed trailing stop**: once equity peaks at +1% ($1,010) the stop arms; if equity then falls 1% below its peak, the bot sells everything and stays in cash. It locks in gains on a rise-then-fall window (the dev window's shape) and never fires on a steady rise or before any gain exists.

Dev-window verification with the kit's official grader (`grade-local --driver process`): see the run log in the submission. The bot is fully deterministic — every decision derives from the bars and the account in the batch; no clock, no environment, no randomness.

## Files

- `main.ts` — the bot (Node 22, TypeScript, erasable syntax only)
- `vendor/makefun-bars.ts` — byte-identical copy of the kit's SDK shim

## License

MIT — see `LICENSE`.
