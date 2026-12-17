import test from "node:test";
import assert from "node:assert/strict";
import { fakeApi } from "./fake.js";
import { Model, nbTail, expHalf } from "../src/model.js";
import { R } from "../src/rules.js";
import { loadModel, enrich, horizonGws, playerDicts, lineup } from "../src/engine.js";
import { prune, solve, bestXi, squadValue, transferOptions } from "../src/optimizer.js";
import { weightsFor, chipPlan } from "../src/chips.js";
import { estimateFT, chipState, loadTeam, applySwaps } from "../src/team.js";
import { bonusFromBps, liveView } from "../src/live.js";
import { analyse } from "../src/league.js";
import { recordPredictions, accuracy } from "../src/accuracy.js";

const TEAM = 1234;
let ctx;
async function setup() {
  if (ctx) return ctx;
  const { api, demo } = fakeApi();
  const model = await loadModel(api);
  const team = await loadTeam(api, model, TEAM);
  const gws = horizonGws(model, 6);
  await enrich(api, model, gws, team.ids);
  return (ctx = { api, demo, model, team, gws });
}
const legal = (squad, budget) => {
  assert.equal(squad.length, 15); assert.equal(new Set(squad.map(c => c.id)).size, 15);
  for (const p of [1, 2, 3, 4]) assert.equal(squad.filter(c => c.pos === p).length, R.squad[p]);
  const clubs = {}; squad.forEach(c => { clubs[c.team] = (clubs[c.team] || 0) + 1; });
  assert.ok(Math.max(...Object.values(clubs)) <= 3);
  if (budget != null) assert.ok(squad.reduce((t, c) => t + c.cost, 0) <= budget);
};

test("rules match the confirmed 2026/27 settings", () => {
  assert.equal(R.maxFT, 5); assert.equal(R.halfEnd, 19); assert.equal(R.hitCost, 4);
  assert.deepEqual(R.dcThreshold, { 2: 10, 3: 12, 4: 12 }); assert.equal(R.goalPts[1], 10);
});

test("maths helpers", () => {
  const lam = 1.3; let direct = 0, f = 1;
  for (let k = 0; k < 40; k++) { if (k > 0) f *= k; direct += Math.floor(k / 2) * Math.exp(-lam) * lam ** k / f; }
  assert.ok(Math.abs(expHalf(lam) - direct) < 1e-9);
  assert.ok(nbTail(10, 10) > 0.4 && nbTail(10, 10) < 0.7 && nbTail(2, 10) < 0.01);
});

test("return dates in FPL news drive availability", async () => {
  const { model } = await setup();
  const p = Object.values(model.players).find(x => x.status === "i" && /Expected back 28 Dec/.test(x.news));
  const a = [14, 15, 16, 17].map(g => model.avail(p, g));
  assert.equal(a[0], 0); assert.ok(a[3] >= 0.85 && a[1] < 0.5, JSON.stringify(a));
});

test("recent minutes cut a rotated player's forecast", async () => {
  const { model } = await setup();
  const star = Object.values(model.players).filter(p => p.element_type === 3 && p.status === "a").sort((a, b) => b.minutes - a.minutes)[0];
  const before = model.table([14]).rows[model.table([14]).ids.indexOf(star.id)][0];
  const rows = model.hist[star.id].map(r => ({ ...r }));
  const last4 = new Set((model.finishedByTeam[star.team] || []).slice(0, 4).map(f => f.id));
  const altered = rows.map(r => last4.has(r.fixture) ? { ...r, minutes: 0 } : r);
  model.setHist({ ...model.hist, [star.id]: altered });
  const t = model.table([14]); const after = t.rows[t.ids.indexOf(star.id)][0];
  assert.ok(after < before * 0.8, `${after} vs ${before}`);
  model.setHist({ ...model.hist, [star.id]: rows });
});

test("defensive contribution points raise defenders' forecasts", async () => {
  const { model } = await setup();
  const d = Object.values(model.players).find(p => p.element_type === 2 && p.status === "a" && p.minutes > 600);
  const prof = model.profile(d.id), base = model.fixtureXp(prof, 1, 1.4, 1.2, 1);
  const noDc = model.fixtureXp({ ...prof, dc90: 0, dcEmp: 0 }, 1, 1.4, 1.2, 1);
  assert.ok(base > noDc);
});

test("wildcard and free hit squads are legal and within budget", async () => {
  const { model, team, gws } = await setup();
  const w = weightsFor(gws.length), allp = playerDicts(model, gws);
  const budget = team.bank + Object.values(team.sell).reduce((a, b) => a + b, 0);
  const sq = await solve(prune(allp, w), w, budget);
  legal(sq, budget);
  const fh = await solve(prune(playerDicts(model, [gws[0]]), [1]), [1], budget);
  legal(fh, budget);
  const b = bestXi(fh, 0); assert.equal(b.xi.length, 11); assert.ok(b.xi.includes(b.captain));
  assert.ok(squadValue(sq, w) >= squadValue(fh.map(c => ({ ...c, xp: allp[c.id].xp })), w) - 1e-6, "multi-week optimum beats the one-week squad over the window");
});

