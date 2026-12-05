// Exam schedule: only listed email addresses may take the test, and only during their time slot.
// Times are Sri Lanka time (Asia/Colombo, UTC+05:30; Sri Lanka has no daylight saving time).
//
// The schedule is edited on the admin page (/admin.html) and saved as a private Vercel Blob (lib/store.js):
//   { enabled, updatedAt, slots: [ { label?, start: "2026-12-10 09:00", end: "2026-12-10 12:00", emails: [..] } ] }
// It can be switched on or off there. While it is off, or nothing has been saved, or storage isn't set up,
// anyone who verifies their email can take the test.
// An address may appear in several slots. A candidate can start the test (request a code, enter it and
// start) only between start and end. A test started inside the slot can still be finished and submitted
// after the slot ends (up to the usual 3-hour session limit); the result email then says how late it was.
// If the schedule can't be read or is invalid, nobody can start (fails closed).
const store = require("./store");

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

const MAX_SLOTS = 500, MAX_EMAILS_PER_SLOT = 2000, STORE_KEY = "schedule";
const pad = (n) => String(n).padStart(2, "0");
// Epoch ms -> "2026-12-10 09:00" (Asia/Colombo), the format slots are stored in.
function toLocal(t) {
  const d = new Date(t + 5.5 * 3600000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

// Validates a list of slots. Returns { slots, compiled } (slots normalised for storage and the admin page;
// compiled for access checks) or { error } describing the first problem, naming the slot.
function parseSlots(list, source = "Slot") {
  if (!Array.isArray(list)) return { error: `${source}s must be a list` };
  if (list.length > MAX_SLOTS) return { error: `At most ${MAX_SLOTS} slots are allowed` };
  const slots = [], compiled = [];
  for (const [i, s] of list.entries()) {
    const where = `${source} ${i + 1}${s && s.label ? ` (${String(s.label).slice(0, 100)})` : ""}`;
    if (!s || typeof s !== "object") return { error: `${where} must be an object` };
    const start = parseLocal(s.start), end = parseLocal(s.end);
    if (Number.isNaN(start)) return { error: `${where}: the start must be a date and time like "2026-12-10 09:00" (Asia/Colombo time)` };
    if (Number.isNaN(end)) return { error: `${where}: the end must be a date and time like "2026-12-10 12:00" (Asia/Colombo time)` };
    if (end <= start) return { error: `${where}: the end must be after the start` };
    const raw = Array.isArray(s.emails) ? s.emails : String(s.emails || "").split(/[\s,;]+/);
    const emails = [...new Set(raw.map((e) => String(e || "").trim().toLowerCase()).filter(Boolean))];
    if (!emails.length) return { error: `${where}: add at least one email address` };
    if (emails.length > MAX_EMAILS_PER_SLOT) return { error: `${where}: at most ${MAX_EMAILS_PER_SLOT} email addresses per slot` };
    const bad = emails.find((e) => !EMAIL_RE.test(e) || e.length > 254);
    if (bad) return { error: `${where}: "${bad.slice(0, 80)}" is not a valid email address` };
    const label = String(s.label || "").trim().slice(0, 100);
    slots.push({ ...(label ? { label } : {}), start: toLocal(start), end: toLocal(end), emails });
    compiled.push({ start, end, emails: new Set(emails) });
  }
  return { slots, compiled };
}

const OFF = { source: "none", enabled: false, slots: [], compiled: [] };

// Candidate checks reuse a schedule read in the last CACHE_MS on the same server instance, which keeps Blob
// operations well inside the free plan's monthly allowance. The admin page always reads it fresh, and a save
// refreshes this instance's copy at once; other instances pick it up within CACHE_MS.
const CACHE_MS = 30 * 1000;
let cache = null; // { at, schedule }

// The schedule in effect: { source: "store" | "none", enabled, slots, compiled, error?, updatedAt?, version? }.
// version is the saved blob's ETag, used to detect conflicting saves. Pass { fresh: true } to skip the cache.
async function load({ fresh = false } = {}) {
  if (!store.isConfigured()) return OFF;
  if (!fresh && cache && Date.now() - cache.at >= 0 && Date.now() - cache.at < CACHE_MS) return cache.schedule;
  let saved;
  try { saved = await store.read(STORE_KEY); } catch (e) {
    cache = null; // don't keep an error: try again on the next request
    return { source: "store", enabled: true, slots: [], compiled: [], error: "the saved schedule couldn't be read: " + e.message };
  }
  const schedule = saved ? compile(saved.value, saved.etag) : OFF;
  cache = { at: Date.now(), schedule };
  return schedule;
}

function compile(value, version) {
  const p = parseSlots(value && value.slots);
  return { source: "store", enabled: value.enabled !== false, slots: p.slots || [], compiled: p.compiled || [], error: p.error, updatedAt: value.updatedAt || null, version };
}

// True when access is restricted (an unreadable or invalid schedule counts as on, so it fails closed).
async function isEnabled() {
  const s = await load();
  return !!(s.error || s.enabled);
}

const CONFIG_ERROR = "The assessment schedule is not set up correctly. Please contact the hiring team.";

// Decides whether `email` may start the test at time `now`.
// Returns { ok: true, slot? } when allowed (slot is omitted when the schedule is off), otherwise
// { ok: false, reason: "not-listed" | "early" | "ended" | "config", error, opensAt?, endedAt? }.
async function checkAccess(email, now = Date.now()) {
  const s = await load();
  if (s.error) {
    console.error(`EXAM SCHEDULE INVALID source=${s.source} ${s.error}`);
    return { ok: false, reason: "config", error: CONFIG_ERROR };
  }
  if (!s.enabled) return { ok: true };
  const addr = String(email || "").trim().toLowerCase();
  const mine = addr ? s.compiled.filter((x) => x.emails.has(addr)) : [];
  if (!mine.length) {
    return { ok: false, reason: "not-listed", error: "This email address isn't registered for the assessment. Please use the address your invitation was sent to, or contact the hiring team." };
  }
  const open = mine.filter((x) => now >= x.start && now < x.end).sort((a, b) => b.end - a.end)[0];
  if (open) return { ok: true, slot: { start: open.start, end: open.end } };
  const next = mine.filter((x) => x.start > now).sort((a, b) => a.start - b.start)[0];
  if (next) {
    return { ok: false, reason: "early", opensAt: next.start, error: `Your assessment slot opens on ${fmt(next.start)} and closes at ${fmt(next.end)}. Please come back then.` };
  }
  const last = mine.sort((a, b) => b.end - a.end)[0];
  return { ok: false, reason: "ended", endedAt: last.end, error: `Your assessment slot ended on ${fmt(last.end)}. Please contact the hiring team if you need a new slot.` };
}

// Saves the schedule from the admin page. expectVersion is the version the editor loaded (null if nothing was
// saved yet); if the schedule has been saved since, the save is refused so changes aren't overwritten unnoticed.
// Returns { ok: true, schedule } or { ok: false, status, error }.
async function save({ enabled, slots, expectVersion }) {
  if (!store.isConfigured()) return { ok: false, status: 503, error: "Saving needs storage. Create a Vercel Blob store, connect it to this project (it sets BLOB_READ_WRITE_TOKEN) and redeploy." };
  const p = parseSlots(slots);
  if (p.error) return { ok: false, status: 400, error: p.error };
  const record = { enabled: enabled !== false, slots: p.slots, updatedAt: Date.now() };
  let version;
  try { version = await store.write(STORE_KEY, record, expectVersion || null); } catch (e) {
    if (e instanceof store.ConflictError) return { ok: false, status: 409, error: "Someone else changed the schedule since you opened it. Reload it, then make your changes again." };
    throw e;
  }
  const schedule = compile(record, version);
  cache = { at: Date.now(), schedule };
  return { ok: true, schedule };
}

// Forgets this instance's cached copy (used by the tests).
function clearCache() { cache = null; }

module.exports = { load, clearCache, isEnabled, checkAccess, save, parseSlots, parseLocal, toLocal, fmt, TIMEZONE, TZ_LABEL };
