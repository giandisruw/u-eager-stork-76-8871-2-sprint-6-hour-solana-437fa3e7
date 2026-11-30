// Early-launch sniper for the $2 Sprint: 6-Hour Solana Memecoin Paper-Trading Bot.
// The grader runs `node /bot/main.ts`; the strategy lives in strategy.ts and the SDK
// shim is the kit's sdk/ts/makefun-bot.ts, vendored byte for byte in vendor/.
// See strategy.ts for the idea and README.md for the backtest evidence.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
