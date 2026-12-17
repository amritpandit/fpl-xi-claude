// Game rules for 2026/27 (confirmed from premierleague.com announcements) and model tuning.
export const R = {
  squad: { 1: 2, 2: 5, 3: 5, 4: 3 },
  xiMin: { 1: 1, 2: 3, 3: 2, 4: 1 },
  xiMax: { 1: 1, 2: 5, 3: 5, 4: 3 },
  maxPerClub: 3,
  hitCost: 4,
  maxFT: 5,              // banked free transfers; Wildcard and Free Hit do not use them up
  lastGw: 38,
  halfEnd: 19,           // first chip set must be played before the GW19 deadline
  startBudget: 1000,     // tenths of GBP millions
  chips: ["wildcard", "freehit", "bboost", "3xc"],
  chipNames: { wildcard: "Wildcard", freehit: "Free Hit", bboost: "Bench Boost", "3xc": "Triple Captain" },
  goalPts: { 1: 10, 2: 6, 3: 5, 4: 4 },
  csPts: { 1: 4, 2: 4, 3: 1, 4: 0 },
  dcThreshold: { 2: 10, 3: 12, 4: 12 },   // defensive contributions needed for the 2 points (CBIT / CBIRT)
  dcPts: 2,
  pos: { 1: "GKP", 2: "DEF", 3: "MID", 4: "FWD" },
};

export const TUNE = {
  benchWeight: 0.08,   // value of bench xP in the optimiser (injury cover)
  discount: 0.94,      // later gameweeks count slightly less
  shrinkGames: 6,      // team strength blended with FPL's rating over this many games
  rateMins: 450,       // player per-90 rates blended with a positional prior over this many minutes
  epBlend: 0.2,        // weight on FPL's own ep_next for the upcoming gameweek
  halfLifeGw: 14,      // older results count half as much after this many gameweeks
  recentGames: 6,      // team games used for the minutes model
  dgwElite: 0.96,      // rotation allowance in double gameweeks for regular starters
  dgwOther: 0.9,
};
