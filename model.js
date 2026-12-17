// Expected-points model. Team goals follow Poisson distributions built from time-weighted attack and
// defence strength; player returns are derived per fixture so doubles and blanks work.
import { R, TUNE } from "./rules.js";

export const num = (x, d = 0) => { const v = parseFloat(x); return Number.isFinite(v) ? v : d; };

const PRIOR = {
  1: { g: 0, a: 0.01, b: 0.30, s: 3.0, y: 0.03, dc: 0 },
  2: { g: 0.04, a: 0.07, b: 0.25, s: 0, y: 0.17, dc: 6.5 },
  3: { g: 0.13, a: 0.12, b: 0.25, s: 0, y: 0.17, dc: 4.5 },
  4: { g: 0.33, a: 0.12, b: 0.30, s: 0, y: 0.14, dc: 2.0 },
};
const MON = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const DAY = 864e5;

export function expHalf(lam) {          // E[floor(K/2)], K ~ Poisson(lam): goals-conceded penalty
  let p = Math.exp(-lam), tot = 0;
  for (let k = 1; k < 16; k++) { p *= lam / k; tot += Math.floor(k / 2) * p; }
  return tot;
}
function lgamma(z) {
  const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lgamma(1 - z);
  z -= 1; let x = c[0];
  for (let i = 1; i < 9; i++) x += c[i] / (z + i);
  const t = z + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
}
export function nbTail(mean, thr, r = 10) {   // P(X >= thr), X ~ negative binomial with the given mean
  if (mean <= 0) return 0;
  const p = r / (r + mean); let cdf = 0;
  for (let k = 0; k < thr; k++) cdf += Math.exp(lgamma(k + r) - lgamma(k + 1) - lgamma(r) + r * Math.log(p) + k * Math.log(1 - p));
  return Math.min(1, Math.max(0, 1 - cdf));
}

export class Model {
  constructor(bs, fixtures, hist = {}) {
    this.teams = {}; bs.teams.forEach(t => { this.teams[t.id] = t; });
    this.players = {}; bs.elements.forEach(p => { this.players[p.id] = p; });
    this.events = bs.events;
    const cur = this.events.filter(e => e.is_current).map(e => e.id);
    const nxt = this.events.filter(e => e.is_next).map(e => e.id);
    const fin = this.events.filter(e => e.finished).map(e => e.id);
    this.currentGw = cur.length ? cur[0] : (fin.length ? Math.max(...fin) : 0);
    this.nextGw = nxt.length ? nxt[0] : this.currentGw + 1;
    this.deadline = {}; this.events.forEach(e => { this.deadline[e.id] = Date.parse(e.deadline_time); });
    this.fixtures = fixtures; this.byGw = {};
    for (const fx of fixtures) if (fx.event) (this.byGw[fx.event] = this.byGw[fx.event] || []).push(fx);
    this.hist = hist;
    this._strengths();
    this._profiles = {}; this._tables = {};
  }
  setHist(h) { this.hist = h; this._profiles = {}; this._tables = {}; }

  _strengths() {
    const gf = {}, ga = {}, gw = {}; this.gp = {}; this.finishedByTeam = {};
    let hg = 0, ag = 0, n = 0;
    const add = (o, k, v) => { o[k] = (o[k] || 0) + v; };
    for (const fx of this.fixtures) {
      if (!(fx.finished || fx.finished_provisional) || fx.team_h_score == null) continue;
      const w = Math.pow(0.5, Math.max(0, this.currentGw - fx.event) / TUNE.halfLifeGw);
      const h = fx.team_h, a = fx.team_a, hs = fx.team_h_score, as = fx.team_a_score;
      add(gf, h, hs * w); add(ga, h, as * w); add(gf, a, as * w); add(ga, a, hs * w);
      add(gw, h, w); add(gw, a, w); hg += hs * w; ag += as * w; n += w;
      add(this.gp, h, 1); add(this.gp, a, 1);
      (this.finishedByTeam[h] = this.finishedByTeam[h] || []).push(fx);
      (this.finishedByTeam[a] = this.finishedByTeam[a] || []).push(fx);
    }
    for (const t in this.finishedByTeam) this.finishedByTeam[t].sort((x, y) => (y.event - x.event) || (y.id - x.id));
    this.avgH = n >= 8 ? hg / n : 1.45; this.avgA = n >= 8 ? ag / n : 1.15;
    this.avgTeam = (this.avgH + this.avgA) / 2;
    const K = TUNE.shrinkGames; this.att = {}; this.dfn = {};
    for (const tid in this.teams) {
      const s = this.teams[tid].strength ?? 3, g = gw[tid] || 0;
      this.att[tid] = ((gf[tid] || 0) / this.avgTeam + K * (1 + 0.12 * (s - 3))) / (g + K);
      this.dfn[tid] = ((ga[tid] || 0) / this.avgTeam + K * (1 - 0.12 * (s - 3))) / (g + K);   // above 1 = leaky
    }
  }
  lam(fx) {
    const h = fx.team_h, a = fx.team_a;
    return [this.avgH * this.att[h] * this.dfn[a], this.avgA * this.att[a] * this.dfn[h]];
  }
  teamFixtures(team, gw) {   // [{opp, home, lf, lc, fx}]
    const out = [];
    for (const fx of this.byGw[gw] || []) {
      const [lh, la] = this.lam(fx);
      if (fx.team_h === team) out.push({ opp: fx.team_a, home: true, lf: lh, lc: la, fx });
      else if (fx.team_a === team) out.push({ opp: fx.team_h, home: false, lf: la, lc: lh, fx });
    }
    return out;
  }
  label(team, gw) {
    const f = this.teamFixtures(team, gw);
    return f.length ? f.map(x => `${this.teams[x.opp].short_name}(${x.home ? "H" : "A"})`).join("/") : "-";
  }
  overview(gws) {
    return gws.map(g => {
      const cnt = {}; for (const fx of this.byGw[g] || []) { cnt[fx.team_h] = (cnt[fx.team_h] || 0) + 1; cnt[fx.team_a] = (cnt[fx.team_a] || 0) + 1; }
      if (!Object.keys(cnt).length) return { gw: g, double: [], blank: [], fixtures: 0 };
      const dbl = Object.keys(cnt).filter(t => cnt[t] >= 2).map(t => this.teams[t].short_name).sort();
      const blk = Object.keys(this.teams).filter(t => !cnt[t]).map(t => this.teams[t].short_name).sort();
      return { gw: g, double: dbl, blank: blk, fixtures: this.byGw[g].length };
    });
  }

