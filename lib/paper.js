// Shared server-side logic: build a paper from a seed, sanitise it for the browser,
// sign/verify the start token, and grade a submission.
const crypto = require("crypto");

const TOTAL_QUESTIONS = 20;
const FREE_TEXT_COUNT = 6;
const MAX_DURATION_MS = 3 * 60 * 60 * 1000; // tokens older than 3 hours are rejected

// Candidate-selectable levels (C++ only). The chosen level makes up 60% of the paper and the other two 20% each:
// 12 + 4 + 4 of 20 questions, split 10/2/2 multiple choice and 2/2/2 free text. "expert" questions are never used.
const LEVELS = ["beginner", "intermediate", "advanced"];
const LEVEL_LABELS = { beginner: "Beginner", intermediate: "Intermediate", advanced: "Advanced" };
const LEVEL_MIX = { main: { mcq: 10, text: 2 }, other: { mcq: 2, text: 2 } };

// Assessments a candidate can choose after verifying their email. Banks are loaded lazily, so a
// deployment only decrypts the bank for the assessment that is actually taken.
const TRACKS = {
  python: { title: "Python Developer", bank: () => require("./bank"), levels: false,
    blurb: "Python fundamentals, data structures, OOP, environments, Git, the standard library, testing/CI and async/Docker." },
  cpp: { title: "C++ Developer", bank: () => require("./bank-cpp"), levels: true,
    blurb: "Standard C++ up to C++14: fundamentals, STL, OOP and templates, memory and RAII, build tooling and Git, the standard library, testing/debugging and concurrency." },
  android: { title: "Android/Kotlin Embedded Developer (Mid-level)", bank: () => require("./bank-android"), levels: false,
    blurb: "Automotive Android: Java/Kotlin, the Android platform and AAOS, Android Native/JNI and C++11/14, hardware-software interaction, debugging, testing and validation, Linux/CI/CD and Agile." },
};
const DEFAULT_TRACK = "python";

// Time allowed for each assessment (and C++ level), in minutes, counted from when the candidate presses Start. When it
// runs out they get GRACE_MS more; then the page locks the answers and asks them to accept submitting.
const DURATION_MIN = { python: 30, android: 45, cpp: { beginner: 30, intermediate: 45, advanced: 60 } };
const GRACE_MS = 5 * 60 * 1000;
function durationMs(track, level) {
  const d = DURATION_MIN[track] ?? DURATION_MIN[DEFAULT_TRACK];
  return (typeof d === "number" ? d : d[level] ?? d.intermediate) * 60 * 1000;
}

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function shuffle(arr, r) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Returns { track, level } with defaults applied, or null if the combination isn't offered.
function normaliseChoice(track, level) {
  track = track === undefined || track === null || track === "" ? DEFAULT_TRACK : String(track);
  const t = Object.prototype.hasOwnProperty.call(TRACKS, track) ? TRACKS[track] : null;
  if (!t) return null;
  if (!t.levels) return { track, level: null };
  level = String(level || "");
  return LEVELS.includes(level) ? { track, level } : null;
}

function toItem(q, BANK, MODULES, r) {
  const item = { ...q, id: BANK.indexOf(q), module: MODULES[q.m] };
  if (q.type === "mcq") item.order = shuffle(q.options.map((_, i) => i), r);
  return item;
}

// Python and Android/Kotlin (no levels): 8 modules x 2 questions = 16, plus 4 extra MCQs from 4 random modules = 20.
// 6 random modules contribute one free-text question each -> 14 MCQ + 6 free text.
function buildModulePaper({ MODULES, BANK }, r) {
  const mods = shuffle([...Array(MODULES.length).keys()], r);
  const ftMods = new Set(mods.slice(0, FREE_TEXT_COUNT));
  const extraMods = new Set(shuffle(mods, r).slice(0, TOTAL_QUESTIONS - 2 * MODULES.length));
  let out = [];
  mods.forEach((m) => {
    const mcq = shuffle(BANK.filter((q) => q.m === m && q.type === "mcq"), r);
    const ft = shuffle(BANK.filter((q) => q.m === m && q.type === "text"), r);
    const nMcq = (ftMods.has(m) ? 1 : 2) + (extraMods.has(m) ? 1 : 0);
    const picks = mcq.slice(0, nMcq).concat(ftMods.has(m) ? [ft[0]] : []);
    picks.forEach((q) => out.push(toItem(q, BANK, MODULES, r)));
  });
  return shuffle(out, r);
}

