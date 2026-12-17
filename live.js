// Live gameweek points: provisional bonus from BPS, auto-subs, captain cover, projected total.
export function bonusFromBps(bps) {      // bps: [[element, value]] -> {element: bonus}, FPL tie rules
  const awards = [3, 2, 1], groups = {}, out = {};
  bps.forEach(([el, v]) => { (groups[v] = groups[v] || []).push(el); });
  let pos = 0;
  for (const v of Object.keys(groups).map(Number).sort((a, b) => b - a)) {
    if (pos >= 3) break;
    groups[v].forEach(el => { out[el] = awards[pos]; });
    pos += groups[v].length;
  }
  return out;
}
export function validXi(xi, ptype) {
  const n = { 1: 0, 2: 0, 3: 0, 4: 0 };
  xi.forEach(e => { n[ptype[e]]++; });
  return n[1] === 1 && n[2] >= 3 && n[3] >= 2 && n[4] >= 1;
}
const POS = ["", "GKP", "DEF", "MID", "FWD"];

export async function liveView(api, model, picks, gw, xpGw) {
  const live = {}; (await api.live(gw)).elements.forEach(e => { live[e.id] = e; });
  const fixtures = (await api.fixtures()).filter(f => f.event === gw), fxById = {}; fixtures.forEach(f => { fxById[f.id] = f; });
  const prov = {};
  for (const fx of fixtures) {
    if (!fx.started) continue;
    const bps = [];
    for (const st of fx.stats || []) if (st.identifier === "bps") [...(st.h || []), ...(st.a || [])].forEach(d => bps.push([d.element, d.value]));
    const b = bonusFromBps(bps); for (const el in b) prov[`${fx.id}:${el}`] = b[el];
  }
  const teamFx = {};
  fixtures.forEach(fx => [fx.team_h, fx.team_a].forEach(t => { (teamFx[t] = teamFx[t] || []).push(fx); }));
  const points = id => {
    const el = live[id]; if (!el) return [0, 0];
    let total = 0;
    for (const ex of el.explain || []) {
      const fx = fxById[ex.fixture];
      const base = ex.stats.filter(s => s.identifier !== "bonus").reduce((t, s) => t + s.points, 0);
      const official = ex.stats.filter(s => s.identifier === "bonus").reduce((t, s) => t + s.points, 0);
      total += base + (fx && fx.finished ? official : (fx && fx.started ? (prov[`${fx.id}:${id}`] || 0) : 0));
    }
    return [total, (el.stats || {}).minutes || 0];
  };
  const fxLabel = (fx, team) => {
    const home = fx.team_h === team, opp = model.teams[home ? fx.team_a : fx.team_h].short_name;
    if (fx.started && fx.team_h_score != null) return `${opp} ${home ? fx.team_h_score : fx.team_a_score}-${home ? fx.team_a_score : fx.team_h_score}`;
    return `${opp}(${home ? "H" : "A"})`;
  };
  const rows = [...picks.picks].sort((a, b) => a.position - b.position).map(pk => {
    const p = model.players[pk.element], [pts, mins] = points(pk.element), fxs = teamFx[p.team] || [];
    const done = fxs.filter(f => f.finished_provisional || f.finished), started = fxs.filter(f => f.started);
    let state = !fxs.length ? "blank" : (mins === 0 && done.length === fxs.length) ? "dnp" : done.length === fxs.length ? "done" : started.length ? "live" : "yet";
    const left = fxs.filter(f => !(f.finished_provisional || f.finished)).reduce((t, f) => t + (f.started ? (90 - (f.minutes || 0)) / 90 : 1), 0);
    const rem = fxs.length ? Math.max(0, left / fxs.length) : 0;
    return { id: pk.element, name: p.web_name, team: model.teams[p.team].short_name, ptype: p.element_type, pos: POS[p.element_type], position: pk.position,
      points: pts, minutes: mins, state, remaining: rem, xpLeft: +((xpGw[pk.element] || 0) * rem).toFixed(2),
      label: fxs.map(f => fxLabel(f, p.team)).join(" / ") || "no fixture", captain: !!pk.is_captain, vice: !!pk.is_vice_captain };
  });
  const chip = picks.active_chip, starters = rows.slice(0, 11), bench = rows.slice(11), ptype = {}; rows.forEach(r => { ptype[r.id] = r.ptype; });
  const needs = r => r.state === "dnp" || r.state === "blank", played = r => r.minutes > 0;
  let xi = starters.map(r => r.id); const used = new Set(), subs = [];
  if (chip !== "bboost") {
    if (needs(starters[0]) && played(bench[0])) { xi[0] = bench[0].id; used.add(bench[0].id); subs.push([starters[0].id, bench[0].id]); }
    for (const out of starters.filter(r => r.ptype !== 1 && needs(r))) {
      for (const b of bench.slice(1)) {
        if (used.has(b.id) || !played(b)) continue;
        const trial = xi.map(e => e === out.id ? b.id : e);
        if (validXi(trial, ptype)) { xi = trial; used.add(b.id); subs.push([out.id, b.id]); break; }
      }
    }
  }
  const counted = new Set(xi); if (chip === "bboost") bench.forEach(r => counted.add(r.id));
  const cap = rows.find(r => r.captain) || rows[0], vice = rows.find(r => r.vice);
  const effCap = needs(cap) && vice && played(vice) ? vice : cap, mult = chip === "3xc" ? 3 : 2;
  let total = 0, proj = 0;
  for (const r of rows) {
    r.mult = counted.has(r.id) ? (r.id === effCap.id ? mult : 1) : 0;
    r.subbedIn = used.has(r.id); r.subbedOut = subs.some(s => s[0] === r.id); r.effCaptain = r.id === effCap.id;
    total += r.points * r.mult; proj += (r.points + r.xpLeft) * r.mult;
  }
  const hits = (picks.entry_history || {}).event_transfers_cost || 0;
  return { gw, chip, rows, points: total, net: total - hits, hits, projected: +(proj - hits).toFixed(1), subs: subs.length };
}
