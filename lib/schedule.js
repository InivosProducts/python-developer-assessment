// Exam schedule: only listed email addresses may take the test, and only during their time slot.
// Configured with the EXAM_SCHEDULE environment variable (no database). Times are Sri Lanka time
// (Asia/Colombo, UTC+05:30; Sri Lanka has no daylight saving time). When EXAM_SCHEDULE is unset or empty
// the schedule is off and anyone who verifies their email can take the test, as before.
//
// EXAM_SCHEDULE is a JSON array of slots:
//   [
//     { "start": "2026-12-10 09:00", "end": "2026-12-10 12:00", "emails": ["a@example.com", "b@example.com"] },
//     { "start": "2026-12-11 14:00", "end": "2026-12-11 17:00", "emails": ["c@example.com"] }
//   ]
// An address may appear in several slots. A candidate can start the test (request a code, enter it and
// start) only between start and end. A test started inside the slot can still be finished and submitted
// after the slot ends (up to the usual 3-hour session limit); the result email then says how late it was.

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

// Parses a schedule string. Returns { slots } or { error } describing the first problem found.
function parse(raw) {
  let list;
  try { list = JSON.parse(raw); } catch (e) { return { error: "EXAM_SCHEDULE is not valid JSON: " + e.message }; }
  if (!Array.isArray(list)) return { error: "EXAM_SCHEDULE must be a JSON array of slots" };
  const slots = [];
  for (const [i, s] of list.entries()) {
    const where = `EXAM_SCHEDULE slot ${i + 1}`;
    if (!s || typeof s !== "object") return { error: `${where} must be an object` };
    const start = parseLocal(s.start), end = parseLocal(s.end);
    if (Number.isNaN(start)) return { error: `${where}: "start" must look like "2026-12-10 09:00" (Asia/Colombo time)` };
    if (Number.isNaN(end)) return { error: `${where}: "end" must look like "2026-12-10 12:00" (Asia/Colombo time)` };
    if (end <= start) return { error: `${where}: "end" must be after "start"` };
    const emails = (Array.isArray(s.emails) ? s.emails : [s.emails]).map((e) => String(e || "").trim().toLowerCase());
    if (!emails.length || emails.some((e) => !EMAIL_RE.test(e))) return { error: `${where}: "emails" must be a list of email addresses` };
    slots.push({ start, end, emails: new Set(emails) });
  }
  return { slots };
}

let cache = { raw: null, parsed: null };
function load() {
  const raw = process.env.EXAM_SCHEDULE || "";
  if (cache.raw !== raw) cache = { raw, parsed: raw.trim() ? parse(raw) : null };
  return cache.parsed;
}

function isEnabled() {
  return !!load();
}

const CONFIG_ERROR = "The assessment schedule is not set up correctly. Please contact the hiring team.";

// Decides whether `email` may start the test at time `now`.
// Returns { ok: true, slot? } when allowed (slot is omitted when the schedule is off), otherwise
// { ok: false, reason: "not-listed" | "early" | "ended" | "config", error, opensAt?, endedAt? }.
function checkAccess(email, now = Date.now()) {
  const s = load();
  if (!s) return { ok: true };
  if (s.error) {
    console.error(`EXAM SCHEDULE INVALID ${s.error}`);
    return { ok: false, reason: "config", error: CONFIG_ERROR };
  }
  const addr = String(email || "").trim().toLowerCase();
  const mine = addr ? s.slots.filter((x) => x.emails.has(addr)) : [];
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

module.exports = { isEnabled, checkAccess, parse, parseLocal, fmt, TIMEZONE, TZ_LABEL };
