// Mini-league strategy: rival ownership, differentials and a Monte Carlo of the upcoming gameweek.
// Rivals' squads are their last-deadline teams (public data). Auto-subs are simulated; chips and
// transfers rivals make for the upcoming gameweek are unknown.
import { R } from "./rules.js";
import { validXi } from "./live.js";

function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function poisson(rand, lam) {
  if (lam <= 0) return 0;
  const L = Math.exp(-lam); let k = 0, p = 1;
  do { k++; p *= rand(); } while (p > L);
  return k - 1;
}

export function simulate(model, gw, pids, n = 3000, seed = 11) {
  const rand = rng(seed), goals = {};
  for (const fx of model.byGw[gw] || []) {
    const [lh, la] = model.lam(fx), gh = new Int16Array(n), ga = new Int16Array(n);
    for (let s = 0; s < n; s++) { gh[s] = poisson(rand, lh); ga[s] = poisson(rand, la); }
    goals[fx.id] = [gh, ga];
  }
  const pts = {}, played = {};
  for (const pid of pids) {
    const p = model.players[pid], prof = model.profile(pid), pos = prof.pos, av = model.avail(p, gw);
    const tot = new Float32Array(n), pl = new Uint8Array(n), pd = pos === 1 ? 0 : model.dcProb(prof);
    for (const f of model.teamFixtures(p.team, gw)) {
      const [gh, ga] = goals[f.fx.id], gag = f.home ? ga : gh, af = f.lf / model.avgTeam, df = f.lc / model.avgTeam;
      for (let s = 0; s < n; s++) {
        if (rand() >= av) continue;
        const u = rand(), full = u < prof.p60, sub = !full && u < prof.p60 + prof.psub;
        if (!full && !sub) continue;
        const mins = full ? 82 : 20;
        let x = full ? 2 : 1;
        x += poisson(rand, prof.g * af * mins / 90) * R.goalPts[pos] + poisson(rand, prof.a * af * mins / 90) * 3;
        if (full) {
          if (gag[s] === 0) x += R.csPts[pos];
          if (pos <= 2) x -= Math.floor(gag[s] / 2);
          if (pos >= 2 && rand() < pd) x += R.dcPts;
        }
        if (pos === 1) x += Math.floor(poisson(rand, prof.s * df * mins / 90) / 3);
        x += Math.min(3, poisson(rand, prof.b * mins / 90 * (0.7 + 0.3 * af)));
        if (rand() < prof.y * mins / 90) x -= 1;
        tot[s] += x; pl[s] = 1;
      }
    }
    pts[pid] = tot; played[pid] = pl;
  }
  return { pts, played };
}

const captains = sp => {
  const cap = (sp.find(r => r.is_captain) || sp[0]).element, vice = (sp.find(r => r.is_vice_captain) || { element: cap }).element;
  return [cap, vice];
};

export function scoreManager(sp, pts, played, n, ptype, capOverride = null) {
  const ids = sp.map(r => r.element), xi = ids.slice(0, 11), bench = ids.slice(11);
  let [cap, vice] = captains(sp);
  if (capOverride != null) { if (capOverride !== cap) vice = cap; cap = capOverride; }
  const out = new Float64Array(n);
  for (let s = 0; s < n; s++) {
    const cur = xi.slice();
    if (cur.some(e => !played[e][s])) {
      const used = new Set();
      if (!played[cur[0]][s] && played[bench[0]][s]) cur[0] = bench[0];
      for (let i = 1; i < 11; i++) {
        if (played[cur[i]][s]) continue;
        for (let b = 1; b < 4; b++) {
          const bid = bench[b];
          if (used.has(bid) || !played[bid][s]) continue;
          const trial = cur.slice(); trial[i] = bid;
          if (validXi(trial, ptype)) { cur[i] = bid; used.add(bid); break; }
        }
      }
    }
    let t = 0; for (const e of cur) t += pts[e][s];
    t += pts[played[cap][s] ? cap : vice][s];
    out[s] = t;
  }
  return out;
}

