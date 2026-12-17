import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";

const realFetch = globalThis.fetch; let mode = "ok", seen = [];
globalThis.fetch = async (url, init) => {
  seen.push([String(url), init]);
  if (mode === "down") return new Response("<html>Service unavailable</html>", { status: 503 });
  if (mode === "forbidden") return new Response("denied", { status: 403 });
  if (mode === "throw") throw new Error("network");
  if (String(url).startsWith("https://cdn.jsdelivr.net/npm/highs@")) return new Response("wasm-bytes", { status: 200 });
  return new Response(JSON.stringify({ ok: true, url: String(url) }), { status: 200 });
};
const worker = (await import("../dist/worker.js")).default;
const get = path => worker.fetch(new Request("https://fpl.example.workers.dev" + path));

test("serves the app, manifest, service worker and icons", async () => {
  const home = await get("/"); assert.equal(home.status, 200); assert.match(home.headers.get("content-type"), /text\/html/);
  const html = await home.text(); assert.ok(html.includes("<title>FPL XI</title>") && html.includes("id=\"tabs\""));
  assert.equal((await get("/manifest.webmanifest")).headers.get("content-type"), "application/manifest+json");
  assert.match(await (await get("/sw.js")).text(), /fplxi-v2/);
  const icon = await get("/icon-512.png"); assert.equal(icon.headers.get("content-type"), "image/png");
  assert.deepEqual([...new Uint8Array(await icon.arrayBuffer()).slice(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
});

test("relays only the listed FPL endpoints, with a browser-like user agent", async () => {
  for (const ok of ["/api/bootstrap-static/", "/api/fixtures/", "/api/event/13/live/", "/api/element-summary/5/", "/api/entry/1234/", "/api/entry/1234/history/",
    "/api/entry/1234/transfers/", "/api/entry/1234/event/13/picks/", "/api/leagues-classic/777/standings/?page_standings=1"]) {
    seen = []; const r = await get(ok); assert.equal(r.status, 200, ok);
    assert.ok(seen[0][0].startsWith("https://fantasy.premierleague.com/api/"), ok); assert.match(seen[0][1].headers["User-Agent"], /Mozilla/);
  }
  for (const bad of ["/api/", "/api/me/", "/api/bootstrap-static", "/api/entry/1234/event/13/picks/?x=1", "/api/entry/abc/", "/api/entry/1234%2f..%2f/", "/api/leagues-classic/1/standings/?page_standings=1&evil=2"]) {
    seen = []; const r = await get(bad); assert.equal(r.status, 404, bad); assert.equal(seen.length, 0, bad);
  }
});

test("passes errors on in plain English", async () => {
  mode = "down"; let r = await get("/api/bootstrap-static/"); assert.equal(r.status, 502); assert.match((await r.json()).error, /updating/);
  mode = "forbidden"; r = await get("/api/bootstrap-static/"); assert.match((await r.json()).error, /403/);
  mode = "throw"; r = await get("/api/bootstrap-static/"); assert.match((await r.json()).error, /Could not reach/);
  mode = "ok";
});

test("relays the optimiser files from the pinned version only", async () => {
  seen = []; const r = await get("/solver/highs.wasm"); assert.equal(r.headers.get("content-type"), "application/wasm");
  assert.ok(seen[0][0].includes("highs@1.16.0/build/highs.wasm"));
  assert.notEqual((await get("/solver/evil.js")).headers.get("content-type"), "application/wasm");
  globalThis.fetch = realFetch;
});