// Levelled paper (C++): the same shape as the Python paper (every module, 2-3 questions each,
// 14 MCQ + 6 free text from 6 different modules), plus the level mix above. Random layouts are
// tried until one fits the bank; the RNG is seeded, so the same seed always rebuilds the same paper.
function buildLevelPaper({ MODULES, BANK }, r, level) {
  const others = LEVELS.filter((l) => l !== level);
  const nMods = MODULES.length;
  const pool = {}; // pool["m|type|lv"] = shuffled questions
  BANK.forEach((q) => { const k = `${q.m}|${q.type}|${q.lv}`; (pool[k] = pool[k] || []).push(q); });
  const avail = (m, type, lv) => (pool[`${m}|${type}|${lv}`] || []).length;
  const textLevels = [level, level, others[0], others[0], others[1], others[1]];
  const mcqLevels = [];
  LEVELS.forEach((lv) => { for (let i = 0; i < (lv === level ? LEVEL_MIX.main.mcq : LEVEL_MIX.other.mcq); i++) mcqLevels.push(lv); });

  for (let attempt = 0; attempt < 2000; attempt++) {
    const mods = shuffle([...Array(nMods).keys()], r);
    const ftLevel = {}; // module -> level of its free-text question
    shuffle(textLevels, r).forEach((lv, i) => { ftLevel[mods[i]] = lv; });
    const total = {};
    const extra = new Set(shuffle(mods, r).slice(0, TOTAL_QUESTIONS - 2 * nMods));
    mods.forEach((m) => { total[m] = 2 + (extra.has(m) ? 1 : 0); });
    // Deal the MCQ levels into the modules' remaining slots.
    const slots = [];
    mods.forEach((m) => { for (let i = 0; i < total[m] - (m in ftLevel ? 1 : 0); i++) slots.push(m); });
    const lvs = shuffle(mcqLevels, r);
    const need = {};
    slots.forEach((m, i) => { const k = `${m}|mcq|${lvs[i]}`; need[k] = (need[k] || 0) + 1; });
    const fits = Object.entries(need).every(([k, n]) => { const [m, , lv] = k.split("|"); return avail(+m, "mcq", lv) >= n; })
      && Object.entries(ftLevel).every(([m, lv]) => avail(+m, "text", lv) >= 1);
    if (!fits) continue;
    const out = [];
    const take = (m, type, lv, n) => shuffle(pool[`${m}|${type}|${lv}`], r).slice(0, n).forEach((q) => out.push(toItem(q, BANK, MODULES, r)));
    Object.keys(need).sort().forEach((k) => { const [m, , lv] = k.split("|"); take(+m, "mcq", lv, need[k]); });
    Object.keys(ftLevel).sort().forEach((m) => take(+m, "text", ftLevel[m], 1));
    return shuffle(out, r);
  }
  throw new Error(`question bank can't make a ${level} paper`);
}

// Builds the paper for a seed from a loaded bank. Used by buildPaper and by scripts/bank.js to validate a bank.
function makePaper(bank, seed, level = null) {
  const r = mulberry32(seed);
  return level ? buildLevelPaper(bank, r, level) : buildModulePaper(bank, r);
}

function buildPaper(seed, track = DEFAULT_TRACK, level = null) {
  const choice = normaliseChoice(track, level);
  if (!choice) throw new Error(`unknown assessment "${track}" / level "${level}"`);
  return makePaper(TRACKS[choice.track].bank(), seed, choice.level);
}

