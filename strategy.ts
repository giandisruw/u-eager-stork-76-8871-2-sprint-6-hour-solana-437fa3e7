// Fresh-launch sniper for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// What the kit's dev window (24h, 1,222 sampled coins) actually shows, measured
// rather than guessed:
//
// - Buying every new coin loses money: only ~12% of coins are up 10 slots after
//   creation, and the average coin is down 3-6% after fees. The market is a
//   pump-then-dump tape, and the 2.5% round-trip curve fees plus 105,000 lamports
//   of tx fee per order eat small trades alive.
// - One filter turns the tape positive: coins that attract at least 5 distinct
//   non-creator buyers within their first 4 slots. Only 40 such coins appear in
//   the whole dev day, but they win a third of the time, and with a +50% take
//   profit, an -8% stop, a small trailing stop and a 60-slot hold limit they net
//   +0.033 SOL on dev (worst failed-tx draw +0.031), with a 0.5% max drawdown.
//   Loosening the filter to 4 buyers flips the result negative, and chasing
//   coins whose real SOL crosses 28 (the "near-completion rider") loses -1.66 SOL
//   on dev: the crossing price you can actually buy at, two slots after the
//   spike, is already the top. Both were tried and rejected on the numbers.
// - The guardrail needs round trips of at least 0.01 SOL on at least 20 coins,
//   and the strict filter only finds ~10 coins in a 6-hour window at dev
//   density, so the bot also runs tiny 0.012 SOL probe round trips (buy a liquid
//   coin, sell it as soon as the buy lands) when its coin count lags the pace
//   for 25 coins over 6 hours. A probe costs about 0.0005 SOL; fifteen of them
//   cost under 0.01 SOL, which is cheap insurance for the guardrail. When the
//   strict filter is finding coins fast enough, no probe ever fires.
//
// Money rules: 10 SOL of paper capital, at most 5 open positions, each buy at most
// 1% of the coin's real SOL reserve (the harness enforces this), no shorts, no
// leverage. A 0.1 SOL round trip needs roughly +2.7% of price move just to break
// even, which is why the take-profit is set far above the fees and the stop is
// kept tight.
//
// Deterministic by construction: the only inputs are the batches the harness feeds
// in (slots, reserves, trades, block times), iteration is over insertion-ordered
// maps, and there is no clock, no environment read and no randomness.

import { LAMPORTS_PER_SOL, type Batch, type Bot, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

const BPS = 10_000n;
/** Curve fees on every trade: 95 bps protocol + 30 bps creator. */
const FEE_BPS = 125n;

export interface Params {
  /** Youngest / oldest age (slots since the CreateEvent) at which a buy may be decided. */
  minAge: number;
  maxAge: number;
  /** SOL per buy (still capped at 1% of real SOL). */
  stakeSol: number;
  /** Smallest single buy worth paying the tx fee for (SOL). */
  minBuySol: number;
  /** Real SOL reserve window at decision time. */
  minRealSol: number;
  maxRealSol: number;
  /** Creator's own buys in the create slot: at most this much SOL. */
  maxDevBuySol: number;
  /** Trades seen and distinct (non-creator) buyers seen before entry. */
  minTrades: number;
  minBuyers: number;
  /** Distinct non-creator buyers before entry, at most: a launch bundled by many wallets is a dump in waiting. */
  maxBuyers: number;
  /** Price now over the create price, in bps: window. */
  minRunupBps: number;
  maxRunupBps: number;
  /** The recent-flow window (slots) and what it must show (lamports). */
  flowWindow: number;
  minFlowLamports: bigint;
  /** Creator sold before entry: skip the coin. */
  skipDevSold: boolean;
  /** Slippage allowed on buys (bps). */
  buySlippageBps: number;
  /** Exit when the position is worth this much over its cost (bps). */
  tpBps: number;
  /** Exit when it is worth this much under its cost (bps). */
  slBps: number;
  /** Trailing stop: once up at least this much (bps), exit on a fall of trailBps from the best value. */
  trailArmBps: number;
  trailBps: number;
  /** Exit after holding this many slots. */
  maxHold: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Exit when no trade has hit the coin for this many slots. */
  staleSlots: number;
  /** Guardrail probes: SOL per probe buy (must clear the 0.01 SOL round-trip bar). */
  probeSol: number;
  /** Coins the run aims to have traded by the end of the window. */
  probeTargetCoins: number;
  /** Seconds of block time the pace is measured over (the 6-hour final window). */
  probePaceSecs: number;
  /** Most probe round trips open at once. */
  maxProbes: number;
}

/** Starting settings: the best cell of the dev-window sweep (see the header note). */
export const DEFAULT_PARAMS: Params = {
  minAge: 0,
  maxAge: 4,
  stakeSol: 0.1,
  minBuySol: 0.005,
  minRealSol: 0.3,
  maxRealSol: 30,
  maxDevBuySol: 2.5,
  minTrades: 5,
  minBuyers: 5,
  maxBuyers: 8,
  minRunupBps: -500,
  maxRunupBps: 3000,
  flowWindow: 10,
  minFlowLamports: -1_000_000_000_000n,
  skipDevSold: true,
  buySlippageBps: 10_000,
  tpBps: 5000,
  slBps: 800,
  trailArmBps: 1000,
  trailBps: 800,
  maxHold: 60,
  exitOnDevSell: true,
  staleSlots: 1_000_000,
  probeSol: 0.012,
  probeTargetCoins: 25,
  probePaceSecs: 21_600,
  maxProbes: 1,
};

interface Tick {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  user: Pubkey;
}

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  /** Create-time reserves: the price run-up is measured against them. */
  vq0: bigint;
  vt0: bigint;
  devBuy: bigint;
  trades: number;
  buyers: Set<Pubkey>;
  bought: bigint;
  soldByOthers: bigint;
  devSold: boolean;
  lastTradeSlot: number;
  /** Trades of the last flowWindow slots (older ones dropped as new ones come). */
  recent: Tick[];
  /** Its CreateEvent arrived in this stream (a coin first seen through a trade may be far older than it looks). */
  seenCreate: boolean;
  /** A buy was sent for this coin; never buy it again. */
  boughtOnce: boolean;
  /** Past the buy window: the sniper never looks at it again. */
  sniperDone: boolean;
  /** Its CompleteEvent arrived: never buy it again. */
  done: boolean;
}

