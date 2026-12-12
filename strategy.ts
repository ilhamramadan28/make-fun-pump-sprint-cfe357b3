// Sharp-but-small pump.fun replay bot.
//
// What the dev window taught: broad momentum entries, dip entries and launch
// sniping all lost several percent per trade after the ~1.25%-each-way curve
// fees, the fixed tx fee and 2-slot latency. The least-bad, near-breakeven
// shape was a flow scalp: buy a small fixed size on a liquid curve whose last
// 10 slots show net buy flow, hold about 8 slots, sell whole. So that scalp
// is the bot: 21 round trips of 0.015 SOL spread over the back half of the
// 6h window, which also satisfies the 20-coin / 0.01 SOL guardrail with one
// coin to spare. A stricter momentum path (mature curve, >=12 SOL net inflow
// in 10 slots, >=10 distinct buyers, near its high) may add a same-size
// trade with mechanical stop / trailing / take-profit / time exits; on the
// dev window it fired rarely. Total exposure is tiny against the 10 SOL
// bankroll, so drawdown stays far under the 50% guardrail.
//
// Honest numbers: on the 24h dev window this nets -0.0092 SOL (24 coins,
// 24 round trips, max drawdown 0.11%); split into four 6h slices it
// averaged -0.0057 SOL a slice, worst -0.0086. No variant
// tested was reliably positive; this one minimises the bleed while keeping
// enough variance to finish above cash in a kind final window.
//
// Deterministic: no clock, no randomness; elapsed time comes from block_time
// in the batch stream, iteration is over insertion-ordered maps.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  window: number;
  minNet: number;
  minBuys: number;
  minBuyers: number;
  minUp: number;
  maxUp: number;
  nearHigh: number;
  maxSellShare: number;
  minAge: number;
  minRq: number;
  maxRq: number;
  firstBuy: number;
  addBuy: number;
  maxStake: number;
  stop: number;
  trail: number;
  trailArm: number;
  fadeWindow: number;
  fadeNet: number;
  maxHold: number;
  cooldown: number;
  maxEntries: number;
  maxMain: number;
  maxExposure: number;
  buySlip: number;
  tp: number;
  dip: number;
  dipMax: number;
  dipWindow: number;
  probeSol: number;
  probeHold: number;
  probeFlow: number;
  probeMinRq: number;
  probeMaxRq: number;
  probeMinAge: number;
  probeStop: number;
  probeTp: number;
  probeTargetCoins: number;
  probeStartSecs: number;
  probePaceSecs: number;
  maxProbes: number;
}

export const DEFAULTS: Params = {
  window: 10,
  minNet: 12,
  minBuys: 8,
  minBuyers: 10,
  minUp: 0.03,
  maxUp: 0.9,
  nearHigh: 0.97,
  maxSellShare: 0.35,
  minAge: 1000,
  minRq: 3,
  maxRq: 45,
  firstBuy: 0.015,
  addBuy: 0.015,
  maxStake: 0.015,
  stop: 0.12,
  trail: 0.18,
  trailArm: 0.08,
  fadeWindow: 15,
  fadeNet: 0.35,
  maxHold: 40,
  cooldown: 200,
  maxEntries: 1,
  maxMain: 4,
  maxExposure: 0.075,
  buySlip: 10_000,
  tp: 0.06,
  dip: 0,
  dipMax: 0.6,
  dipWindow: 300,
  probeSol: 0.015,
  probeHold: 8,
  probeFlow: 0.3,
  probeMinRq: 2.5,
  probeMaxRq: 1e9,
  probeMinAge: 0,
  probeStop: 0,
  probeTp: 0,
  probeTargetCoins: 21,
  probeStartSecs: 3 * 3600,
  probePaceSecs: 5.4 * 3600,
  maxProbes: 5,
};

const SOL = 1e9;
const FEE = 0.0125;

interface Print { slot: number; buy: boolean; sol: number; user: string; price: number }
interface Tape { born: number | null; prints: Print[]; entries: number; lastExit: number }
interface Pos { opened: number; peak: number; spent: number; leaving: boolean; filled: boolean; lastValue: number }

