// The phone app: screens and interactions. All calculation runs on the device.
import { makeApi } from "./api.js";
import { loadModel, enrich, horizonGws, playerDicts, lineup, shape } from "./engine.js";
import { prune, solve, transferOptions } from "./optimizer.js";
import { chipPlan, weightsFor } from "./chips.js";
import { loadTeam, applySwaps } from "./team.js";
import { liveView } from "./live.js";
import { analyse } from "./league.js";
import { R } from "./rules.js";
import { recordPredictions, accuracy } from "./accuracy.js";

const $ = (s, e = document) => e.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const read = (k, d) => { try { const v = localStorage.getItem("fplxi:" + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } };
const write = (k, v) => { try { localStorage.setItem("fplxi:" + k, JSON.stringify(v)); } catch (e) { /* storage full or blocked */ } };
const fx = n => (n > 0 ? "+" : "") + n.toFixed(1);
const api = makeApi({ storage: window.localStorage });

const S = { team: read("team", 0), league: read("league", 0), tab: read("tab", "squad"), sub: null, hz: { moves: 5, wc: 6 }, fhgw: 0, n: 0, pm: {}, gws: [] };
let M = null, BASE = null, OV = { swaps: [], ft: null, chips: null };

// ---------- shared loading ----------
function busy(msg) { const el = $("#out") || $("#view"); el.innerHTML = `<div class="busy"><span class="spin"></span><span id="bmsg">${esc(msg)}</span></div>`; }
const say = msg => { const e = $("#bmsg"); if (e) e.textContent = msg; };
const fail = e => `<div class="err"><b>That did not load</b><p>${esc(e.message || e)}</p><button class="btn" data-act="retry">Try again</button></div>`;
const needTeam = () => `<div class="empty"><h3>Add your team</h3><p>Enter your FPL team id to see your squad, transfers, chips, live points and mini-league odds.</p><button class="btn" data-act="settings">Enter team id</button></div>`;

async function model() {
  if (!M || Date.now() - M.loadedAt > 10 * 60e3) {
    const m = await loadModel(api); m.loadedAt = Date.now(); m.enriched = new Set();
    if (M) m.setHist(M.hist); M = m;
  }
  return M;
}
async function team() {
  const m = await model();
  if (!BASE || BASE.tid !== S.team || BASE.gwKey !== m.nextGw) {
    BASE = await loadTeam(api, m, S.team); BASE.gwKey = m.nextGw;
    const o = read("ov:" + S.team, null);
    OV = o && o.gw === m.nextGw ? o : { gw: m.nextGw, swaps: [], ft: null, chips: null };
  }
  const b = { ...BASE, ft: OV.ft ?? BASE.ft, chips: { ...BASE.chips, available: OV.chips ?? BASE.chips.available } };
  const r = applySwaps(b, m, OV.swaps);
  return { ...r.team, estFt: BASE.ft, warnings: r.warnings };
}
const saveOv = () => write("ov:" + S.team, { ...OV, gw: M.nextGw });
async function prepared(gws, keep = []) {   // model with recent-game history for the players that matter
  const m = await model(), key = gws.join(",") + "|" + keep.join(",");
  if (!m.enriched.has(key)) { await enrich(api, m, gws, keep, say); m.enriched.add(key); }
  recordPredictions(m, localStorage);
  return m;
}

// ---------- pitch and sheets ----------
function tile(p, lu) {
  S.pm[p.id] = p;
  const st = ["i", "s", "u"].includes(p.status) ? "i" : (p.status === "d" || (p.chance != null && p.chance < 100)) ? "d" : "";
  return `<button class="pl" data-act="tile" data-id="${p.id}"><b>${esc(p.name)}</b><small>${esc(p.fix[0])}</small><em>${p.xp[0].toFixed(1)}</em>` +
    (p.id === lu.captain ? '<span class="c">C</span>' : p.id === lu.vice ? '<span class="v">V</span>' : "") + (st ? `<span class="st ${st}"></span>` : "") + "</button>";
}
const pitch = lu => `<div class="pitch">${["GKP", "DEF", "MID", "FWD"].map(pos => `<div class="row">${lu.xi.filter(p => p.pos === pos).map(p => tile(p, lu)).join("")}</div>`).join("")}</div>` +
  `<div class="benchrow">${lu.bench.map(p => tile(p, lu)).join("")}</div>`;
function openSheet(html) { $("#sheetin").innerHTML = html; $("#sheet").classList.add("on"); }
function sheetPlayer(id) {
  const p = S.pm[id]; if (!p) return;
  openSheet(`<h2>${esc(p.name)}</h2><div class="note">${esc(p.team)} ${esc(p.pos)}, £${p.price.toFixed(1)}m${p.sell != null ? `, selling at £${p.sell.toFixed(1)}m` : ""}</div>` +
    (p.news ? `<div class="banner"><p>${esc(p.news)}${p.chance != null ? ` (${p.chance}% chance of playing)` : ""}</p></div>` : "") +
    `<table><tr><th>Gameweek</th><th>Fixture</th><th>Expected pts</th></tr>${p.xp.map((x, i) => `<tr><td>GW${S.gws[i] ?? i + 1}</td><td>${esc(p.fix[i])}</td><td>${x.toFixed(1)}</td></tr>`).join("")}` +
    `<tr><td><b>Total</b></td><td></td><td><b>${p.xpTotal.toFixed(1)}</b></td></tr></table><p><button class="btn ghost" data-act="close">Close</button></p>`);
}
const seg = (items, cur) => `<div class="seg">${items.map(([v, t]) => `<button class="${v === cur ? "on" : ""}" data-act="seg" data-v="${v}">${t}</button>`).join("")}</div>`;

// ---------- Squad ----------
const V = {};
V.squad = async function () {
  const n = ++S.n, sub = S.sub || (S.team ? "mine" : "fh"), el = $("#view");
  let ctl = "";
  if (sub === "fh" && M) ctl = `<div class="bar"><label for="fhgw">Gameweek</label><select id="fhgw" data-ch="fhgw">${Array.from({ length: 8 }, (_, i) => M.nextGw + i).filter(g => g <= R.lastGw).map(g => `<option value="${g}" ${g === (S.fhgw || M.nextGw) ? "selected" : ""}>GW${g}</option>`).join("")}</select></div>`;
  if (sub === "wc") ctl = `<div class="bar"><label for="wch">Look ahead</label><select id="wch" data-ch="wch">${[4, 6, 8, 10].map(h => `<option value="${h}" ${h === S.hz.wc ? "selected" : ""}>${h} gameweeks</option>`).join("")}</select></div>`;
  el.innerHTML = seg([["mine", "My XI"], ["fh", "Free Hit"], ["wc", "Wildcard"]], sub) + ctl + `<div id="out"></div>`;
  busy("Loading the latest FPL data");
  try {
    let m = await model(), t = null;
    if (S.team) { t = await team(); }
    if (sub === "mine" && !S.team) { $("#out").innerHTML = needTeam(); return; }
    const gws = sub === "fh" ? [S.fhgw || m.nextGw] : horizonGws(m, sub === "wc" ? S.hz.wc : 5);
    m = await prepared(horizonGws(m, 6), t ? t.ids : []);
    const allp = playerDicts(m, gws); let lu, head, foot;
    S.gws = gws;
    if (sub === "mine") {
      for (const id in t.sell) allp[id].sell = t.sell[id];
      lu = lineup(m, t.ids.map(i => allp[i]), gws);
      head = `<div class="sum"><span class="big cond">${lu.xp.toFixed(1)}</span><span>expected points in GW${lu.gw} with the best XI (${lu.formation}), captain included</span></div>`;
      const value = Object.values(t.sell).reduce((a, b) => a + b, 0) / 10;
      foot = `<p class="note">${esc(t.info.name || "")}: squad worth £${value.toFixed(1)}m with £${(t.bank / 10).toFixed(1)}m in the bank. This is your team as of the last deadline${OV.swaps.length ? `, plus the ${OV.swaps.length} change${OV.swaps.length > 1 ? "s" : ""} you added` : ""}.</p>` +
        (t.warnings.length ? `<div class="banner"><p>${esc(t.warnings.join(" "))}</p></div>` : "") +
        `<button class="btn ghost" data-act="editor">Already made transfers this week? Add them</button>`;
    } else {
      const w = weightsFor(gws.length);
      const budget = t ? t.bank + Object.values(t.sell).reduce((a, b) => a + b, 0) : R.startBudget;
      busy(sub === "fh" ? "Building the best one-week squad" : "Building the best Wildcard squad");
      const sq = await solve(prune(allp, w), w, budget, { timeLimit: 25 });
      if (!sq) throw new Error("No valid squad found within the budget.");
      if (n !== S.n) return;
      lu = lineup(m, sq, gws);
      const total = sub === "fh" ? lu.xp : gws.reduce((s, _, j) => s + lineup(m, sq, gws, j).xp, 0);
      const cost = sq.reduce((a, c) => a + c.cost, 0);
      head = `<div class="sum"><span class="big cond">${total.toFixed(1)}</span><span>${sub === "fh" ? "expected points in GW" + lu.gw : "expected points over " + gws.length + " gameweeks"} (${lu.formation} in GW${lu.gw})</span></div>`;
      foot = `<p class="note">Squad cost £${(cost / 10).toFixed(1)}m of a £${(budget / 10).toFixed(1)}m budget${t ? " (your team value plus bank)" : ""}. ${sub === "fh" ? "Free Hit squads are built for one gameweek only." : "Wildcard squads balance every gameweek in the window."}</p>`;
    }
    if (n === S.n) $("#out").innerHTML = head + pitch(lu) + foot;
  } catch (e) { if (n === S.n) $("#out").innerHTML = fail(e); }
};

// ---------- Transfers ----------
V.moves = async function () {
  const n = ++S.n, el = $("#view");
  if (!S.team) { el.innerHTML = needTeam(); return; }
  el.innerHTML = `<div id="ctl"></div><div id="out"></div>`; busy("Loading your team");
  try {
    let m = await model(), t = await team(); const gws = horizonGws(m, S.hz.moves);
    $("#ctl").innerHTML = `<div class="bar"><label>Free transfers</label><div class="step">${[0, 1, 2, 3, 4, 5].map(k => `<button class="${k === t.ft ? "on" : ""}" data-act="ft" data-v="${k}">${k}</button>`).join("")}</div></div>
      <div class="note">${OV.ft == null ? "Worked out from your transfer history" : "Set by you"}${OV.swaps.length ? `; ${OV.swaps.length} already used on your edits` : ""}. Wildcard and Free Hit do not use up banked transfers.</div>
      <div class="bar"><label for="mh">Look ahead</label><select id="mh" data-ch="mh">${[3, 5, 8].map(h => `<option value="${h}" ${h === S.hz.moves ? "selected" : ""}>${h} gameweeks</option>`).join("")}</select></div>`;
    m = await prepared(horizonGws(m, 8), t.ids);
    const allp = playerDicts(m, gws), w = weightsFor(gws.length); S.gws = gws;
    busy("Testing transfer options");
    const { options } = await transferOptions(allp, w, t.bank, t.ids, t.sell, t.ft, Math.min(4, t.ft + 2), { progress: say });
    if (n !== S.n) return;
    options.sort((a, b) => b.net - a.net);
    const verdict = options[0].k === 0 ? "Your best move is to keep the squad and bank the transfer." : `Best plan: ${options[0].k} transfer${options[0].k > 1 ? "s" : ""}.`;
    $("#out").innerHTML = `<p class="note">${verdict} Gains are extra expected points (xP) over the next ${gws.length} gameweeks, after any hit. Bank £${(t.bank / 10).toFixed(1)}m.</p>` +
      options.map((o, i) => {
        const lu = lineup(m, o.squad, gws), cap = lu.xi.find(p => p.id === lu.captain);
        return `<section class="opt ${i === 0 ? "best" : ""}"><header><h3>${o.k === 0 ? "Keep your squad" : `${o.k} transfer${o.k > 1 ? "s" : ""}`}</h3>${o.hits ? `<span class="tag hit">-${o.hits * R.hitCost} hit</span>` : ""}<span class="gain ${o.gain > 0.05 ? "pos" : o.gain < -0.05 ? "neg" : ""}">${fx(o.gain)}</span></header>` +
          o.moves.map(mv => { const a = shape(m, mv.out, gws), b = shape(m, mv.into, gws); return `<div class="mv"><div class="o"><i>Sell</i>${esc(a.name)}<small>${esc(a.team)} £${(a.sell ?? a.price).toFixed(1)}m, ${a.xpTotal.toFixed(1)} xP</small></div><div class="n"><i>Buy</i>${esc(b.name)}<small>${esc(b.team)} £${b.price.toFixed(1)}m, ${b.xpTotal.toFixed(1)} xP</small></div></div>`; }).join("") +
          (o.k ? `<div class="note">Net spend £${(o.spent / 10).toFixed(1)}m. Captain after: ${esc(cap.name)}.</div>` : "") + "</section>";
      }).join("");
  } catch (e) { if (n === S.n) $("#out").innerHTML = fail(e); }
};

// ---------- Chips ----------
V.chips = async function () {
  const n = ++S.n, el = $("#view");
  if (!S.team) { el.innerHTML = needTeam(); return; }
  el.innerHTML = `<div id="ctl"></div><div id="out"></div>`; busy("Loading your team");
  try {
    let m = await model(), t = await team(); const gws = horizonGws(m, 10), st = t.chips;
    const left = m.deadline[R.halfEnd] - Date.now(), days = Math.max(0, Math.ceil(left / 864e5));
    $("#ctl").innerHTML = `<div class="tg">${R.chips.map(k => `<button class="${st.available.includes(k) ? "on" : ""}" data-act="chiptoggle" data-v="${k}">${R.chipNames[k]}</button>`).join("")}</div>` +
      `<p class="note">${st.half === 1 ? `Chips on show are the ones you still have from the first set. They expire at the GW${R.halfEnd} deadline${days ? ` (in about ${days} days)` : ""}; a fresh set arrives from GW${R.halfEnd + 1}.` : "Chips on show are the ones you still have from the second set."} Tap a chip to switch it off or on if our record of your chips is wrong.</p>`;
    m = await prepared(horizonGws(m, 8), t.ids);
    const allp = playerDicts(m, gws); S.gws = gws; busy("Scanning the next ten gameweeks. This takes a little while");
    const plan = await chipPlan(allp, gws, t.ids, t.sell, t.bank, t.ft, st, { progress: say });
    if (n !== S.n) return;
    const ov = m.overview(gws).filter(o => o.double.length || o.blank.length);
    const ovh = ov.length ? `<div class="card"><h3>Double and blank gameweeks</h3>${ov.map(o => `<div class="ov"><b>GW${o.gw}</b>${o.double.length ? `${o.double.length} teams play twice (${esc(o.double.join(", "))}). ` : ""}${o.blank.length ? `${o.blank.length} teams have no match (${esc(o.blank.join(", "))}).` : ""}</div>`).join("")}</div>` : "";
    const bars = (set, b) => { const max = Math.max(...set.all.map(r => r.gain), 0.1); return `<div class="bars">${set.all.map(r => `<div class="${r.gw === b.gw ? "top" : ""}"><i style="height:${Math.max(2, Math.max(0, r.gain) / max * 100)}%"></i>${r.gw}</div>`).join("")}</div>`; };
    const block = (k, set, title) => {
      if (!set || !set.best.length) return "";
      const b = set.best[0];
      const why = k === "wildcard" ? `Play it in GW${b.gw}: ${fx(b.gain)} expected points over ${b.horizon} gameweeks versus your best normal transfers.`
        : `Best in GW${b.gw}: ${fx(b.gain)} expected points${b.player ? ` (captain ${esc(b.player)})` : ""}.` + (set.best[1] ? ` Next best GW${set.best[1].gw}, ${fx(set.best[1].gain)}.` : "");
      return `<div class="set"><b>${title}</b><div class="best">${why}</div>${k === "wildcard" ? "" : bars(set, b)}</div>`;
    };
    const order = ["wildcard", "freehit", "bboost", "3xc"];
    const cards = order.map(k => {
      const p = plan[k], inner = block(k, p.set1, st.half === 1 ? `Use before the GW${R.halfEnd} deadline` : "Second set") + block(k, p.set2, "Fresh set from GW" + (R.halfEnd + 1));
      if (!inner) return st.available.includes(k) ? "" : `<section class="card chip"><h3>${R.chipNames[k]}</h3><div class="note">Already used in this half.</div></section>`;
      return `<section class="card chip"><h3>${R.chipNames[k]}</h3>${inner}</section>`;
    }).join("");
    $("#out").innerHTML = ovh + cards + `<p class="note">Bench Boost and Triple Captain use your current squad; Free Hit and Wildcard rebuild it. Gains are estimates and change with injuries and team news.</p>`;
  } catch (e) { if (n === S.n) $("#out").innerHTML = fail(e); }
};

// ---------- Live ----------
const STATE = { done: "Played", live: "Playing now", yet: "To play", dnp: "Did not play", blank: "No match" };
V.live = async function (quiet) {
  const n = ++S.n, el = $("#view");
  if (!S.team) { el.innerHTML = needTeam(); return; }
  if (!quiet) { el.innerHTML = `<div id="out"></div>`; busy("Loading live points"); }
  try {
    const m = await model(), gw = S.livegw || m.currentGw;
    const picks = await api.picks(S.team, gw), t = m.table([gw]), xp = {}; t.ids.forEach((id, i) => { xp[id] = t.rows[i][0]; });
    const d = await liveView(api, m, picks, gw, xp);
    if (n !== S.n) return; S.livegw = d.gw;
    const li = r => `<li class="${r.state === "live" ? "live" : ""} ${r.mult ? "" : "bn"} ${r.state === "dnp" ? "dnp" : ""}"><span class="pos">${r.pos}</span><div class="nm"><b>${esc(r.name)}</b> ${r.effCaptain ? '<span class="tag hit">C</span>' : ""}${r.subbedIn ? '<span class="tag">Subbed in</span>' : ""}${r.subbedOut ? '<span class="tag">Subbed out</span>' : ""}<small>${STATE[r.state]}: ${esc(r.label)}${r.minutes ? `, ${r.minutes} min` : ""}</small></div><div class="pts">${r.points * (r.mult || 1)}${r.mult > 1 ? `<small>x${r.mult}</small>` : ""}</div></li>`;
    el.innerHTML = `<div class="live-h"><div><span class="big cond">${d.net}</span><small>GW${d.gw} points${d.hits ? `, after a ${d.hits} point hit` : ""}${d.chip ? `, ${R.chipNames[d.chip] || d.chip} active` : ""}</small></div><div class="nv"><button data-act="gw" data-v="-1" aria-label="Previous gameweek">&lsaquo;</button><button data-act="gw" data-v="1" aria-label="Next gameweek">&rsaquo;</button></div></div>` +
      `<p class="note">Projected finish about <b>${d.projected}</b> (live points plus expected points still to come). Bonus is provisional until games are confirmed. Updates every minute.</p><ul class="l">${d.rows.slice(0, 11).map(li).join("")}</ul><p class="note">Bench</p><ul class="l">${d.rows.slice(11).map(li).join("")}</ul>`;
  } catch (e) { if (n === S.n) el.innerHTML = fail(e); }
};

// ---------- League ----------
V.league = async function () {
  const n = ++S.n, el = $("#view");
  if (!S.team) { el.innerHTML = needTeam(); return; }
  el.innerHTML = `<div id="ctl"></div><div id="out"></div>`; busy("Loading your leagues");
  try {
    let m = await model(); const info = await api.entry(S.team);
    const ls = (info.leagues?.classic || []).map(l => ({ id: l.id, name: l.name, kind: l.league_type })).sort((a, b) => (a.kind !== "x") - (b.kind !== "x") || a.name.localeCompare(b.name));
    if (!ls.length) { $("#out").innerHTML = '<div class="empty"><p>No classic leagues found for this team.</p></div>'; return; }
    if (!ls.some(l => l.id === S.league)) S.league = ls[0].id;
    $("#ctl").innerHTML = `<div class="bar"><label for="lg">League</label><select id="lg" data-ch="league">${ls.map(l => `<option value="${l.id}" ${l.id === S.league ? "selected" : ""}>${esc(l.name)}</option>`).join("")}</select></div>`;
    busy("Reading your rivals' teams");
    const page = await api.standings(S.league), res = page.standings.results.slice(0, 30);
    const ent = res.map(r => ({ entry: r.entry, name: r.entry_name, manager: r.player_name, total: r.total, rank: r.rank }));
    if (!ent.some(e => e.entry === S.team)) ent.push({ entry: S.team, name: info.name || "You", manager: "You", total: info.summary_overall_points || 0, rank: null });
    const getPicks = async tid => { try { let g = m.currentGw, p = await api.picks(tid, g); if (p.active_chip === "freehit" && g > 1) p = await api.picks(tid, g - 1); return p.picks; } catch (e) { return null; } };
    const queue = [...ent]; const rows = [];
    await Promise.all(Array.from({ length: 6 }, async () => { while (queue.length) { const e = queue.shift(), p = await getPicks(e.entry); if (p) rows.push({ ...e, picks: p }); } }));
    if (!rows.some(r => r.entry === S.team)) throw new Error("Could not read your squad for this league.");
    m = await prepared(horizonGws(m, 2), rows.find(r => r.entry === S.team).picks.map(p => p.element));
    busy("Simulating the next gameweek 3,000 times");
    await new Promise(r => setTimeout(r, 30));
    const t = m.table([m.nextGw]), xp = {}; t.ids.forEach((id, i) => { xp[id] = t.rows[i][0]; });
    const d = analyse(m, rows, S.team, xp, 3000);
    if (n !== S.n) return;
    const y = d.you, pc = v => v == null ? "n/a" : v.toFixed(0) + "%", title = { chase: "Chase", protect: "Protect your lead", neutral: "Stay close" }[d.mode];
    $("#out").innerHTML = `<div class="banner ${d.mode}"><h3>${title}</h3><p>${esc(d.strategy)}</p></div>
    <div class="stat"><div><b class="cond">${y.eRank.toFixed(1)}</b><span>Expected rank after GW${d.gw}</span></div><div><b class="cond">${pc(y.pWin)}</b><span>Win league</span></div><div><b class="cond">${pc(y.pTop3)}</b><span>Top three</span></div><div><b class="cond">${pc(y.pBeatLeader)}</b><span>Beat leader this week</span></div></div>
    <div class="card"><h3>Captain options</h3><div class="wrap"><table><tr><th>Player</th><th>Rivals</th><th>Team pts</th><th>Win</th><th>Beat leader</th></tr>${d.captains.map(c => `<tr><td>${esc(c.name)}${c.isCurrent ? " (current)" : ""}</td><td>${c.rivalsPct}%</td><td>${c.expPts}</td><td>${pc(c.pWin)}</td><td>${pc(c.pBeatLeader)}</td></tr>`).join("")}</table></div><p class="note">Rivals shows how many of your rivals captain that player. A low number makes the pick a differential.</p></div>
    <div class="card"><h3>Your differentials</h3>${d.differentials.length ? d.differentials.map(p => `<div class="ov"><b>${esc(p.name)}</b>${p.rivalsPct}% of rivals own him, ${p.xp.toFixed(1)} expected points</div>`).join("") : '<p class="note">No low-owned players in your squad.</p>'}</div>
    <div class="card"><h3>Template players you do not own</h3>${d.template.length ? d.template.map(p => `<div class="ov"><b>${esc(p.name)}</b>${p.rivalsPct}% of rivals own him, ${p.xp.toFixed(1)} expected points, £${p.price.toFixed(1)}m</div>`).join("") : '<p class="note">None. You own the players your rivals rely on.</p>'}</div>
    <div class="card"><h3>${esc(page.league?.name || "League")}</h3><div class="wrap"><table><tr><th>Team</th><th>Points</th><th>Exp. rank</th></tr>${d.standings.map(s => `<tr class="${s.me ? "me" : ""}"><td>${esc(s.name)}</td><td>${s.total}</td><td>${s.eRank.toFixed(1)}</td></tr>`).join("")}</table></div></div>
    <p class="note">Based on rivals' teams at the last deadline (changes made since are not visible) and ${d.sims.toLocaleString()} simulated gameweeks including auto-subs. Rival chips are not simulated.</p>`;
  } catch (e) { if (n === S.n) $("#out").innerHTML = fail(e); }
};

// ---------- squad editor ----------
function candidateList(out, q) {
  const m = M, t = BASE, po = m.players[out], text = (q || "").toLowerCase();
  const eff = new Set(t.ids.map(id => (OV.swaps.find(s => s.out === id) || {}).into || id));
  const bank = t.bank + OV.swaps.reduce((a, x) => a + (t.sell[x.out] || 0) - m.players[x.into].now_cost, 0);
  const cap = (t.sell[out] ?? po.now_cost) + bank;
  const list = Object.values(m.players).filter(p => p.element_type === po.element_type && !eff.has(p.id) && p.status !== "u" && p.status !== "n" &&
    p.now_cost <= cap && (!text || p.web_name.toLowerCase().includes(text))).sort((a, b) => parseFloat(b.total_points) - parseFloat(a.total_points)).slice(0, 40);
  return list.length ? list.map(p => `<li data-act="pickin" data-out="${out}" data-id="${p.id}" style="cursor:pointer"><span class="pos">${esc(m.teams[p.team].short_name)}</span><div class="nm"><b>${esc(p.web_name)}</b><small>£${(p.now_cost / 10).toFixed(1)}m, ${p.total_points} pts</small></div></li>`).join("") : `<li><div class="nm"><small>No one you can afford matches.</small></div></li>`;
}
function editor(step = {}) {
  const m = M, t = BASE; if (!m || !t) return;
  const name = id => m.players[id].web_name;
  let html = `<h2>Transfers already made</h2><p class="note">FPL only shares your team as of the last deadline. If you have already queued transfers for the next gameweek, add them here so the advice starts from your real squad.</p>`;
  if (OV.swaps.length) html += `<ul class="l">${OV.swaps.map((s, i) => `<li><div class="nm"><b>${esc(name(s.out))}</b> replaced by <b>${esc(name(s.into))}</b></div><button class="btn ghost" data-act="undoswap" data-i="${i}">Undo</button></li>`).join("")}</ul>`;
  if (step.out == null) {
    html += `<p class="note">Tap the player you transferred out.</p><ul class="l">${t.ids.filter(id => !OV.swaps.some(s => s.out === id)).map(id => `<li data-act="pickout" data-id="${id}" style="cursor:pointer"><span class="pos">${R.pos[m.players[id].element_type]}</span><div class="nm"><b>${esc(name(id))}</b></div></li>`).join("")}</ul>`;
  } else {
    html += `<p class="note">Who replaced ${esc(name(step.out))}?</p><input id="eq" placeholder="Search by name" data-out="${step.out}"><ul class="l" id="eqlist">${candidateList(step.out, "")}</ul>`;
  }
  openSheet(html + `<p><button class="btn ghost" data-act="close">Done</button></p>`);
}

async function fillAccuracy() {
  const el = $("#acc"); if (!el) return;
  try {
    const a = await accuracy(api, await model(), localStorage);
    el.innerHTML = !a ? "The app now saves its predictions before every deadline. After your first full gameweek this panel shows how close they were to real points."
      : `Over GW${a.gws.join(", ")} (${a.all.n} player-games): average miss ${a.all.mae} points, and it ${a.all.bias > 0 ? "under" : "over"}-estimates by ${Math.abs(a.all.bias)} on average. ` +
        Object.entries(a.byPos).map(([k, v]) => `${k} ${v.bias > 0 ? "+" : ""}${v.bias}`).join(", ") + " (actual minus predicted)." +
        (a.top ? ` The 30 players it rated highest were predicted at ${a.top.pred} and scored ${a.top.act} on average.` : "");
  } catch (e) { el.textContent = "Could not load results right now."; }
}

// ---------- actions ----------
const A = {
  tab: d => show(d.v), seg: d => { S.sub = d.v; show(S.tab); }, tile: d => sheetPlayer(+d.id), close: () => $("#sheet").classList.remove("on"),
  retry: () => show(S.tab),
  ft: d => { OV.ft = +d.v; saveOv(); show("moves"); },
  chiptoggle: d => { const cur = (OV.chips ?? BASE.chips.available).slice(); OV.chips = cur.includes(d.v) ? cur.filter(c => c !== d.v) : [...cur, d.v]; saveOv(); show("chips"); },
  gw: d => { const top = M ? M.currentGw : 38; S.livegw = Math.min(top, Math.max(1, (S.livegw || top) + +d.v)); show("live"); },
  editor: () => editor(),
  pickout: d => editor({ out: +d.id }),
  pickin: d => { OV.swaps.push({ out: +d.out, into: +d.id }); saveOv(); A.close(); show(S.tab); },
  undoswap: d => { OV.swaps.splice(+d.i, 1); saveOv(); editor(); show(S.tab); },
  settings: () => { openSheet(`<h2>Your team</h2><p class="note">Open the FPL website, tap Points, and read the number in the address: fantasy.premierleague.com/entry/<b>1234567</b>/event/1.</p><label for="tid">Team id</label><input id="tid" inputmode="numeric" value="${S.team || ""}" placeholder="e.g. 1234567"><button class="btn" data-act="saveteam">Save team</button> <button class="btn ghost" data-act="close">Cancel</button><h2 style="margin-top:22px">How accurate is it?</h2><div id="acc" class="note">Checking...</div><h2 style="margin-top:22px">How it works</h2><p class="note">Expected points come from a goals model (Poisson, weighted towards recent results) plus each player's recent minutes, expected goals and assists, defensive contributions, bonus, cards and injury news, for every fixture including doubles and blanks. Squads and transfers are solved exactly with an optimiser, using your real selling prices and the 2026/27 rules (4-point hits, up to 5 banked free transfers, two chip sets with the first expiring at the GW${R.halfEnd} deadline).</p>`); fillAccuracy(); },
  saveteam: () => { const v = parseInt($("#tid").value, 10); if (!v) { $("#tid").focus(); return; } S.team = v; S.league = 0; S.livegw = 0; S.sub = null; BASE = null; write("team", v); write("league", 0); A.close(); show(S.tab); },
};
const CH = {
  fhgw: e => { S.fhgw = +e.value; show("squad"); }, wch: e => { S.hz.wc = +e.value; show("squad"); },
  mh: e => { S.hz.moves = +e.value; show("moves"); }, league: e => { S.league = +e.value; write("league", S.league); show("league"); },
};
document.addEventListener("click", e => {
  if (e.target.id === "sheet") return A.close();
  const b = e.target.closest("[data-act]");
  if (b && A[b.dataset.act] && b.tagName !== "INPUT" && b.tagName !== "SELECT") A[b.dataset.act](b.dataset);
});
document.addEventListener("change", e => { const a = e.target.dataset && e.target.dataset.ch; if (a && CH[a]) CH[a](e.target); });
document.addEventListener("input", e => { if (e.target.id === "eq") $("#eqlist").innerHTML = candidateList(+e.target.dataset.out, e.target.value); });

function show(tab) {
  S.tab = tab; write("tab", tab);
  document.querySelectorAll("#tabs button").forEach(b => b.classList.toggle("on", b.dataset.v === tab));
  V[tab](); window.scrollTo(0, 0);
}
async function clock() {
  try {
    const m = await model(), ms = m.deadline[m.nextGw] - Date.now();
    let t = "";
    if (ms > 0) { const mm = Math.floor(ms / 60000), d = Math.floor(mm / 1440), h = Math.floor(mm % 1440 / 60); t = d ? `${d}d ${h}h to deadline` : `${h}h ${mm % 60}m to deadline`; } else t = "Deadline passed";
    $("#gwbox").innerHTML = `<b>GW${m.nextGw}</b>${esc(t)}`;
  } catch (e) { /* shown by the active view */ }
}
window.addEventListener("load", () => {
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
  clock(); setInterval(clock, 60000);
  setInterval(() => { if (S.tab === "live" && !document.hidden) V.live(true); }, 60000);
  show(S.tab);
});
