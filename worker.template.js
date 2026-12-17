// FPL XI: one-file Cloudflare Worker. It serves the app and relays a short list of public FPL data
// endpoints (the FPL site does not allow browsers to read its data directly).
const FILES = /*FILES*/;
const UA = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36";
const UPSTREAM = "https://fantasy.premierleague.com/api/";
const SOLVER = "https://cdn.jsdelivr.net/npm/highs@__HIGHS__/build/";
const ALLOW = [
  [/^bootstrap-static\/$/, 300], [/^fixtures\/$/, 300], [/^event\/\d+\/live\/$/, 30], [/^element-summary\/\d+\/$/, 600],
  [/^entry\/\d+\/$/, 300], [/^entry\/\d+\/history\/$/, 300], [/^entry\/\d+\/transfers\/$/, 300],
  [/^entry\/\d+\/event\/\d+\/picks\/$/, 60], [/^leagues-classic\/\d+\/standings\/$/, 120],
];
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });
const b64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const SECURITY = { "x-content-type-options": "nosniff", "content-security-policy": "frame-ancestors 'none'; base-uri 'self'; object-src 'none'" };

async function api(url) {
  const path = url.pathname.slice(5), rule = ALLOW.find(([re]) => re.test(path));
  if (!rule || !/^(\?page_standings=\d+)?$/.test(url.search)) return json({ error: "That data is not available here." }, 404);
  const ttl = rule[1];
  let r;
  try {
    r = await fetch(UPSTREAM + path + url.search, { headers: { "User-Agent": UA, Accept: "application/json" },
      cf: { cacheEverything: true, cacheTtlByStatus: { "200-299": ttl, "400-499": 5, "500-599": 0 } } });
  } catch (e) { return json({ error: "Could not reach the FPL servers. Try again shortly." }, 502); }
  if (r.status === 404) return json({ error: "Not found on FPL. Check the team or league id." }, 404);
  const body = await r.text();
  if (r.status !== 200 || !/^\s*[\[{]/.test(body)) {
    const why = r.status === 403 ? "FPL refused the request (403)." : "The FPL game may be updating.";
    return json({ error: `${why} Try again in a few minutes.` }, 502);
  }
  return new Response(body, { status: 200, headers: { "content-type": "application/json", "cache-control": `public, max-age=${ttl}`, ...SECURITY } });
}

async function solver(name) {
  const type = name === "highs.mjs" ? "text/javascript" : "application/wasm";
  const r = await fetch(SOLVER + name, { cf: { cacheEverything: true, cacheTtl: 31536000 } });
  if (!r.ok) return json({ error: "Could not load the optimiser." }, 502);
  return new Response(r.body, { headers: { "content-type": type, "cache-control": "public, max-age=31536000, immutable" } });
}

export default {
  async fetch(request) {
    const url = new URL(request.url), p = url.pathname;
    if (p.startsWith("/api/")) return api(url);
    if (p === "/solver/highs.mjs" || p === "/solver/highs.wasm") return solver(p.slice(8));
    if (p === "/manifest.webmanifest") return new Response(FILES.manifest, { headers: { "content-type": "application/manifest+json" } });
    if (p === "/sw.js") return new Response(FILES.sw, { headers: { "content-type": "text/javascript", "cache-control": "no-cache" } });
    if (p === "/icon-192.png" || p === "/icon-512.png") return new Response(b64(FILES[p.slice(1)]), { headers: { "content-type": "image/png", "cache-control": "public, max-age=86400" } });
    return new Response(FILES.html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache", ...SECURITY } });
  },
};
