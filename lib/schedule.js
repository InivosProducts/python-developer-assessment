// Exam schedule: which candidates may take the test, which assessment each one takes, and when.
// Times are Sri Lanka time (Asia/Colombo, UTC+05:30; Sri Lanka has no daylight saving time).
//
// The schedule is edited on the admin page (/admin.html) and saved as a private Vercel Blob (lib/store.js):
//   { enabled, updatedAt, entries: [ { email, name?, track, level?, start: "2026-12-10 09:00" } ] }
// Each entry is one candidate's slot. The slot lasts exactly as long as the assessment (lib/paper.js durationMs:
// Python 30 min, Android 45 min, C++ 30/45/60 min by level), so its end is start + that time. The candidate can
// start any time inside the slot and then gets the assessment's full time, plus a 5-minute extension.
// The assessment is fixed by the entry: the candidate doesn't choose it and can't switch.
// While the schedule is off, or nothing has been saved, or storage isn't set up, anyone who verifies their email
// can take the test (choosing their own assessment, timed from when they start).
// If the schedule can't be read or is invalid, nobody can start (fails closed).
const store = require("./store");
const { normaliseChoice, durationMs, TRACKS, LEVEL_LABELS } = require("./paper");

const TIMEZONE = "Asia/Colombo";
const TZ_OFFSET = "+05:30";
const TZ_LABEL = "Sri Lanka time";
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// "2026-12-10 09:00" (Asia/Colombo) -> epoch ms, or NaN if malformed.
function parseLocal(s) {
  const m = DATE_RE.exec(String(s || "").trim());
  if (!m) return NaN;
  const [, y, mo, d, h, mi] = m.map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return NaN;
  const t = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00${TZ_OFFSET}`);
  // Reject dates that roll over (e.g. 2026-02-30).
  if (Number.isNaN(t) || new Date(t + 5.5 * 3600000).getUTCDate() !== d) return NaN;
  return t;
}

// Epoch ms -> "Thu 10 Dec 2026, 09:00 (Sri Lanka time)"
function fmt(t) {
  // Built from parts: the joined format differs between Node/ICU versions.
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: TIMEZONE, weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return `${p.weekday} ${p.day} ${p.month} ${p.year}, ${p.hour}:${p.minute} (${TZ_LABEL})`;
}

// "Thu 10 Dec 2026, 09:00 to 09:45 (Sri Lanka time)" (the end date is shown too if it differs).
function fmtRange(start, end) {
  const a = fmt(start).replace(` (${TZ_LABEL})`, ""), b = fmt(end).replace(` (${TZ_LABEL})`, "");
  return `${a} to ${a.split(", ")[0] === b.split(", ")[0] ? b.split(", ")[1] : b} (${TZ_LABEL})`;
}

const MAX_ENTRIES = 2000, STORE_KEY = "exam-schedule";
const pad = (n) => String(n).padStart(2, "0");
// Epoch ms -> "2026-12-10 09:00" (Asia/Colombo), the format start times are stored in.
function toLocal(t) {
  const d = new Date(t + 5.5 * 3600000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

const assessmentName = (track, level) => TRACKS[track].title + (level ? ` (${LEVEL_LABELS[level]})` : "");

// Validates a list of entries. Returns { entries, compiled } (entries normalised for storage and the admin page;
// compiled for access checks) or { error } describing the first problem, naming the entry.
function parseEntries(list) {
  if (!Array.isArray(list)) return { error: "Entries must be a list" };
  if (list.length > MAX_ENTRIES) return { error: `At most ${MAX_ENTRIES} entries are allowed` };
  const entries = [], compiled = [];
  for (const [i, e] of list.entries()) {
    const email0 = e && typeof e === "object" ? String(e.email || "").trim().toLowerCase() : "";
    const where = `Entry ${i + 1}${email0 ? ` (${email0.slice(0, 80)})` : ""}`;
    if (!e || typeof e !== "object") return { error: `${where} must be an object` };
    if (!email0) return { error: `${where}: enter the candidate's email address` };
    if (!EMAIL_RE.test(email0) || email0.length > 254) return { error: `${where}: "${email0.slice(0, 80)}" is not a valid email address` };
    const choice = e.track ? normaliseChoice(e.track, e.level) : null;
    if (!choice) return { error: `${where}: choose the assessment${TRACKS[e.track] && TRACKS[e.track].levels ? " level" : ""}` };
    const start = parseLocal(e.start);
    if (Number.isNaN(start)) return { error: `${where}: the start must be a date and time like "2026-12-10 09:00" (Asia/Colombo time)` };
    const end = start + durationMs(choice.track, choice.level);
    const clash = compiled.find((c) => c.email === email0 && start < c.end && c.start < end);
    if (clash) return { error: `${where}: overlaps another slot for the same candidate (${fmt(clash.start)})` };
    const name = String(e.name || "").trim().slice(0, 100);
    entries.push({ email: email0, ...(name ? { name } : {}), track: choice.track, ...(choice.level ? { level: choice.level } : {}), start: toLocal(start) });
    compiled.push({ email: email0, start, end, track: choice.track, level: choice.level });
  }
  return { entries, compiled };
}

// Entries as the admin page shows them: with the end time and length worked out.
function describe(entries) {
  return entries.map((e) => {
    const start = parseLocal(e.start), ms = durationMs(e.track, e.level || null);
    return { ...e, end: toLocal(start + ms), minutes: ms / 60000, assessment: assessmentName(e.track, e.level || null) };
  });
}