  // ----- availability, using FPL's news text for return dates -----
  returnDate(p) {
    const m = /(?:back|until|return(?:s|ing)?(?:\s+on)?)\s+(\d{1,2})\s+([A-Za-z]{3})/i.exec(p.news || "");
    if (!m || MON[m[2].toLowerCase()] == null) return null;
    const ref = this.deadline[this.nextGw] || Date.now(), y0 = new Date(ref).getUTCFullYear();
    let best = null;
    for (const y of [y0 - 1, y0, y0 + 1]) { const d = Date.UTC(y, MON[m[2].toLowerCase()], +m[1]); if (best == null || Math.abs(d - ref) < Math.abs(best - ref)) best = d; }
    return best;
  }
  avail(p, gw) {
    const st = p.status || "a", c = p.chance_of_playing_next_round;
    if (st === "u" || st === "n") return 0;
    if (st === "a" && c == null) return 1;
    const base = c != null ? c / 100 : (st === "d" ? 0.5 : (st === "a" ? 1 : 0));
    const off = Math.max(0, gw - this.nextGw), ret = this.returnDate(p);
    if (ret != null && st !== "a") {
      const match = (this.deadline[gw] || 0) + 3 * DAY;
      if (gw === this.nextGw && c != null) return base;
      return match >= ret ? 0.85 : (match >= ret - 4 * DAY ? 0.3 : 0);
    }
    if (off === 0) return base;
    const target = st === "i" ? 0.8 : (st === "a" ? 1 : 0.9);
    return base + (target - base) * Math.min(1, 0.3 * off);
  }

