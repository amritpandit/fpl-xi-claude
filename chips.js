// Chip planner. Chips come in two sets per season (before the GW19 deadline, and GW20 onwards).
import { R, TUNE } from "./rules.js";
import { bestXi, prune, solve, squadValue, transferOptions } from "./optimizer.js";

export const weightsFor = n => Array.from({ length: n }, (_, i) => Math.pow(TUNE.discount, i));
const one = (allp, j) => { const o = {}; for (const id in allp) o[id] = { ...allp[id], xp: [allp[id].xp[j]] }; return o; };

export async function chipPlan(allp, gws, ownedIds, sell, bank, ft, state, opts = {}) {
  for (const id in sell) allp[id].sell = sell[id];
  const cur = ownedIds.map(i => allp[i]), budget = bank + ownedIds.reduce((t, i) => t + sell[i], 0);
  const say = opts.progress || (() => {}), rows = { bboost: [], "3xc": [], freehit: [] };
  for (let j = 0; j < gws.length; j++) {
    const g = gws[j], b = bestXi(cur, j);
    rows.bboost.push({ gw: g, gain: b.bench.reduce((t, x) => t + x.xp[j], 0) });
    rows["3xc"].push({ gw: g, gain: b.captain.xp[j], player: b.captain.name });
    say(`Free Hit in GW${g}`);
    const sq = await solve(prune(one(allp, j), [1]), [1], budget, { timeLimit: 10 });
    if (sq) rows.freehit.push({ gw: g, gain: bestXi(sq, 0).total - b.total });   // sq already holds this gameweek's xP only
  }
  let wc = null;
  if (state.available.includes("wildcard") || state.half === 1) {
    say("Wildcard");
    const h = Math.min(6, gws.length), w = weightsFor(h), sub = {};
    for (const id in allp) sub[id] = { ...allp[id], xp: allp[id].xp.slice(0, h) };
    const sq = await solve(prune(sub, w, new Set(ownedIds)), w, budget, { timeLimit: 20 });
    const tr = await transferOptions(sub, w, bank, ownedIds, sell, ft, Math.min(4, ft + 2), { timeLimit: 10 });
    if (sq) wc = { gw: gws[0], gain: squadValue(sq, w) - Math.max(...tr.options.map(o => o.net)), horizon: h };
  }
  const split = chip => {
    const all = rows[chip] || [], s1 = all.filter(r => r.gw <= R.halfEnd), s2 = all.filter(r => r.gw > R.halfEnd);
    const top = a => [...a].sort((x, y) => y.gain - x.gain).slice(0, 3);
    return {
      set1: state.half === 1 && state.available.includes(chip) && s1.length ? { best: top(s1), all: s1 } : null,
      set2: s2.length ? { best: top(s2), all: s2 } : null,
    };
  };
  const plan = {};
  for (const chip of ["bboost", "3xc", "freehit"]) plan[chip] = split(chip);
  plan.wildcard = { set1: state.half === 1 && state.available.includes("wildcard") && wc ? { best: [wc], all: [wc] } : null, set2: null };
  return plan;
}
