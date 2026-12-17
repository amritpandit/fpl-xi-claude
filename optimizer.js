// Squad, lineup and transfer optimisation as a mixed-integer programme solved with HiGHS.
import { R, TUNE } from "./rules.js";
import { getSolver } from "./solver.js";

export const FORMATIONS = [];
for (let d = 3; d <= 5; d++) for (let m = 2; m <= 5; m++) for (let f = 1; f <= 3; f++) if (d + m + f === 10) FORMATIONS.push([d, m, f]);

const pause = () => new Promise(r => setTimeout(r, 0));

export function bestXi(squad, g) {
  const by = {};
  for (const p of [1, 2, 3, 4]) by[p] = squad.filter(x => x.pos === p).sort((a, b) => b.xp[g] - a.xp[g]);
  let best = null;
  for (const [d, m, f] of FORMATIONS) {
    if (by[2].length < d || by[3].length < m || by[4].length < f) continue;
    const xi = [by[1][0], ...by[2].slice(0, d), ...by[3].slice(0, m), ...by[4].slice(0, f)];
    const tot = xi.reduce((t, x) => t + x.xp[g], 0);
    if (!best || tot > best.tot) best = { tot, xi, form: [d, m, f] };
  }
  const used = new Set(best.xi.map(x => x.id));
  const bench = [by[1][1], ...squad.filter(x => !used.has(x.id) && x.pos !== 1).sort((a, b) => b.xp[g] - a.xp[g])];
  const order = [...best.xi].sort((a, b) => b.xp[g] - a.xp[g]);
  return { xi: best.xi, bench, form: best.form, captain: order[0], vice: order[1], xiTotal: best.tot, total: best.tot + order[0].xp[g] };
}

export function squadValue(squad, weights) {
  let v = 0;
  weights.forEach((w, g) => {
    const b = bestXi(squad, g);
    v += w * (b.total + TUNE.benchWeight * b.bench.reduce((t, x) => t + x.xp[g], 0));
  });
  return v;
}

export function prune(allp, weights, owned = new Set(), nTop = { 1: 10, 2: 34, 3: 38, 4: 20 }, nVal = { 1: 5, 2: 12, 3: 14, 4: 8 }) {
  const sc = c => c.xp.reduce((t, v, i) => t + v * weights[i], 0);
  const keep = new Set(owned), list = Object.values(allp);
  for (const pos of [1, 2, 3, 4]) {
    const grp = list.filter(c => c.pos === pos && sc(c) > 0);
    grp.sort((a, b) => sc(b) - sc(a)); grp.slice(0, nTop[pos]).forEach(c => keep.add(c.id));
    grp.sort((a, b) => sc(b) / Math.max(b.cost, 35) - sc(a) / Math.max(a.cost, 35)); grp.slice(0, nVal[pos]).forEach(c => keep.add(c.id));
  }
  return [...keep].map(i => allp[i]);
}

const fmt = (v, name) => `${v < 0 ? "-" : "+"} ${Math.abs(v).toFixed(6)} ${name}`;
const chunk = (arr, n = 8) => { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n).join(" ")); return out.join("\n   "); };

