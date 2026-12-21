// Pump.fun 6H Paper Sprint entry: strict early-momentum scalping + guardrail filler.
//
// What the dev data taught (see README): chasing momentum on established coins loses
// steadily to the ~2.5% round-trip curve fees. The only near-breakeven-or-better pocket
// was small clips on young coins (real reserve 0.8-8 SOL) where demand is broad and
// retail-sized (>=12 distinct buyers, >=75% buy share by SOL and >=80% by count over
// the last 20 trades, average buy <=0.3 SOL -- a whale-dominated tape was the main
// loser) and the burst is young (price +3%..+60% over those trades, not extended vs
// ~100 trades ago). Exits let winners run (+100% take-profit, trailing stop arming at
// +10% with a 5% gap) but cut fast on stop-loss / sell-flow reversal / time stop.
// A separate filler sleeve paces completed >=0.01 SOL round trips toward 23 over the
// first ~5 hours (the guardrail needs 20 distinct mints in the 6h final window) using
// tiny 0.0105 SOL clips on the most liquid coin available (real reserve >=20 SOL,
// relaxing late so the guardrail cannot stall), sold almost immediately -- holding
// filler for 45s was a steady bleed as the touched coin kept drifting down. It only
// fires when the momentum sleeve is behind pace.
//
// Deterministic: decisions depend only on batch contents (event timestamps, reserves,
// fills). No clock, no RNG, no network; candidate iteration is sorted by mint.

import { runBot, type OrderInput } from './vendor/makefun-bot.ts';

// momentum sleeve
const MIN_REAL_RESERVE = 0.8; // SOL
const MAX_REAL_RESERVE = 8.0; // SOL
const FLOW_WINDOW = 20;
const MIN_BUY_SHARE = 0.75;
const MIN_BUY_COUNT_SHARE = 0.8;
const MAX_AVG_BUY_SOL = 0.3;
const MIN_DISTINCT_BUYERS = 12;
const MIN_RUN = 0.03;
const MAX_RUN = 0.6;
const MAX_EXTENSION = 2.5;
const STAKE_SOL = 0.08; // usually bound by the 1%-of-reserve cap
const MIN_STAKE_SOL = 0.011;
const BUY_SLIPPAGE_BPS = 300;
const SELL_SLIPPAGE_BPS = 1500;
const TAKE_PROFIT = 1.0;
const STOP_LOSS = -0.12;
const TRAIL_ARM = 0.1;
const TRAIL_GAP = 0.05;
const TIME_STOP_SEC = 1200;
const REENTRY_COOLDOWN_SEC = 1200;
// filler sleeve
const FILLER_SOL = 0.0105;
const FILLER_MIN_RESERVE = 20; // SOL, for low price impact; relaxed late (see below)
const FILLER_HOLD_SEC = 2; // from buy decision; sell as soon as the fill lands
const FILLER_TARGET = 23;
const FILLER_PACE_PER_HOUR = 5;
const FILLER_MIN_GAP_SEC = 30;
const FILLER_BUY_SLIPPAGE_BPS = 1000;

interface Tick {
  ts: number;
  price: number;
  isBuy: boolean;
  sol: number;
  user: string;
}

const ticks = new Map<string, Tick[]>();
const lastExitTs = new Map<string, number>();
const peakRatio = new Map<string, number>();
const sellPending = new Set<string>();
const roundTripDone = new Set<string>();
const buySpentSol = new Map<string, number>();
const fillerMints = new Set<string>();
const entryTs = new Map<string, number>();
let firstTs = -1;
let lastFillerTs = -1e9;

