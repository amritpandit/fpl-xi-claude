// Self-check: saves predictions made before each deadline, then compares them with real points.
import { R } from "./rules.js";
const KEY = "fplxi:preds", KEEP = 8;
const load = s => { try { return JSON.parse(s.getItem(KEY)) || {}; } catch (e) { return {}; } };

export function recordPredictions(model, storage, now = Date.now()) {
  const gw = model.nextGw;
  if (gw > R.lastGw || now >= model.deadline[gw]) return false;       // only predictions made before the deadline count
  const t = model.table([gw]), xp = {};
  t.ids.forEach((id, i) => { if (t.rows[i][0] >= 0.4) xp[id] = +t.rows[i][0].toFixed(2); });
  const all = load(storage); all[gw] = { saved: now, xp };
  Object.keys(all).map(Number).sort((a, b) => b - a).slice(KEEP).forEach(g => delete all[g]);
  try { storage.setItem(KEY, JSON.stringify(all)); } catch (e) { return false; }
  return true;
}

export async function accuracy(api, model, storage) {
  const all = load(storage), done = new Set(model.events.filter(e => e.finished).map(e => e.id)), rows = [], gws = [];
  for (const g of Object.keys(all).map(Number).sort((a, b) => a - b)) {
    if (!done.has(g)) continue;
    const live = {}; (await api.live(g)).elements.forEach(e => { live[e.id] = e.stats ? e.stats.total_points : 0; });
    const ids = Object.keys(all[g].xp), top = new Set(ids.sort((a, b) => all[g].xp[b] - all[g].xp[a]).slice(0, 30));
    for (const id in all[g].xp) rows.push({ gw: g, pos: model.players[id].element_type, pred: all[g].xp[id], act: live[id] ?? 0, top: top.has(id) });
    gws.push(g);
  }
  if (!rows.length) return null;
  const mean = a => a.reduce((t, v) => t + v, 0) / a.length;
  const sum = rs => ({ n: rs.length, mae: +mean(rs.map(r => Math.abs(r.act - r.pred))).toFixed(2), bias: +mean(rs.map(r => r.act - r.pred)).toFixed(2) });
  const byPos = {}; [1, 2, 3, 4].forEach(p => { const r = rows.filter(x => x.pos === p); if (r.length) byPos[R.pos[p]] = sum(r); });
  const top = rows.filter(r => r.top);
  return { gws, all: sum(rows), byPos, top: top.length ? { n: top.length, pred: +mean(top.map(r => r.pred)).toFixed(2), act: +mean(top.map(r => r.act)).toFixed(2) } : null };
}
