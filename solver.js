// Loads the HiGHS solver (WebAssembly). In the browser it comes from the site's own /solver/ path,
// which the Worker relays from a pinned CDN copy; in Node (tests) from the npm package.
let cached = null;
export const HIGHS_VERSION = "1.16.0";

export async function getSolver() {
  if (cached) return cached;
  cached = (async () => {
    if (globalThis.__FPLXI_SOLVER__) return globalThis.__FPLXI_SOLVER__();
    let loader;
    if (typeof window === "undefined") {
      const spec = "highs";
      loader = (await import(spec)).default;
      return loader();
    }
    const base = new URL("/solver/", location.href).href;
    loader = (await import(/* webpackIgnore: true */ base + "highs.mjs")).default;
    return loader({ locateFile: f => base + f });
  })();
  cached.catch(() => { cached = null; });
  return cached;
}
