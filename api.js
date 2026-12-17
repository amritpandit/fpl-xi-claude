// Data layer. All requests go to this site's own /api/ path (relayed to FPL by the Worker).
export class ApiError extends Error { constructor(m, status = 0) { super(m); this.status = status; } }

export function makeApi({ fetchFn = (...a) => fetch(...a), base = "/api", storage = null, now = Date.now } = {}) {
  const mem = new Map();
  async function get(path, ttl) {
    const hit = mem.get(path);
    if (hit && now() - hit.t < ttl * 1000) return hit.v;
    let r;
    try { r = await fetchFn(base + path); } catch (e) { throw new ApiError("Could not reach the server. Check your internet connection."); }
    if (!r.ok) {
      let msg = null; try { msg = (await r.json()).error; } catch (e) { /* ignore */ }
      throw new ApiError(msg || `FPL returned an error (${r.status}). The game may be updating; try again in a few minutes.`, r.status);
    }
    const v = await r.json(); mem.set(path, { t: now(), v }); return v;
  }
  const keep = (id, rows) => rows.map(r => ({ fixture: r.fixture, round: r.round, minutes: r.minutes, goals_scored: r.goals_scored, assists: r.assists,
    expected_goals: r.expected_goals, expected_assists: r.expected_assists, defensive_contribution: r.defensive_contribution, total_points: r.total_points })).slice(-12);
  async function summary(id) {
    const k = `fplxi:es:${id}`;
    if (storage) { try { const c = JSON.parse(storage.getItem(k)); if (c && now() - c.t < 3 * 3600e3) return c.rows; } catch (e) { /* ignore */ } }
    const rows = keep(id, (await get(`/element-summary/${id}/`, 600)).history || []);
    if (storage) { try { storage.setItem(k, JSON.stringify({ t: now(), rows })); } catch (e) { /* quota */ } }
    return rows;
  }
  return {
    bootstrap: () => get("/bootstrap-static/", 300), fixtures: () => get("/fixtures/", 300),
    live: gw => get(`/event/${gw}/live/`, 30), entry: t => get(`/entry/${t}/`, 300), history: t => get(`/entry/${t}/history/`, 300),
    transfers: t => get(`/entry/${t}/transfers/`, 300), picks: (t, gw) => get(`/entry/${t}/event/${gw}/picks/`, 60),
    standings: l => get(`/leagues-classic/${l}/standings/?page_standings=1`, 120),
    async histories(ids, progress, concurrency = 6) {
      const out = {}; let i = 0, done = 0;
      const worker = async () => {
        while (i < ids.length) {
          const id = ids[i++];
          try { out[id] = await summary(id); } catch (e) { /* skip players whose history cannot load */ }
          if (progress && ++done % 10 === 0) progress(`Reading recent games (${done}/${ids.length})`);
        }
      };
      await Promise.all(Array.from({ length: concurrency }, worker));
      return out;
    },
  };
}