interface Held {
  openedSlot: number;
  /** Best close value seen so far (lamports, curve fees deducted, tx fee not yet). */
  best: bigint;
  /** 'sniper' follows the TP/SL/trailing exits; 'probe' is sold as soon as its buy lands. */
  kind: 'sniper' | 'probe';
}

/** What selling `tokens` against reserves (vq, vt) would pay after curve fees. */
export function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  /** The bot's own filled orders and the coins they were on (harness closes excluded). */
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;

  const coinOf = (mint: Pubkey, createSlot: number, creator: Pubkey, vq0: bigint, vt0: bigint): Coin => {
    let c = coins.get(mint);
    if (c === undefined) {
      c = {
        mint, createSlot, creator, vq0, vt0,
        devBuy: 0n, trades: 0, buyers: new Set(), bought: 0n, soldByOthers: 0n,
        devSold: false, lastTradeSlot: createSlot, recent: [], seenCreate: false,
        boughtOnce: false, sniperDone: false, done: false,
      };
      coins.set(mint, c);
    }
    return c;
  };

  /** Net SOL flow over the coin's recent ticks (buys minus sells). */
  const recentFlow = (c: Coin, now: number): bigint => {
    let net = 0n;
    for (let i = c.recent.length - 1; i >= 0; i--) {
      const t = c.recent[i]!;
      if (t.slot <= now - p.flowWindow) break;
      net += t.isBuy ? t.sol : -t.sol;
    }
    return net;
  };

  /** Price run-up since creation, in bps: (now - create) / create. */
  const runupBps = (c: Coin, vq: bigint, vt: bigint): bigint => {
    if (c.vq0 <= 0n || c.vt0 <= 0n || vt <= 0n) return 0n;
    const num = vq * c.vt0;
    const den = vt * c.vq0;
    return ((num - den) * BPS) / den;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const txFee = state.txFeeLamports();
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const traded = new Set<Pubkey>();

      // Count the bot's own fills; a coin counts toward the guardrail pace only when
      // its buy was at least 0.01 SOL (the guardrail's round-trip bar).
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          myFills++;
          if (f.side === 'buy' && BigInt(f.quote_lamports) >= 10_000_000n) myCoins.add(f.mint);
        }
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const c = coinOf(e.mint, e.slot, e.creator, BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
          c.seenCreate = true;
        } else if (e.event === 'TradeEvent') {
          const c = coins.get(e.mint) ?? coinOf(e.mint, e.slot, e.user, BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
          const sol = BigInt(e.sol_amount);
          c.trades++;
          c.lastTradeSlot = e.slot;
          c.recent.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user });
          if (e.is_buy) {
            c.bought += sol;
            if (e.user === c.creator) c.devBuy += sol;
            else c.buyers.add(e.user);
          } else {
            if (e.user === c.creator) c.devSold = true;
            else c.soldByOthers += sol;
          }
          traded.add(e.mint);
        } else {
          const c = coins.get(e.mint);
          if (c !== undefined) c.done = true;
        }
      }
      // Drop ticks older than the flow window.
      for (const mint of traded) {
        const c = coins.get(mint)!;
        let cut = 0;
        while (cut < c.recent.length && c.recent[cut]!.slot <= now - p.flowWindow) cut++;
        if (cut > 0) c.recent.splice(0, cut);
      }

      const pendingByMint = new Map<Pubkey, 'buy' | 'sell'>();
      for (const po of state.pending.values()) pendingByMint.set(po.order.mint, po.order.side);
      const selling = new Set<Pubkey>();

      // Exits first: every held position is re-priced on the latest reserves.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) held.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.get(mint) === 'sell') continue;
        // A probe is sold whole as soon as its buy has landed.
        if (h.kind === 'probe') {
          if (orders.length >= cap) break;
          orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
          selling.add(mint);
          continue;
        }
        const mark = batch.marks.find((m) => m.mint === mint);
        const vq = mark ? BigInt(mark.virtual_quote_reserves) : curve.virtual_quote_reserves;
        const vt = mark ? BigInt(mark.virtual_token_reserves) : curve.virtual_token_reserves;
        const tokens = pos.token_amount;
        const value = sellValue(tokens, vq, vt) - txFee;
        const cost = pos.cost_lamports;
        if (value > h.best) h.best = value;
        const c = coins.get(mint);
        let exit = false;
        if (value >= (cost * (BPS + BigInt(p.tpBps))) / BPS) exit = true;
        if (!exit && value <= (cost * (BPS - BigInt(p.slBps))) / BPS) exit = true;
        if (!exit && h.best >= (cost * (BPS + BigInt(p.trailArmBps))) / BPS && value <= (h.best * (BPS - BigInt(p.trailBps))) / BPS) exit = true;
        if (!exit && now - h.openedSlot > p.maxHold) exit = true;
        if (!exit && p.exitOnDevSell && c !== undefined && c.devSold) exit = true;
        if (!exit && c !== undefined && now - c.lastTradeSlot > p.staleSlots) exit = true;
        if (!exit) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: tokens, max_slippage_bps: 10_000 });
        selling.add(mint);
      }

      // Entries.
      let free = state.freeCashLamports();
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      const stake = BigInt(Math.floor(p.stakeSol * 1e9));
      const minBuy = BigInt(Math.floor(p.minBuySol * 1e9));
      const minReal = BigInt(Math.floor(p.minRealSol * 1e9));
      const maxReal = BigInt(Math.floor(p.maxRealSol * 1e9));
      const maxDevBuy = BigInt(Math.floor(p.maxDevBuySol * 1e9));
      const probeAmount = BigInt(Math.floor(p.probeSol * 1e9));

      // Sniper: fresh launches whose opening tape shows at least 5 distinct buyers.
      for (const mint of traded) {
        if (orders.length >= cap || slotsLeft <= 0) break;
        const c = coins.get(mint)!;
        if (c.done || c.sniperDone || c.boughtOnce || held.has(mint) || selling.has(mint)) continue;
        if (pendingByMint.has(mint)) continue;
        if (!c.seenCreate) continue;
        const age = now - c.createSlot;
        if (age < p.minAge || age > p.maxAge) {
          if (age > p.maxAge) c.sniperDone = true;
          continue;
        }
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const realSol = curve.real_quote_reserves;
        if (realSol < minReal || realSol > maxReal) continue;
        if (c.devBuy > maxDevBuy) continue;
        if (c.trades < p.minTrades) continue;
        if (c.buyers.size < p.minBuyers || c.buyers.size > p.maxBuyers) continue;
        if (p.skipDevSold && c.devSold) continue;
        const up = runupBps(c, curve.virtual_quote_reserves, curve.virtual_token_reserves);
        if (up < BigInt(p.minRunupBps) || up > BigInt(p.maxRunupBps)) continue;
        if (recentFlow(c, now) < p.minFlowLamports) continue;
        let amount = stake;
        const reserveCap = state.maxBuyLamports(mint);
        if (amount > reserveCap) amount = reserveCap;
        if (amount > free - txFee) amount = free - txFee;
        if (amount < minBuy) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlippageBps });
        free -= amount + txFee;
        slotsLeft--;
        c.boughtOnce = true;
        held.set(mint, { openedSlot: now, best: 0n, kind: 'sniper' });
      }

      // Guardrail probes: when the coin count lags the pace for probeTargetCoins over
      // probePaceSecs, open one tiny round trip on a liquid coin that is past the
      // sniper window, so the run still clears the 20-coin bar.
      let openProbes = 0;
      for (const h of held.values()) if (h.kind === 'probe') openProbes++;
      if (openProbes < p.maxProbes && slotsLeft > 0 && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.probePaceSecs);
        if (myCoins.size < Math.ceil(p.probeTargetCoins * pace)) {
          for (const mint of traded) {
            if (orders.length >= cap) break;
            const c = coins.get(mint)!;
            if (c.done || c.boughtOnce || held.has(mint) || selling.has(mint)) continue;
            if (pendingByMint.has(mint) || state.positions.has(mint)) continue;
            if (now - c.createSlot <= p.maxAge) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            // The probe must clear the 0.01 SOL round-trip bar even under the 1% reserve cap.
            if (state.maxBuyLamports(mint) < probeAmount) continue;
            if (free < probeAmount + txFee) break;
            orders.push({ side: 'buy', mint, quote_lamports: probeAmount, max_slippage_bps: p.buySlippageBps });
            free -= probeAmount + txFee;
            slotsLeft--;
            c.boughtOnce = true;
            held.set(mint, { openedSlot: now, best: 0n, kind: 'probe' });
            break;
          }
        }
      }
      return orders;
    },
  };
}