test("transfer options respect swaps, budget and hit maths", async () => {
  const { model, team, gws } = await setup();
  const w = weightsFor(gws.length), allp = playerDicts(model, gws);
  const { options } = await transferOptions(allp, w, team.bank, team.ids, team.sell, 1, 3);
  assert.deepEqual(options.map(o => o.k), [0, 1, 2, 3]);
  const budget = team.bank + Object.values(team.sell).reduce((a, b) => a + b, 0);
  for (const o of options) {
    assert.equal(o.moves.length, o.k); assert.equal(o.hits, Math.max(0, o.k - 1)); legal(o.squad);
    assert.ok(o.squad.reduce((t, c) => t + (team.ids.includes(c.id) ? team.sell[c.id] : c.cost), 0) <= budget);
  }
  assert.ok(options[1].gain > 0);
  const more = await transferOptions(allp, w, team.bank, team.ids, team.sell, 3, 3);
  assert.ok(more.options.every(o => o.hits === 0));
});

test("free transfers follow FPL's banking rules", () => {
  const rows = n => Array.from({ length: n }, (_, i) => ({ event: i + 1, event_transfers: 0 }));
  assert.equal(estimateFT({ current: rows(5), chips: [] }, 6), 5);
  assert.equal(estimateFT({ current: rows(1), chips: [] }, 2), 1);
  assert.equal(estimateFT({ current: rows(12), chips: [] }, 13), 5);
  const h = { current: rows(4), chips: [] }; h.current[2].event_transfers = 2;         // used 2 of 2 in GW3, GW4 has 1
  assert.equal(estimateFT(h, 5), 2);                                                    // GW3 used both, GW4 had 1 unused, so 2 in GW5
  const wc = { current: rows(4), chips: [{ name: "wildcard", event: 3 }] }; wc.current[2].event_transfers = 9;
  assert.equal(estimateFT(wc, 5), 4);                                                   // wildcard keeps the bank
  const hit = { current: rows(3), chips: [] }; hit.current[1].event_transfers = 4;       // GW2: 1 free + 3 hits
  assert.equal(estimateFT(hit, 4), 2);
});

test("chip sets: two per season, first set expires at GW19", () => {
  const hist = { chips: [{ name: "wildcard", event: 5 }, { name: "bboost", event: 9 }] };
  const a = chipState(hist, 14);
  assert.equal(a.half, 1); assert.equal(a.expiresGw, 19); assert.deepEqual(a.available.sort(), ["3xc", "freehit"]);
  const b = chipState(hist, 20);
  assert.equal(b.half, 2); assert.equal(b.available.length, 4);
});

test("team loading reads squad, selling prices and automatic free transfers", async () => {
  const { team, model } = await setup();
  assert.equal(team.ids.length, 15); assert.ok(team.ft >= 1 && team.ft <= 5);
  assert.deepEqual(team.chips.available.sort(), ["3xc", "freehit"]);
  for (const id of team.ids) assert.ok(team.sell[id] <= model.players[id].now_cost);
});

test("queued transfers can be applied by hand", async () => {
  const { team, model } = await setup();
  const out = team.ids.find(i => model.players[i].element_type === 3);
  const into = Object.values(model.players).find(p => p.element_type === 3 && !team.ids.includes(p.id) && p.now_cost <= team.sell[out] + team.bank);
  const { team: t2, warnings } = applySwaps(team, model, [{ out, into: into.id }]);
  assert.ok(t2.ids.includes(into.id) && !t2.ids.includes(out)); assert.equal(t2.ft, Math.max(0, team.ft - 1));
  assert.equal(t2.bank, team.bank + team.sell[out] - into.now_cost);
  const gk = Object.values(model.players).find(p => p.element_type === 1);
  assert.ok(applySwaps(team, model, [{ out, into: gk.id }]).warnings.length > 0);
});

test("chip planner finds the double gameweek and respects the GW19 split", async () => {
  const { model, team } = await setup();
  const gws = horizonGws(model, 10), allp = playerDicts(model, gws);
  const plan = await chipPlan(allp, gws, team.ids, team.sell, team.bank, team.ft, team.chips);
  assert.equal(plan.bboost.set2.best[0].gw, 23);
  assert.equal(plan.bboost.set1, null);                                   // the demo team already used its first-half Bench Boost
  assert.ok(plan["3xc"].set1.all.every(r => r.gw <= 19) && plan["3xc"].set2.all.every(r => r.gw >= 20));
  for (const chip of ["freehit", "bboost", "3xc"]) for (const set of [plan[chip].set1, plan[chip].set2]) if (set) assert.ok(set.all.every(r => Number.isFinite(r.gain)), chip + " has a non-numeric gain");
  assert.equal(plan.freehit.set1.all.length, 6); assert.equal(plan.freehit.set2.all.length, 4);
  assert.equal(plan.wildcard.set1, null);                                 // already used in GW5
  assert.ok(plan.freehit.set1.best[0].gain > 0);
  const used = { half: 1, expiresGw: 19, used: ["freehit"], available: ["wildcard", "bboost", "3xc"] };
  const p2 = await chipPlan(allp, gws, team.ids, team.sell, team.bank, team.ft, used);
  assert.equal(p2.freehit.set1, null); assert.ok(p2.bboost.set1.best.length > 0); assert.equal(p2.wildcard.set1.best.length, 1);
});

