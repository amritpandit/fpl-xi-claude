import fs from "fs";
import { makeApi } from "../src/api.js";
const demo = JSON.parse(fs.readFileSync(new URL("./demo.json", import.meta.url)));
export function fakeApi() {
  const calls = [];
  const fetchFn = async url => {
    const path = url.replace(/^\/api/, ""); calls.push(path);
    if (!(path in demo)) return { ok: false, status: 404, json: async () => ({ error: "Not found on FPL (check the id)." }) };
    return { ok: true, status: 200, json: async () => demo[path] };
  };
  const store = {}; const storage = { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = v; } };
  return { api: makeApi({ fetchFn, storage }), calls, demo };
}
