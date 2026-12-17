// Orchestration: build the model, enrich it with recent-game history, shape results for the app.
import { Model } from "./model.js";
import { R } from "./rules.js";
import { weightsFor } from "./chips.js";
import { bestXi } from "./optimizer.js";

export async function loadModel(api) {
  const [bs, fx] = await Promise.all([api.bootstrap(), api.fixtures()]);
  return new Model(bs, fx);
}

// Read recent-game history for the players that matter (best by expected points, plus anyone in `keepIds`).
export async function enrich(api, model, gws, keepIds = [], progress = null, top = 150) {
  const w = weightsFor(gws.length), t = model.table(gws);
  const ranked = t.ids.map((id, i) => [id, t.rows[i].reduce((s, v, j) => s + v * w[j], 0)]).sort((a, b) => b[1] - a[1]).slice(0, top).map(x => x[0]);
  const ids = [...new Set([...ranked, ...keepIds])].filter(id => !model.hist[id]);
  if (!ids.length) return;
  const h = await api.histories(ids, progress);
  model.setHist({ ...model.hist, ...h });
}

export function horizonGws(model, horizon, start = null) {
  const s = start || model.nextGw;
  if (s > R.lastGw) throw new Error("The season has finished: no gameweeks left to plan.");
  const out = []; for (let g = s; g <= Math.min(R.lastGw, s + horizon - 1); g++) out.push(g); return out;
}

export function playerDicts(model, gws) {
  const t = model.table(gws), out = {};
  t.ids.forEach((id, i) => {
    const p = model.players[id];
    out[id] = { id, name: p.web_name, team: p.team, tshort: model.teams[p.team].short_name, pos: p.element_type, cost: p.now_cost, sell: null,
      xp: Array.from(t.rows[i]), status: p.status || "a", news: p.news || "", chance: p.chance_of_playing_next_round ?? null };
  });
  return out;
}

export function shape(model, c, gws) {
  return { id: c.id, name: c.name, team: c.tshort, pos: R.pos[c.pos], price: c.cost / 10, sell: c.sell == null ? null : c.sell / 10,
    xp: c.xp.map(v => +v.toFixed(2)), xpTotal: +c.xp.reduce((a, b) => a + b, 0).toFixed(2), fix: gws.map(g => model.label(c.team, g)),
    status: c.status, news: c.news, chance: c.chance };
}

export function lineup(model, squad, gws, g = 0) {
  const b = bestXi(squad, g), order = { 1: 0, 2: 1, 3: 2, 4: 3 };
  const xi = [...b.xi].sort((a, c) => order[a.pos] - order[c.pos] || c.xp[g] - a.xp[g]);
  return { gw: gws[g], formation: b.form.join("-"), captain: b.captain.id, vice: b.vice.id, xp: +b.total.toFixed(2),
    xi: xi.map(c => shape(model, c, gws)), bench: b.bench.map(c => shape(model, c, gws)) };
}
