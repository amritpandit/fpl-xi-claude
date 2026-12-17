// Serves dist/worker.js locally, with simulated FPL data standing in for the real servers (for testing only).
import http from "http";
import fs from "fs";
const demo = JSON.parse(fs.readFileSync(new URL("./demo.json", import.meta.url)));
const realFetch = globalThis.fetch, seen = [];
globalThis.fetch = async (url) => {
  url = String(url); seen.push(url);
  if (url.startsWith("https://fantasy.premierleague.com/api")) {
    const path = url.slice("https://fantasy.premierleague.com/api".length);
    if (process.env.FPL_DOWN) return new Response("<html>updating</html>", { status: 503 });
    return path in demo ? new Response(JSON.stringify(demo[path]), { status: 200 }) : new Response("{}", { status: 404 });
  }
  if (url.startsWith("https://cdn.jsdelivr.net/npm/highs@")) {
    const f = url.split("/build/")[1];
    return new Response(fs.readFileSync(new URL(`../node_modules/highs/build/${f}`, import.meta.url)), { status: 200 });
  }
  return realFetch(url);
};
const worker = (await import("../dist/worker.js")).default;
const port = +process.env.PORT || 8788;
http.createServer(async (req, res) => {
  const r = await worker.fetch(new Request(`http://localhost:${port}${req.url}`, { method: req.method }));
  const h = {}; r.headers.forEach((v, k) => { h[k] = v; });
  res.writeHead(r.status, h); res.end(Buffer.from(await r.arrayBuffer()));
}).listen(port, () => console.log("listening", port));
