// Reading a team from FPL's public data: squad, selling prices, free transfers, chips left.
import { R } from "./rules.js";

export function estimateFT(hist, nextGw) {
  const rows = [...(hist.current || [])].sort((a, b) => a.event - b.event);
  if (!rows.length) return 1;
  const by = {}; rows.forEach(r => { by[r.event] = r; });
  const chip = {}; (hist.chips || []).forEach(c => { chip[c.event] = c.name; });
  let avail = 1;
  for (let e = rows[0].event + 1; e <= nextGw - 1; e++) {
    const t = by[e] ? by[e].event_transfers : 0;
    const left = (chip[e] === "wildcard" || chip[e] === "freehit") ? avail : Math.max(0, avail - t);
    avail = Math.min(R.maxFT, left + 1);
  }
  return avail;
}

export function chipState(hist, nextGw) {
  const half = nextGw <= R.halfEnd ? 1 : 2, lo = half === 1 ? 1 : R.halfEnd + 1, hi = half === 1 ? R.halfEnd : R.lastGw;
  const used = (hist.chips || []).filter(c => c.event >= lo && c.event <= hi).map(c => c.name);
  return { half, expiresGw: hi, used, available: R.chips.filter(c => !used.includes(c)) };
}

export async function loadTeam(api, model, tid) {
  let gw = model.currentGw;
  if (gw < 1) throw new Error("The season has not started yet, so there is no squad to read.");
  let picks = await api.picks(tid, gw);
  if (picks.active_chip === "freehit" && gw > 1) { gw -= 1; picks = await api.picks(tid, gw); }
  const [info, hist, transfers] = await Promise.all([api.entry(tid), api.history(tid), api.transfers(tid)]);
  const lastIn = {};
  [...transfers].sort((a, b) => String(a.time).localeCompare(String(b.time))).forEach(t => { lastIn[t.element_in] = t.element_in_cost; });
  const ordered = [...picks.picks].sort((a, b) => a.position - b.position), sell = {};
  for (const r of ordered) {
    const p = model.players[r.element], now = p.now_cost, buy = lastIn[r.element] ?? (now - (p.cost_change_start || 0));
    sell[r.element] = now <= buy ? now : buy + Math.floor((now - buy) / 2);
  }
  return {
    tid, gw, picks, info, hist, sell, bank: picks.entry_history.bank, ids: ordered.map(r => r.element),
    captain: (ordered.find(r => r.is_captain) || {}).element,
    ft: estimateFT(hist, model.nextGw), chips: chipState(hist, model.nextGw), swaps: [],
  };
}

// Apply transfers the manager has already queued for the upcoming gameweek (not visible in public data).
export function applySwaps(team, model, swaps) {
  const t = { ...team, ids: [...team.ids], sell: { ...team.sell }, swaps: [] }, warnings = [];
  for (const { out, into } of swaps) {
    const i = t.ids.indexOf(out), po = model.players[out], pi = model.players[into];
    if (i < 0 || !pi || t.ids.includes(into)) continue;
    if (po.element_type !== pi.element_type) { warnings.push(`${pi.web_name} is not the same position as ${po.web_name}.`); continue; }
    t.ids[i] = into; t.bank += t.sell[out] - pi.now_cost; delete t.sell[out]; t.sell[into] = pi.now_cost; t.swaps.push({ out, into });
  }
  const clubs = {}; t.ids.forEach(id => { const c = model.players[id].team; clubs[c] = (clubs[c] || 0) + 1; });
  if (Math.max(...Object.values(clubs)) > R.maxPerClub) warnings.push("Your edited squad has more than 3 players from one club.");
  if (t.bank < 0) warnings.push("Your edited squad is over budget.");
  t.ft = Math.max(0, team.ft - t.swaps.length);
  return { team: t, warnings };
}
