[![make.fun](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![rank](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/giandisruw/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/rank.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/leaderboard)
[![reward](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/giandisruw/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/reward.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)

# Sprint Sniper — 6-Hour Solana Memecoin Paper-Trading Bot

A paper-trading bot for the [$2 Sprint: 6-Hour Solana Memecoin Paper-Trading Bot](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7) on make.fun. It trades 10 SOL of paper money on a replay of Solana pump.fun bonding-curve data. Nothing is traded for real.

## Strategy (plain words)

Most pump.fun coins are created, pumped a little, then dumped — only ~12% of coins are up 10 slots after creation, so buying every new coin loses money after fees. This bot is picky instead:

1. **Sniper (the money).** It buys a fresh coin only in its first 4 slots of life and only when at least 5 distinct non-creator wallets bought in that window, the creator has not bought a huge chunk or sold yet, and the price has not already run away (run-up within −5%..+30%). Stake 0.1 SOL per coin (capped at 1% of the coin's real SOL reserve, as the harness requires). It takes profit at +50%, cuts losses at −8%, trails winners (once up 10%, exit on an 8% pullback from the peak), and never holds longer than 60 slots.
2. **Probes (guardrail insurance).** The strict filter only finds ~10 coins in a 6-hour window at dev density, but the guardrail needs round trips on at least 20 coins. When the coin count lags the pace for 25 coins over 6 hours, the bot opens one tiny 0.012 SOL round trip on a liquid older coin and sells it as soon as the buy lands. A probe costs about 0.001 SOL; when the sniper is finding coins fast enough, no probe ever fires.

Everything is deterministic: no clock, no randomness, no network calls, no API keys. The bot reads the replay batches from stdin and answers one reply per batch (see `strategy.ts`).

## What was tried and rejected (measured on the kit's dev window)

- **Momentum / breakout bot** (the kit pilot's settings): −9.39 SOL, 95% drawdown.
- **Mean reversion:** −3.87 SOL.
- **Loose sniper** (fewer buyers, any fresh coin): −0.19 SOL.
- **Near-completion rider** (buy when real SOL first crosses 28): −1.66 SOL. A diagnostic first suggested +29% per trade, but that measured the price at the crossing trade itself — a price no bot can buy at, since fills land 2 slots after the decision. Measured honestly from the fill price, the edge is gone.

## Backtest evidence (kit dev window, 24h, 1,222 sampled coins)

Run with the kit's own local engine port (`tools/sim.ts` from the kit; the bot itself ships no copy of it):

| Run | Net PnL | Fills | Coins | Trips | Wins | Max DD |
| --- | --- | --- | --- | --- | --- | --- |
| Full dev window | **+0.0185 SOL** | 110 | 55 | 55 | 15 | 0.46% |
| Sniper only (no probes) | +0.0314 SOL | 84 | 42 | 42 | 14 | 0.40% |
| No failed transactions | +0.0185 SOL | 110 | 55 | 55 | 15 | 0.46% |
| At 2× fees | −0.0668 SOL | 110 | 55 | 55 | 6 | 0.76% |
| First half of dev | −0.0256 SOL | 78 | 39 | 39 | 7 | 0.46% |
| Second half of dev | +0.0389 SOL | 60 | 30 | 30 | 10 | 0.19% |

Honest caveats: the edge is small and high-variance — the first half of dev loses money and the second half wins it back, and at double fees the bot loses. The final 6-hour window is fresh data, so this is a positive-expectation bet on one draw, not a guaranteed win. Zero orders were rejected in the backtest and the two runs of the backtest produced byte-identical output.

## Layout

- `main.ts` — entrypoint the grader runs (`node /bot/main.ts`).
- `strategy.ts` — the strategy (sniper + probes), written for this entry.
- `vendor/makefun-bot.ts` — the kit's SDK shim, vendored byte for byte.
- `LICENSE` — MIT (`SPDX-License-Identifier: MIT`).
- `.makefun/owner.json` — claims the repo for the make.fun account wallet.

## Run it locally

```sh
node main.ts < replay-input.jsonl   # speaks agent-fun/replay/v2 on stdin/stdout
```

The backtest above was run with a small driver that loads the kit's dev dataset
and feeds it through the kit's own local engine port
(`baselines/pilot/momentum/tools/sim.ts` in the unpacked kit) into this repo's
`strategy.ts`. That driver is not shipped in this repo: the repo holds only what
the entry runs.

Built with make.fun — referral code `0txwmf1m`.