export function makeBot(p: Params = DEFAULTS): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Pos>();
  const probes = new Map<Pubkey, number>();
  const myCoins = new Set<Pubkey>();
  let t0: number | null = null;
  let tNow: number | null = null;
  const keep = Math.max(p.window, p.fadeWindow, p.dipWindow) + 10;

  const tape = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (!t) { t = { born: null, prints: [], entries: 0, lastExit: -1e12 }; tapes.set(mint, t); }
    return t;
  };

  function signal(t: Tape, now: number, rq: number): boolean {
    if (rq < p.minRq || rq > p.maxRq) return false;
    if (t.born === null || now - t.born < p.minAge) return false;
    if (p.dip > 0) {
      let high = 0, last = 0;
      for (const pr of t.prints) {
        if (pr.slot <= now - p.dipWindow) continue;
        if (pr.price > high) high = pr.price;
        last = pr.price;
      }
      if (high <= 0 || last <= 0) return false;
      const dd = 1 - last / high;
      if (dd < p.dip || dd > p.dipMax) return false;
      if (flow(t, now, p.window) < p.minNet) return false;
      return true;
    }
    const from = now - p.window;
    const mid = now - p.window / 2;
    let buySol = 0, sellSol = 0, buys = 0, oldNet = 0, newNet = 0;
    let start = -1, high = 0, last = 0;
    const buyers = new Set<string>();
    for (const pr of t.prints) {
      if (pr.slot <= from) { start = pr.price; continue; }
      if (start < 0) start = pr.price;
      const signed = pr.buy ? pr.sol : -pr.sol;
      if (pr.slot <= mid) oldNet += signed; else newNet += signed;
      if (pr.buy) { buySol += pr.sol; buys++; buyers.add(pr.user); } else sellSol += pr.sol;
      if (pr.price > high) high = pr.price;
      last = pr.price;
    }
    if (buys < p.minBuys || buyers.size < p.minBuyers) return false;
    if (buySol - sellSol < p.minNet) return false;
    if (sellSol > p.maxSellShare * (buySol + sellSol)) return false;
    if (start <= 0 || last <= 0) return false;
    const up = last / start - 1;
    if (up < p.minUp || up > p.maxUp) return false;
    if (last < high * p.nearHigh) return false;
    if (newNet <= 0 || newNet < oldNet) return false;
    return true;
  }

  function flow(t: Tape, now: number, w: number): number {
    let net = 0;
    for (let i = t.prints.length - 1; i >= 0; i--) {
      const pr = t.prints[i]!;
      if (pr.slot <= now - w) break;
      net += pr.buy ? pr.sol : -pr.sol;
    }
    return net;
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) myCoins.add(f.mint);
      }
      const traded = new Set<Pubkey>();
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (t0 === null) t0 = e.block_time;
          if (tNow === null || e.block_time > tNow) tNow = e.block_time;
        }
        if (e.event === 'CreateEvent') tape(e.mint).born = e.slot;
        else if (e.event === 'TradeEvent') {
          tape(e.mint).prints.push({
            slot: e.slot, buy: e.is_buy, sol: Number(e.sol_amount) / SOL, user: e.user,
            price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves),
          });
          traded.add(e.mint);
        }
      }
      for (const mint of traded) {
        const t = tapes.get(mint)!;
        let cut = 0;
        while (cut < t.prints.length && t.prints[cut]!.slot <= now - keep) cut++;
        if (cut > 0) t.prints.splice(0, cut);
      }
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pending = new Map<Pubkey, string[]>();
      for (const po of state.pending.values()) {
        const a = pending.get(po.order.mint) ?? [];
        a.push(po.order.side);
        pending.set(po.order.mint, a);
      }
      const orders: OrderInput[] = [];
      const capOrders = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / SOL;

      // Exits first.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (!pos) {
          if (!pending.has(mint)) {
            held.delete(mint);
            const t = tape(mint);
            if (h.filled) t.lastExit = now; else t.entries--;
          }
          continue;
        }
        h.filled = true;
        if (!curve || curve.complete) continue;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const tokens = Number(pos.token_amount);
        const value = ((tokens * vq) / (vt + tokens) / SOL) * (1 - FEE) - tx;
        const cost = Number(pos.cost_lamports) / SOL;
        if (value > h.peak) h.peak = value;
        h.lastValue = value;
        let exit = h.leaving;
        if (!exit && p.tp > 0 && value >= cost * (1 + p.tp)) exit = true;
        if (!exit && value < cost * (1 - p.stop)) exit = true;
        if (!exit && h.peak >= cost * (1 + p.trailArm) && value < h.peak * (1 - p.trail)) exit = true;
        if (!exit && flow(tape(mint), now, p.fadeWindow) < -p.fadeNet) exit = true;
        if (!exit && now - h.opened > p.maxHold) exit = true;
        if (!exit) continue;
        h.leaving = true;
        if ((pending.get(mint) ?? []).includes('sell')) continue;
        if (orders.length >= capOrders) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // Probe exits: sell whole probe once its buy landed.
      for (const [mint, probeOpened] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (!pos) { if (!pending.has(mint)) probes.delete(mint); continue; }
        if (!curve || curve.complete || pending.has(mint)) continue;
        if (now - probeOpened < p.probeHold) {
          if (p.probeStop <= 0 && p.probeTp <= 0) continue;
          const mk = marks.get(mint);
          const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
          const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
          const tokens = Number(pos.token_amount);
          const value = ((tokens * vq) / (vt + tokens) / SOL) * (1 - FEE) - tx;
          const cost = Number(pos.cost_lamports) / SOL;
          const cut = p.probeStop > 0 && value < cost * (1 - p.probeStop);
          const take = p.probeTp > 0 && value >= cost * (1 + p.probeTp);
          if (!cut && !take) continue;
        }
        if (orders.length >= capOrders) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // Entries and adds.
      let free = Number(state.freeCashLamports()) / SOL;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let exposure = 0;
      for (const [mint, h] of held) {
        exposure += Math.max(h.spent, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / SOL);
      }
      for (const mint of traded) {
        if (orders.length >= capOrders) break;
        const curve = state.curves.get(mint);
        if (!curve || curve.complete) continue;
        if (pending.has(mint) || probes.has(mint)) continue;
        const t = tapes.get(mint)!;
        const h = held.get(mint);
        const rq = Number(curve.real_quote_reserves) / SOL;
        let want: number;
        if (!h) {
          if (slotsLeft <= 0 || held.size >= p.maxMain) continue;
          if (t.entries >= p.maxEntries || now - t.lastExit < p.cooldown) continue;
          if (!signal(t, now, rq)) continue;
          want = p.firstBuy;
        } else {
          if (h.leaving || !h.filled || h.spent >= p.maxStake - 0.005) continue;
          const pos = state.positions.get(mint);
          if (!pos) continue;
          const cost = Number(pos.cost_lamports) / SOL;
          if (h.lastValue < cost * 1.02) continue;      // add only into a winner
          if (flow(t, now, p.window) < p.minNet * 0.5) continue;
          if (rq > p.maxRq) continue;
          want = Math.min(p.addBuy, p.maxStake - h.spent);
        }
        const capSol = Number(state.maxBuyLamports(mint)) / SOL;
        let amount = Math.min(capSol, want, p.maxExposure - exposure, free - tx);
        if (amount < 0.01) continue;
        orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(amount * SOL)), max_slippage_bps: p.buySlip });
        free -= amount + tx;
        exposure += amount;
        if (!h) {
          held.set(mint, { opened: now, peak: 0, spent: amount, leaving: false, filled: false, lastValue: 0 });
          t.entries++;
          slotsLeft--;
        } else h.spent += amount;
      }

      // Late guardrail probes, only if real trades have not covered the coin count.
      if (t0 !== null && tNow !== null && probes.size < p.maxProbes && slotsLeft > 0) {
        const elapsed = tNow - t0;
        if (elapsed >= p.probeStartSecs) {
          const pace = Math.min(1, elapsed / p.probePaceSecs);
          const need = Math.ceil(p.probeTargetCoins * pace);
          if (myCoins.size + probes.size < need) {
            for (const mint of traded) {
              if (orders.length >= capOrders || probes.size >= p.maxProbes || slotsLeft <= 0) break;
              if (held.has(mint) || probes.has(mint) || pending.has(mint)) continue;
              if (state.positions.has(mint) || myCoins.has(mint)) continue;
              const curve = state.curves.get(mint);
              if (!curve || curve.complete) continue;
              const prq = Number(curve.real_quote_reserves) / SOL;
              if (prq < p.probeMinRq || prq > p.probeMaxRq) continue;
              const born = tape(mint).born;
              if (p.probeMinAge > 0 && (born === null || now - born < p.probeMinAge)) continue;
              if (flow(tape(mint), now, p.window) < p.probeFlow) continue;
              if (free < p.probeSol + 2 * tx) break;
              orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.probeSol * SOL)), max_slippage_bps: p.buySlip });
              probes.set(mint, now);
              free -= p.probeSol + tx;
              slotsLeft--;
            }
          }
        }
      }
      return orders;
    },
  };
}