const OFF = { source: "none", enabled: false, entries: [], compiled: [] };

// Candidate checks reuse a schedule read in the last CACHE_MS on the same server instance, which keeps Blob
// operations well inside the free plan's monthly allowance. The admin page always reads it fresh, and a save
// refreshes this instance's copy at once; other instances pick it up within CACHE_MS.
const CACHE_MS = 30 * 1000;
let cache = null; // { at, schedule }

// The schedule in effect: { source: "store" | "none", enabled, entries, compiled, error?, updatedAt?, version? }.
// version is the saved blob's ETag, used to detect conflicting saves. Pass { fresh: true } to skip the cache.
async function load({ fresh = false } = {}) {
  if (!store.isConfigured()) return OFF;
  if (!fresh && cache && Date.now() - cache.at >= 0 && Date.now() - cache.at < CACHE_MS) return cache.schedule;
  let saved;
  try { saved = await store.read(STORE_KEY); } catch (e) {
    cache = null; // don't keep an error: try again on the next request
    return { source: "store", enabled: true, entries: [], compiled: [], error: "the saved schedule couldn't be read: " + e.message };
  }
  const schedule = saved ? compile(saved.value, saved.etag) : OFF;
  cache = { at: Date.now(), schedule };
  return schedule;
}

function compile(value, version) {
  const p = parseEntries(value && value.entries);
  return { source: "store", enabled: value.enabled !== false, entries: p.entries || [], compiled: p.compiled || [], error: p.error, updatedAt: value.updatedAt || null, version };
}

// True when access is restricted (an unreadable or invalid schedule counts as on, so it fails closed).
async function isEnabled() {
  const s = await load();
  return !!(s.error || s.enabled);
}

const CONFIG_ERROR = "The assessment schedule is not set up correctly. Please contact the hiring team.";

// Decides whether `email` may start the test at time `now`.
// Returns { ok: true, slot? } when allowed; slot { start, end, track, level } is the candidate's entry, omitted when
// the schedule is off. Otherwise { ok: false, reason: "not-listed" | "early" | "ended" | "config", error, ... }.
async function checkAccess(email, now = Date.now()) {
  const s = await load();
  if (s.error) {
    console.error(`EXAM SCHEDULE INVALID source=${s.source} ${s.error}`);
    return { ok: false, reason: "config", error: CONFIG_ERROR };
  }
  if (!s.enabled) return { ok: true };
  const addr = String(email || "").trim().toLowerCase();
  const mine = addr ? s.compiled.filter((x) => x.email === addr) : [];
  if (!mine.length) {
    return { ok: false, reason: "not-listed", error: "This email address isn't registered for the assessment. Please use the address your invitation was sent to, or contact the hiring team." };
  }
  const slotOf = (x) => ({ start: x.start, end: x.end, track: x.track, level: x.level });
  const open = mine.find((x) => now >= x.start && now < x.end); // entries for one address never overlap
  if (open) return { ok: true, slot: slotOf(open) };
  const next = mine.filter((x) => x.start > now).sort((a, b) => a.start - b.start)[0];
  if (next) {
    return { ok: false, reason: "early", opensAt: next.start, error: `Your ${assessmentName(next.track, next.level)} assessment is scheduled for ${fmtRange(next.start, next.end)}. Please come back then.` };
  }
  const last = mine.sort((a, b) => b.end - a.end)[0];
  return { ok: false, reason: "ended", endedAt: last.end, error: `Your assessment slot ended on ${fmt(last.end)}. Please contact the hiring team if you need a new slot.` };
}

// Saves the schedule from the admin page. expectVersion is the version the editor loaded (null if nothing was
// saved yet); if the schedule has been saved since, the save is refused so changes aren't overwritten unnoticed.
// Returns { ok: true, schedule } or { ok: false, status, error }.
// expectUpdatedAt is the updatedAt the editor loaded: if the version check fails but the saved schedule still has
// that updatedAt, nobody else saved it (the version tag just didn't match), so the save is retried once.
async function save({ enabled, entries, expectVersion, expectUpdatedAt }) {
  if (!store.isConfigured()) return { ok: false, status: 503, error: "Saving needs storage. Create a Vercel Blob store, connect it to this project (it sets BLOB_READ_WRITE_TOKEN) and redeploy." };
  const p = parseEntries(entries);
  if (p.error) return { ok: false, status: 400, error: p.error };
  const record = { enabled: enabled !== false, entries: p.entries, updatedAt: Date.now() };
  const CONFLICT = { ok: false, status: 409, error: "Someone else changed the schedule since you opened it. Reload it, then make your changes again." };
  let version;
  try { version = await store.write(STORE_KEY, record, expectVersion || null); } catch (e) {
    if (!(e instanceof store.ConflictError)) throw e;
    const cur = expectUpdatedAt ? await store.read(STORE_KEY) : null;
    if (!cur || !cur.value || cur.value.updatedAt !== expectUpdatedAt) return CONFLICT;
    try { version = await store.write(STORE_KEY, record, cur.etag); } catch (e2) {
      if (e2 instanceof store.ConflictError) return CONFLICT;
      throw e2;
    }
  }
  const schedule = compile(record, version);
  cache = { at: Date.now(), schedule };
  return { ok: true, schedule };
}

// Forgets this instance's cached copy (used by the tests).
function clearCache() { cache = null; }

module.exports = { load, clearCache, isEnabled, checkAccess, save, parseEntries, describe, assessmentName, parseLocal, toLocal, fmt, fmtRange, TIMEZONE, TZ_LABEL };