await runBot({
  onBatch(state, batch) {
    const orders: OrderInput[] = [];
    const tx = state.txFeeLamports();
    let free = state.freeCashLamports();
    let committed = state.committedPositionCount();
    const maxOrders = state.hello.caps.max_orders_per_batch;
    const maxPositions = state.hello.caps.max_open_positions;
    let nowTs = -1;

    const touched = new Set<string>();
    for (const e of batch.events) {
      const ets = Number(BigInt(e.timestamp));
      if (ets > nowTs) nowTs = ets;
      if (e.event !== 'TradeEvent') continue;
      const vq = Number(BigInt(e.virtual_quote_reserves));
      const vt = Number(BigInt(e.virtual_token_reserves));
      if (vt <= 0) continue;
      let t = ticks.get(e.mint);
      if (!t) {
        t = [];
        ticks.set(e.mint, t);
      }
      t.push({
        ts: ets,
        price: vq / vt,
        isBuy: e.is_buy,
        sol: Number(BigInt(e.sol_amount)) / 1e9,
        user: e.user,
      });
      if (t.length > 200) t.splice(0, t.length - 200);
      touched.add(e.mint);
    }
    if (nowTs < 0) return orders;
    if (firstTs < 0) firstTs = nowTs;

    for (const f of batch.fills) {
      if (f.status === 'filled' && f.side === 'buy') {
        buySpentSol.set(f.mint, (buySpentSol.get(f.mint) ?? 0) + Number(BigInt(f.quote_lamports)) / 1e9);
      }
      if (f.side === 'sell') {
        sellPending.delete(f.mint);
        if (f.status === 'filled') {
          lastExitTs.set(f.mint, nowTs);
          peakRatio.delete(f.mint);
          if ((buySpentSol.get(f.mint) ?? 0) >= 0.01) roundTripDone.add(f.mint);
        }
      }
    }

    // ---- exits ----
    for (const mint of [...state.positions.keys()].sort()) {
      if (orders.length >= maxOrders) break;
      const pos = state.positions.get(mint)!;
      const curve = state.curves.get(mint);
      if (!curve || curve.complete || sellPending.has(mint) || pos.token_amount <= 0n) continue;
      const t = ticks.get(mint) ?? [];
      let exit = false;
      if (fillerMints.has(mint)) {
        exit = fillerAge(mint, nowTs) >= FILLER_HOLD_SEC;
      } else {
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const costPerToken = Number(pos.cost_lamports) / Number(pos.token_amount);
        const ratio = price / costPerToken - 1;
        const peak = Math.max(peakRatio.get(mint) ?? 0, ratio);
        peakRatio.set(mint, peak);
        const recent = t.slice(-10);
        let sellFlow = false;
        if (recent.length >= 10) {
          const bs = recent.filter((x) => x.isBuy).reduce((a, x) => a + x.sol, 0);
          const ss = recent.filter((x) => !x.isBuy).reduce((a, x) => a + x.sol, 0);
          sellFlow = ss > bs;
        }
        exit =
          ratio >= TAKE_PROFIT ||
          ratio <= STOP_LOSS ||
          (peak >= TRAIL_ARM && ratio <= peak - TRAIL_GAP) ||
          sellFlow ||
          nowTs - entryDecisionTs(mint) >= TIME_STOP_SEC;
      }
      if (exit) {
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: SELL_SLIPPAGE_BPS });
        sellPending.add(mint);
        committed -= 1;
      }
    }

    // ---- momentum entries ----
    for (const mint of [...touched].sort()) {
      if (orders.length >= maxOrders || committed >= maxPositions) break;
      if (state.positions.has(mint)) continue;
      let pending = false;
      for (const p of state.pending.values()) if (p.order.mint === mint) pending = true;
      if (pending) continue;
      const curve = state.curves.get(mint);
      if (!curve || curve.complete) continue;
      if (nowTs - (lastExitTs.get(mint) ?? -1e9) < REENTRY_COOLDOWN_SEC) continue;
      const realReserve = Number(curve.real_quote_reserves) / 1e9;
      if (realReserve < MIN_REAL_RESERVE || realReserve > MAX_REAL_RESERVE) continue;
      const t = ticks.get(mint) ?? [];
      if (t.length < FLOW_WINDOW) continue;
      const win = t.slice(-FLOW_WINDOW);
      const buySol = win.filter((x) => x.isBuy).reduce((a, x) => a + x.sol, 0);
      const sellSol = win.filter((x) => !x.isBuy).reduce((a, x) => a + x.sol, 0);
      if (buySol + sellSol <= 0) continue;
      if (buySol / (buySol + sellSol) < MIN_BUY_SHARE) continue;
      const buyTrades = win.filter((x) => x.isBuy);
      if (buyTrades.length / FLOW_WINDOW < MIN_BUY_COUNT_SHARE) continue;
      if (buySol / buyTrades.length > MAX_AVG_BUY_SOL) continue;
      const buyers = new Set(buyTrades.map((x) => x.user));
      if (buyers.size < MIN_DISTINCT_BUYERS) continue;
      const run = win[win.length - 1].price / win[0].price - 1;
      if (run < MIN_RUN || run > MAX_RUN) continue;
      const ref = t[Math.max(0, t.length - 100)];
      if (win[win.length - 1].price / ref.price > MAX_EXTENSION) continue;
      const cap = state.maxBuyLamports(mint);
      const stake = BigInt(Math.floor(STAKE_SOL * 1e9));
      const amount = stake < cap ? stake : (cap * 95n) / 100n;
      if (amount < BigInt(Math.floor(MIN_STAKE_SOL * 1e9))) continue;
      if (free < amount + tx) continue;
      orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: BUY_SLIPPAGE_BPS });
      free -= amount + tx;
      committed += 1;
      entryTs.set(mint, nowTs);
      peakRatio.set(mint, 0);
    }

    // ---- guardrail filler ----
    const elapsedHours = (nowTs - firstTs) / 3600;
    let have = roundTripDone.size;
    for (const mint of state.positions.keys()) {
      if (!roundTripDone.has(mint) && (buySpentSol.get(mint) ?? 0) >= 0.01) have += 1;
    }
    const want = Math.min(FILLER_TARGET, Math.floor(elapsedHours * FILLER_PACE_PER_HOUR) + 2);
    if (
      have < want &&
      committed < maxPositions &&
      nowTs - lastFillerTs >= FILLER_MIN_GAP_SEC &&
      orders.length < maxOrders
    ) {
      // Relax the liquidity floor late in the window so a quiet final stretch
      // cannot stall the guardrail count.
      const minReserve =
        elapsedHours >= 5 ? 5 : elapsedHours >= 4 ? 10 : FILLER_MIN_RESERVE;
      let best: string | null = null;
      let bestReserve = 0;
      for (const mint of [...touched].sort()) {
        if (state.positions.has(mint) || roundTripDone.has(mint)) continue;
        if ((buySpentSol.get(mint) ?? 0) > 0) continue;
        let pending = false;
        for (const p of state.pending.values()) if (p.order.mint === mint) pending = true;
        if (pending) continue;
        const curve = state.curves.get(mint);
        if (!curve || curve.complete) continue;
        const realReserve = Number(curve.real_quote_reserves) / 1e9;
        if (realReserve < minReserve) continue;
        if (realReserve > bestReserve) {
          bestReserve = realReserve;
          best = mint;
        }
      }
      if (best !== null) {
        const amount = BigInt(Math.floor(FILLER_SOL * 1e9));
        if (free >= amount + tx) {
          orders.push({ side: 'buy', mint: best, quote_lamports: amount, max_slippage_bps: FILLER_BUY_SLIPPAGE_BPS });
          fillerMints.add(best);
          entryTs.set(best, nowTs);
          lastFillerTs = nowTs;
          committed += 1;
        }
      }
    }
    return orders;
  },
});

function entryDecisionTs(mint: string): number {
  return entryTs.get(mint) ?? firstTs;
}
function fillerAge(mint: string, nowTs: number): number {
  return nowTs - (entryTs.get(mint) ?? nowTs);
}