// Public description of the assessments for the candidate page.
function trackList() {
  return Object.entries(TRACKS).map(([id, t]) => ({
    id, title: t.title, blurb: t.blurb,
    minutes: t.levels ? null : durationMs(id) / 60000,
    levels: t.levels ? LEVELS.map((l) => ({ id: l, label: LEVEL_LABELS[l], minutes: durationMs(id, l) / 60000 })) : null,
  }));
}

// What the browser is allowed to see: no correct answers, explanations or marking keys.
function publicPaper(paper) {
  return paper.map((q) => ({
    type: q.type,
    module: q.module,
    q: q.q,
    options: q.type === "mcq" ? q.order.map((oi) => q.options[oi]) : undefined,
  }));
}

function secret() {
  const s = process.env.TOKEN_SECRET;
  if (!s || s.length < 16) throw new Error("TOKEN_SECRET env var is missing or shorter than 16 characters");
  return s;
}
function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const mac = crypto.createHmac("sha256", secret()).update(body).digest("base64url");
  return body + "." + mac;
}
function verify(token) {
  if (typeof token !== "string" || !token.includes(".")) return null;
  const [body, mac] = token.split(".");
  const expected = crypto.createHmac("sha256", secret()).update(body).digest("base64url");
  const a = Buffer.from(mac || ""), b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try { return JSON.parse(Buffer.from(body, "base64url").toString()); } catch { return null; }
}

function autoScore(q, txt) {
  txt = typeof txt === "string" ? txt : "";
  const hits = q.keys.map((g) => g.some((k) => (k instanceof RegExp ? k.test(txt) : txt.toLowerCase().includes(k))));
  const frac = hits.filter(Boolean).length / hits.length;
  return { hits, pts: Math.round(frac * 4) / 2 }; // 0-2 in 0.5 steps
}

// answers: array indexed by question position. MCQ -> displayed option index (0-3); text -> string.
function grade(paper, answers) {
  answers = Array.isArray(answers) ? answers : [];
  let total = 0, max = 0;
  const byModule = {}, byLevel = {};
  const details = paper.map((q, i) => {
    const a = answers[i];
    let pts, mx, d;
    if (q.type === "mcq") {
      mx = 1;
      const chosen = Number.isInteger(a) && a >= 0 && a < q.order.length ? q.order[a] : null;
      pts = chosen === q.a ? 1 : 0;
      d = { chosen: chosen === null ? null : q.options[chosen], correct: q.options[q.a] };
    } else {
      mx = 2;
      const s = autoScore(q, a);
      pts = s.pts;
      d = {
        answer: typeof a === "string" ? a.slice(0, 5000) : "",
        keyPoints: q.keys.map((g, k) => ({ label: g[0] instanceof RegExp ? "correct comprehension syntax" : g[0], hit: s.hits[k] })),
        model: q.model,
      };
    }
    total += pts; max += mx;
    const mod = q.module;
    byModule[mod] = byModule[mod] || { points: 0, max: 0 };
    byModule[mod].points += pts; byModule[mod].max += mx;
    if (q.lv) {
      const lv = LEVEL_LABELS[q.lv] || q.lv;
      byLevel[lv] = byLevel[lv] || { points: 0, max: 0 };
      byLevel[lv].points += pts; byLevel[lv].max += mx;
    }
    return { n: i + 1, type: q.type, module: mod, level: q.lv ? LEVEL_LABELS[q.lv] || q.lv : undefined, question: q.q, points: pts, max: mx, src: q.src, ...d };
  });
  const out = { total, max, percent: Math.round((total / max) * 100), byModule, details };
  if (Object.keys(byLevel).length) out.byLevel = LEVELS.map((l) => LEVEL_LABELS[l]).filter((l) => byLevel[l]).reduce((o, l) => (o[l] = byLevel[l], o), {});
  return out;
}

module.exports = {
  buildPaper, makePaper, publicPaper, sign, verify, secret, grade, normaliseChoice, trackList,
  TRACKS, LEVELS, LEVEL_LABELS, DEFAULT_TRACK, MAX_DURATION_MS, durationMs, GRACE_MS,
};