  // ----- player profile: minutes, per-90 rates, defensive contributions -----
  profile(pid) {
    if (this._profiles[pid]) return this._profiles[pid];
    const p = this.players[pid], pos = p.element_type, pr = PRIOR[pos];
    const mins = num(p.minutes), n90 = mins / 90, w = mins / (mins + TUNE.rateMins);
    const rate = (tot, prior) => w * (n90 > 0 ? tot / n90 : prior) + (1 - w) * prior;
    let g = rate(0.7 * num(p.expected_goals) + 0.3 * num(p.goals_scored), pr.g);
    let a = rate(0.7 * num(p.expected_assists) + 0.3 * num(p.assists), pr.a);
    const b = rate(num(p.bonus), pr.b), y = rate(num(p.yellow_cards), pr.y);
    const s = pos === 1 ? rate(num(p.saves), pr.s) : 0;
    let dc90 = 0;
    if (pos !== 1) {
      let d = num(p.defensive_contribution_per_90, NaN);
      if (!Number.isFinite(d)) d = (p.defensive_contribution != null && n90 > 0) ? num(p.defensive_contribution) / n90 : pr.dc;
      dc90 = w * d + (1 - w) * pr.dc;
    }
    const gp = this.gp[p.team] || 0;
    const em0 = gp >= 3 && mins > 0 ? Math.min(90, mins / gp) : (num(p.selected_by_percent) >= 3 ? 70 : 25);
    const starts = num(p.starts, NaN);
    const p60s = Number.isFinite(starts) && gp >= 3 ? Math.min(1, starts / gp) : Math.min(1, Math.max(0, (em0 - 25) / 55));
    const psubs = (1 - p60s) * Math.min(1, em0 / 40);
    let em = em0, p60 = p60s, psub = psubs, dcEmp = null, usedHist = false;
    const rows = this.hist[pid];
    if (rows && rows.length && gp >= 3) {
      const byFx = {}; rows.forEach(r => { byFx[r.fixture] = r; });
      const games = (this.finishedByTeam[p.team] || []).slice(0, TUNE.recentGames), wts = [1, 0.85, 0.7, 0.6, 0.5, 0.4];
      let sw = 0, sm = 0, s60 = 0, ssub = 0, present = 0;
      games.forEach((fx, i) => {
        const r = byFx[fx.id], m = r ? r.minutes : 0, wt = wts[i];
        if (r) present++;
        sw += wt; sm += wt * m;
        if (m >= 60) s60 += wt; else if (m > 0) ssub += wt;
      });
      if (present >= 3) {
        usedHist = true;
        em = 0.65 * (sm / sw) + 0.35 * em0;
        p60 = 0.65 * (s60 / sw) + 0.35 * p60s;
        psub = 0.65 * (ssub / sw) + 0.35 * psubs;
      }
      const rr = rows.filter(r => r.minutes > 0).slice(-8), rm = rr.reduce((t, r) => t + r.minutes, 0);
      if (rm >= 240 && rr.every(r => r.expected_goals !== undefined)) {
        const wr = rm / (rm + 360);
        g = g * (1 - 0.3 * wr) + 0.3 * wr * (rr.reduce((t, r) => t + num(r.expected_goals), 0) / rm * 90);
        a = a * (1 - 0.3 * wr) + 0.3 * wr * (rr.reduce((t, r) => t + num(r.expected_assists), 0) / rm * 90);
      }
      const full = rows.filter(r => r.minutes >= 60 && r.defensive_contribution !== undefined).slice(-8);
      if (pos !== 1 && full.length >= 5) dcEmp = full.filter(r => num(r.defensive_contribution) >= R.dcThreshold[pos]).length / full.length;
    }
    if (p60 + psub > 1) { const t = p60 + psub; p60 /= t; psub /= t; }
    return (this._profiles[pid] = { pos, g, a, b, s, y, dc90, em, p60, psub, dcEmp, usedHist });
  }

  dcProb(prof) {   // chance of reaching the defensive-contribution threshold in a full game
    if (prof.pos === 1) return 0;
    const papp = prof.p60 + prof.psub, lamDc = prof.dc90 * Math.min(1, prof.em / 90 / Math.max(papp, 0.3));
    const pd = nbTail(lamDc, R.dcThreshold[prof.pos]);
    return prof.dcEmp != null ? 0.5 * pd + 0.5 * prof.dcEmp : pd;
  }

  fixtureXp(prof, av, lf, lc, nfix) {
    const { pos, em, p60, psub } = prof;
    if (av <= 0 || em <= 0) return 0;
    const af = lf / this.avgTeam, df = lc / this.avgTeam, m90 = em / 90, papp = p60 + psub;
    let pts = psub + 2 * p60;
    pts += prof.g * m90 * af * R.goalPts[pos] + prof.a * m90 * af * 3;
    pts += p60 * Math.exp(-lc) * R.csPts[pos];
    if (pos <= 2) pts -= p60 * expHalf(lc);
    if (pos === 1) pts += prof.s * m90 * df / 3;
    pts += prof.b * m90 * (0.7 + 0.3 * af);
    pts -= prof.y * m90;
    if (pos >= 2) {
      const pd = this.dcProb(prof);
      pts += R.dcPts * (p60 * pd + psub * pd * 0.15);
    }
    if (nfix >= 2) pts *= em >= 80 ? TUNE.dgwElite : TUNE.dgwOther;
    return av * pts;
  }

  // expected points: ids and one Float64Array per player (a value per gameweek)
  table(gws) {
    const key = gws.join(",");
    if (this._tables[key]) return this._tables[key];
    const ids = Object.keys(this.players).map(Number).sort((a, b) => a - b), rows = [];
    for (const pid of ids) {
      const p = this.players[pid], prof = this.profile(pid), arr = new Float64Array(gws.length);
      gws.forEach((g, j) => {
        const av = this.avail(p, g), fs = this.teamFixtures(p.team, g);
        let tot = 0;
        for (const f of fs) tot += this.fixtureXp(prof, av, f.lf, f.lc, fs.length);
        if (g === this.nextGw && TUNE.epBlend > 0 && tot > 0) {
          const ep = num(p.ep_next, null);
          if (ep !== null) tot = (1 - TUNE.epBlend) * tot + TUNE.epBlend * ep;
        }
        arr[j] = tot;
      });
      rows.push(arr);
    }
    return (this._tables[key] = { ids, rows });
  }
}