test("bonus points follow FPL tie rules", () => {
  assert.deepEqual(bonusFromBps([[1, 40], [2, 30], [3, 20], [4, 10]]), { 1: 3, 2: 2, 3: 1 });
  assert.deepEqual(bonusFromBps([[1, 40], [2, 40], [3, 30]]), { 1: 3, 2: 3, 3: 1 });
  assert.deepEqual(bonusFromBps([[1, 40], [2, 30], [3, 30], [4, 20]]), { 1: 3, 2: 2, 3: 2 });
  assert.deepEqual(bonusFromBps([[1, 40], [2, 30], [3, 20], [4, 20]]), { 1: 3, 2: 2, 3: 1, 4: 1 });
});

test("live view totals, auto-subs and captain cover", async () => {
  const { api, model, team } = await setup();
  const t = model.table([13]), xp = {}; t.ids.forEach((id, i) => { xp[id] = t.rows[i][0]; });
  const d = await liveView(api, model, team.picks, 13, xp);
  assert.equal(d.rows.length, 15);
  assert.equal(d.points, d.rows.reduce((s, r) => s + r.points * r.mult, 0));
  assert.equal(d.rows.filter(r => r.mult > 0).length, 11); assert.equal(d.rows.filter(r => r.effCaptain).length, 1);
  assert.equal(d.rows.some(r => r.subbedIn), d.rows.some(r => r.subbedOut));
  assert.ok(d.projected >= d.net - 1);
});

test("mini-league analysis", async () => {
  const { api, model, team } = await setup();
  const st = (await api.standings(777)).standings.results.slice(0, 20);
  const rows = []; for (const r of st) rows.push({ entry: r.entry, name: r.entry_name, manager: r.player_name, total: r.total, rank: r.rank, picks: (await api.picks(r.entry, 13)).picks });
  const t = model.table([14]), xp = {}; t.ids.forEach((id, i) => { xp[id] = t.rows[i][0]; });
  const d = analyse(model, rows, TEAM, xp, 800);
  assert.equal(d.standings.length, 20); assert.equal(d.standings.filter(s => s.me).length, 1);
  assert.ok(["chase", "neutral", "protect"].includes(d.mode)); assert.ok(d.you.eRank >= 1 && d.you.eRank <= 20);
  assert.ok(d.you.pWin >= 0 && d.you.pWin <= 100); assert.ok(d.captains.length > 0 && d.captains.every(c => c.pWin >= 0));
});

test("optimum lineup shape for the app", async () => {
  const { model, gws } = await setup();
  const allp = playerDicts(model, gws), w = weightsFor(gws.length);
  const sq = await solve(prune(allp, w), w, 1000), lu = lineup(model, sq, gws);
  assert.equal(lu.xi.length, 11); assert.equal(lu.bench.length, 4); assert.ok(lu.xi.some(p => p.id === lu.captain));
  assert.ok(lu.xi[0].fix.length === gws.length);
});

test("accuracy tracker saves pre-deadline predictions and scores them later", async () => {
  const { model } = await setup();
  const store = {}; const storage = { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = v; } };
  assert.equal(recordPredictions(model, storage, model.deadline[model.nextGw] + 1), false);   // after the deadline: not recorded
  assert.equal(recordPredictions(model, storage, model.deadline[model.nextGw] - 1000), true);
  const saved = JSON.parse(store["fplxi:preds"]); assert.ok(saved[model.nextGw] && Object.keys(saved[model.nextGw].xp).length > 100);
  const events = model.events.map(e => ({ ...e, finished: e.finished || e.id === model.nextGw }));
  const fake = { live: async () => ({ elements: Object.keys(saved[model.nextGw].xp).map(id => ({ id: +id, stats: { total_points: Math.round(saved[model.nextGw].xp[id]) + 1 } })) }) };
  const a = await accuracy(fake, { ...model, events, players: model.players }, storage);
  assert.deepEqual(a.gws, [model.nextGw]); assert.ok(a.all.bias > 0.3 && a.all.bias < 1.7); assert.ok(a.top.act > a.top.pred);
  assert.equal(await accuracy(fake, model, storage), null);                                     // that gameweek is not finished yet
});
