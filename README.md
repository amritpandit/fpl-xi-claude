# FPL XI (source)

All calculation runs in the browser; a one-file Cloudflare Worker serves the app and relays public FPL data
(FPL does not allow browsers to read its data directly).

    npm install
    npm test          # builds dist/worker.js, then runs 21 tests (engine, rules, relay)
    node build.mjs    # rebuild dist/worker.js only

Layout: src/ (model, optimiser, chips, live, league, accuracy, app), worker/ (page and Worker templates),
tests/ (demo.json is simulated FPL data; devserver.mjs serves the built Worker locally for browser testing).
Season rules live in src/rules.js; tuning in the same file.