export function analyse(model, rows, me, xp, n = 3000) {
  const gw = model.nextGw, pids = [...new Set(rows.flatMap(r => r.picks.map(p => p.element)))];
  const { pts, played } = simulate(model, gw, pids, n);
  const ptype = {}; pids.forEach(i => { ptype[i] = model.players[i].element_type; });
  const sorted = rows.map(r => [...r.picks].sort((a, b) => a.position - b.position));
  const scores = sorted.map(sp => scoreManager(sp, pts, played, n, ptype));
  const M = rows.length, totals = rows.map(r => r.total), ranks = rows.map(() => new Float64Array(n));
  const idx = Array.from({ length: M }, (_, i) => i);
  for (let s = 0; s < n; s++) {
    idx.sort((a, b) => (totals[b] + scores[b][s]) - (totals[a] + scores[a][s]));
    idx.forEach((m, r) => { ranks[m][s] = r + 1; });
  }
  const mean = a => a.reduce((t, v) => t + v, 0) / a.length, share = (a, f) => a.filter(f).length / a.length * 100;
  const mi = rows.findIndex(r => r.entry === me); let li = 0; totals.forEach((t, i) => { if (t > totals[li]) li = i; });
  const my = rows[mi], others = rows.filter((_, i) => i !== mi), own = {}, capshare = {};
  for (const r of others) {
    r.picks.forEach(p => { own[p.element] = (own[p.element] || 0) + 1; });
    const c = captains([...r.picks].sort((a, b) => a.position - b.position))[0]; capshare[c] = (capshare[c] || 0) + 1;
  }
  const N = Math.max(1, others.length), pct = (d, k) => Math.round(100 * (d[k] || 0) / N), nm = i => model.players[i].web_name;
  const mine = sorted[mi], xi = mine.slice(0, 11).map(r => r.element), [c0] = captains(mine);
  const caps = [...xi].sort((a, b) => (xp[b] || 0) - (xp[a] || 0)).slice(0, 6).map(c => {
    const sc = scoreManager(mine, pts, played, n, ptype, c), fin = Array.from(sc, v => totals[mi] + v);
    const rk = fin.map((f, s) => 1 + others.reduce((t, r) => { const j = rows.indexOf(r); return t + (totals[j] + scores[j][s] > f ? 1 : 0); }, 0));
    return { id: c, name: nm(c), xp: +(xp[c] || 0).toFixed(2), rivalsPct: pct(capshare, c), isCurrent: c === c0, expPts: +mean(Array.from(sc)).toFixed(1),
      pWin: +share(rk, v => v === 1).toFixed(1), expRank: +mean(rk).toFixed(2),
      pBeatLeader: li === mi ? null : +(Array.from(sc).filter((v, s) => v > scores[li][s]).length / n * 100).toFixed(1) };
  });
  const mineSet = new Set(my.picks.map(p => p.element));
  const diffs = [...mineSet].filter(e => pct(own, e) < 20).sort((a, b) => (xp[b] || 0) - (xp[a] || 0)).slice(0, 5);
  const tmpl = Object.keys(own).map(Number).filter(e => !mineSet.has(e) && pct(own, e) >= 35 && (xp[e] || 0) >= 1).sort((a, b) => own[b] - own[a]).slice(0, 5);
  const gap = totals[li] - totals[mi], left = R.lastGw - gw + 1; let mode, text;
  if (li === mi) {
    const margin = totals[mi] - Math.max(...totals.filter((_, i) => i !== mi));
    mode = margin >= 25 ? "protect" : "neutral";
    text = mode === "protect" ? `You lead by ${margin.toFixed(0)} points with ${left} gameweeks left. Cover the players your rivals own and avoid hits.`
      : `You lead by only ${margin.toFixed(0)} points. Stay close to the template and take edges where they are cheap.`;
  } else if (gap >= 40) { mode = "chase"; text = `You are ${gap.toFixed(0)} points behind the leader with ${left} gameweeks left. Back differentials and an uncommon captain; copying the template will not close the gap.`; }
  else { mode = "neutral"; text = `You are ${gap.toFixed(0)} points behind the leader with ${left} gameweeks left. Match the template on key players and look for one or two differentials.`; }
  const standings = rows.map((r, i) => ({ rank: r.rank || null, name: r.name, manager: r.manager, total: r.total, eRank: +mean(Array.from(ranks[i])).toFixed(1), me: i === mi }))
    .sort((a, b) => b.total - a.total);
  return {
    gw, sims: n, mode, strategy: text, gap, rivals: others.length,
    you: { total: my.total, eRank: +mean(Array.from(ranks[mi])).toFixed(2), pWin: +share(Array.from(ranks[mi]), v => v === 1).toFixed(1), pTop3: +share(Array.from(ranks[mi]), v => v <= 3).toFixed(1),
      pBeatLeader: li === mi ? null : +(Array.from(scores[mi]).filter((v, s) => v > scores[li][s]).length / n * 100).toFixed(1) },
    captains: caps,
    differentials: diffs.map(e => ({ id: e, name: nm(e), rivalsPct: pct(own, e), xp: +(xp[e] || 0).toFixed(2) })),
    template: tmpl.map(e => ({ id: e, name: nm(e), rivalsPct: pct(own, e), xp: +(xp[e] || 0).toFixed(2), price: model.players[e].now_cost / 10 })),
    standings,
  };
}