function buildLp(cands, weights, budget, own, k) {
  const H = weights.length, obj = [], rows = [], bin = [];
  const bw = TUNE.benchWeight;
  for (const c of cands) {
    let xs = 0;
    for (let g = 0; g < H; g++) {
      const v = c.xp[g] * weights[g];
      obj.push(fmt(v * (1 - bw), `y${c.id}_${g}`), fmt(v, `c${c.id}_${g}`)); xs += bw * v;
    }
    obj.push(fmt(xs, `x${c.id}`)); bin.push(`x${c.id}`);
  }
  const sum = (list, name) => chunk(list.map(c => `+ 1 ${name(c)}`));
  rows.push(` n15: ${sum(cands, c => `x${c.id}`)} = 15`);
  for (const pos of [1, 2, 3, 4]) rows.push(` pos${pos}: ${sum(cands.filter(c => c.pos === pos), c => `x${c.id}`)} = ${R.squad[pos]}`);
  for (const t of new Set(cands.map(c => c.team))) rows.push(` club${t}: ${sum(cands.filter(c => c.team === t), c => `x${c.id}`)} <= ${R.maxPerClub}`);
  rows.push(` budget: ${chunk(cands.map(c => `+ ${(own.has(c.id) && c.sell ? c.sell : c.cost)} x${c.id}`))} <= ${budget}`);
  for (let g = 0; g < H; g++) {
    rows.push(` xi${g}: ${sum(cands, c => `y${c.id}_${g}`)} = 11`, ` cap${g}: ${sum(cands, c => `c${c.id}_${g}`)} = 1`);
    for (const c of cands) rows.push(` yx${c.id}_${g}: y${c.id}_${g} - x${c.id} <= 0`, ` cy${c.id}_${g}: c${c.id}_${g} - y${c.id}_${g} <= 0`);
    for (const pos of [1, 2, 3, 4]) {
      const grp = cands.filter(c => c.pos === pos);
      rows.push(` ymin${g}_${pos}: ${sum(grp, c => `y${c.id}_${g}`)} >= ${R.xiMin[pos]}`, ` ymax${g}_${pos}: ${sum(grp, c => `y${c.id}_${g}`)} <= ${R.xiMax[pos]}`);
    }
  }
  if (k != null && own.size) rows.push(` swaps: ${sum(cands.filter(c => !own.has(c.id)), c => `x${c.id}`)} = ${k}`);
  return `Maximize\n obj: ${chunk(obj)}\nSubject To\n${rows.join("\n")}\nBinary\n ${chunk(bin, 12)}\nEnd\n`;
}

// Best 15-man squad. With owned + k, exactly k players are swapped for new ones.
export async function solve(cands, weights, budget, { owned = new Set(), k = null, timeLimit = 20 } = {}) {
  const highs = await getSolver();
  await pause();
  const res = highs.solve(buildLp(cands, weights, budget, owned, k), { time_limit: timeLimit, mip_rel_gap: 0.001, output_flag: false });
  if (!res.Columns) return null;
  const chosen = cands.filter(c => (res.Columns[`x${c.id}`]?.Primal ?? 0) > 0.5);
  return chosen.length === 15 ? chosen : null;
}

// Evaluate making 0..maxK transfers now. Net value = horizon xP minus hit costs.
export async function transferOptions(allp, weights, bank, ownedIds, sell, ft, maxK = 4, opts = {}) {
  for (const id in sell) allp[id].sell = sell[id];
  const owned = new Set(ownedIds), cur = ownedIds.map(i => allp[i]);
  const budget = bank + ownedIds.reduce((t, i) => t + sell[i], 0);
  const cands = prune(allp, weights, owned), base = squadValue(cur, weights);
  const options = [{ k: 0, hits: 0, net: base, gain: 0, squad: cur, moves: [], spent: 0 }];
  for (let k = 1; k <= maxK; k++) {
    if (opts.progress) opts.progress(`Testing ${k} transfer${k > 1 ? "s" : ""}`);
    const chosen = await solve(cands, weights, budget, { owned, k, timeLimit: opts.timeLimit || 20 });
    if (!chosen) continue;
    const ids = new Set(chosen.map(c => c.id));
    const outs = ownedIds.filter(i => !ids.has(i)).map(i => allp[i]), ins = chosen.filter(c => !owned.has(c.id));
    const moves = [];
    for (const pos of [1, 2, 3, 4]) {
      const o = outs.filter(p => p.pos === pos).sort((a, b) => b.cost - a.cost), n = ins.filter(p => p.pos === pos).sort((a, b) => b.cost - a.cost);
      o.forEach((a, i) => { if (n[i]) moves.push({ out: a, into: n[i] }); });
    }
    const hits = Math.max(0, k - ft), net = squadValue(chosen, weights) - R.hitCost * hits;
    const spent = moves.reduce((t, m) => t + m.into.cost - (m.out.sell || m.out.cost), 0);
    options.push({ k, hits, net, gain: net - base, squad: chosen, moves, spent });
  }
  return { options, base };
}
