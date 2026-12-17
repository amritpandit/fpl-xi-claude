// Builds dist/worker.js: bundles the app, inlines it into the page, and wraps everything in one Worker file.
import { build } from "esbuild";
import fs from "fs";
import { HIGHS_VERSION } from "./src/solver.js";

const out = await build({ entryPoints: ["src/app.js"], bundle: true, minify: true, format: "iife", target: ["chrome100"], write: false, legalComments: "none" });
const js = out.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
const html = fs.readFileSync("worker/index.template.html", "utf8").replace("/*APP*/", () => js);
const files = {
  html, manifest: fs.readFileSync("worker/manifest.webmanifest", "utf8"), sw: fs.readFileSync("worker/sw.js", "utf8"),
  "icon-192.png": fs.readFileSync("assets/icon-192.png").toString("base64"), "icon-512.png": fs.readFileSync("assets/icon-512.png").toString("base64"),
};
const worker = fs.readFileSync("worker/worker.template.js", "utf8").replace("/*FILES*/", () => JSON.stringify(files)).replace("__HIGHS__", HIGHS_VERSION);
fs.mkdirSync("dist", { recursive: true });
fs.writeFileSync("dist/worker.js", worker);
fs.writeFileSync("dist/index.html", html);
console.log(`worker.js ${(worker.length / 1024).toFixed(0)} KB (app ${(js.length / 1024).toFixed(0)} KB)`);
