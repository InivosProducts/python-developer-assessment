// Exam schedule and time-limit tests: lib/schedule.js, api/schedule.js, the Vercel Blob storage the admin page saves to,
// per-assessment time limits with the 5-minute extension, and the scheduled candidate flow.
// Runs without the real question banks or TOKEN_SECRET: the banks, Mailgun, DNS and Vercel Blob are stubbed.
process.env.TOKEN_SECRET = "schedule-test-secret-1234567890";
process.env.MAILGUN_API_KEY = "x"; process.env.MAILGUN_DOMAIN = "example.mailgun.org"; process.env.RESULTS_TO = "test@example.com";
delete process.env.EMAIL_VERIFICATION; delete process.env.MAILGUN_VALIDATION;
delete process.env.BLOB_READ_WRITE_TOKEN; delete process.env.BLOB_STORE_ID;
const assert = require("assert");
const schedule = require("../lib/schedule");

// Small stand-in for the encrypted Python and Android banks (8 modules x 3 MCQ + 1 free text), so full test sessions run.
const fakeBank = { MODULES: [...Array(8).keys()].map((m) => "Module " + m), BANK: [] };
for (let m = 0; m < 8; m++) {
  for (let i = 0; i < 3; i++) fakeBank.BANK.push({ m, type: "mcq", q: `Q${m}.${i}`, options: ["a", "b", "c", "d"], a: 0 });
  fakeBank.BANK.push({ m, type: "text", q: `T${m}`, keys: [["x"]], model: "x" });
}
for (const b of ["bank", "bank-android"]) { const f = require.resolve("../lib/" + b); require.cache[f] = { id: f, filename: f, loaded: true, exports: fakeBank }; }

// Fake Vercel Blob (@vercel/blob: get/put, private blobs, ETag-conditional writes) and Mailgun.
let sent = null, blobs = new Map(), blobDown = false, blobOps = 0, etagN = 0;
const realBlob = require("@vercel/blob");
const fakeBlob = {
  BlobPreconditionFailedError: realBlob.BlobPreconditionFailedError,
  BlobNotFoundError: realBlob.BlobNotFoundError,
  async head(pathname) {
    blobOps++;
    if (blobDown) throw new Error("Vercel Blob: service unavailable");
    const b = blobs.get(pathname);
    if (!b) throw new realBlob.BlobNotFoundError();
    return { pathname, etag: b.etag };
  },
  async get(pathname, opts) {
    blobOps++;
    assert.strictEqual(opts.access, "private"); assert.strictEqual(opts.useCache, false, "reads must skip the CDN cache");
    if (blobDown) throw new Error("Vercel Blob: service unavailable");
    const b = blobs.get(pathname);
    return b ? { statusCode: 200, stream: new Response(b.text).body, headers: new Headers(), blob: { pathname, etag: "W/" + b.etag } } : null;
  },
  async put(pathname, body, opts) {
    blobOps++;
    assert.strictEqual(opts.access, "private"); assert.strictEqual(opts.addRandomSuffix, false);
    if (blobDown) throw new Error("Vercel Blob: service unavailable");
    const b = blobs.get(pathname);
    if (opts.ifMatch !== undefined && (!b || b.etag !== opts.ifMatch)) throw new realBlob.BlobPreconditionFailedError();
    if (opts.ifMatch === undefined && !opts.allowOverwrite && b) throw new Error("Vercel Blob: This blob already exists");
    const etag = `"e${++etagN}"`; blobs.set(pathname, { text: body, etag });
    return { pathname, etag };
  },
};
{ const f = require.resolve("@vercel/blob"); require.cache[f] = { id: f, filename: f, loaded: true, exports: fakeBlob }; }
global.fetch = async (url, opts = {}) => { sent = Object.fromEntries(new URLSearchParams(opts.body)); return { ok: true, text: async () => JSON.stringify({ id: "<id>" }) }; };
const emailCheck = require("../lib/email-check");
emailCheck.resolver.resolveMx = async () => [{ exchange: "mx.example.com", priority: 10 }];

const at = (s) => schedule.parseLocal(s);
const withNow = async (t, fn) => { const real = Date.now; Date.now = () => t; try { return await fn(); } finally { Date.now = real; } };
const res = () => { const r = { code: 0, body: null }; r.status = (c) => (r.code = c, r); r.json = (b) => (r.body = b, r); r.setHeader = () => {}; return r; };
const call = async (h, body) => { const r = res(); await h({ method: "POST", body }, r); return r; };

// Times are Asia/Colombo (UTC+05:30).
assert.strictEqual(at("2026-12-10 09:00"), Date.parse("2026-12-10T03:30:00Z"));
assert.strictEqual(at("2026-12-10T09:00"), Date.parse("2026-12-10T03:30:00Z"));
assert.strictEqual(at("2027-01-01 00:15"), Date.parse("2026-12-31T18:45:00Z"));
for (const bad of ["", "2026-12-10", "2026-12-10 9:00", "2026-13-01 09:00", "2026-02-30 09:00", "2026-12-10 24:00", "10/12/2026 09:00"]) assert.ok(Number.isNaN(at(bad)), bad);
assert.strictEqual(schedule.fmt(at("2026-12-10 09:00")), "Thu 10 Dec 2026, 09:00 (Sri Lanka time)");
assert.strictEqual(schedule.toLocal(at("2027-01-01 00:15")), "2027-01-01 00:15");
assert.strictEqual(schedule.fmtRange(at("2026-12-10 09:00"), at("2026-12-10 09:45")), "Thu 10 Dec 2026, 09:00 to 09:45 (Sri Lanka time)");
assert.strictEqual(schedule.fmtRange(at("2026-12-10 23:30"), at("2026-12-11 00:15")), "Thu 10 Dec 2026, 23:30 to Fri 11 Dec 2026, 00:15 (Sri Lanka time)");

// Time allowed per assessment, plus a 5-minute extension.
const paper = require("../lib/paper");
const MIN = 60000;
assert.strictEqual(paper.durationMs("python"), 30 * MIN);
assert.strictEqual(paper.durationMs("android"), 45 * MIN);
assert.deepStrictEqual(paper.LEVELS.map((l) => paper.durationMs("cpp", l) / MIN), [30, 45, 60]);
assert.strictEqual(paper.GRACE_MS, 5 * MIN);
assert.deepStrictEqual(paper.trackList().map((t) => t.minutes), [30, null, 45]);
assert.deepStrictEqual(paper.trackList()[1].levels.map((l) => l.minutes), [30, 45, 60]);

// Entry validation: one candidate, one assessment, one start time; the slot lasts as long as the assessment.
const E = (...list) => schedule.parseEntries(list);
assert.match(schedule.parseEntries({}).error, /must be a list/);
assert.match(E(null).error, /must be an object/);
assert.match(E({ track: "python", start: "2026-12-10 09:00" }).error, /^Entry 1: enter the candidate's email/);
assert.match(E({ email: "nope", track: "python", start: "2026-12-10 09:00" }).error, /"nope" is not a valid email/);
assert.match(E({ email: "a@x.com", start: "2026-12-10 09:00" }).error, /^Entry 1 \(a@x.com\): choose the assessment$/);
assert.match(E({ email: "a@x.com", track: "java", start: "2026-12-10 09:00" }).error, /choose the assessment$/);
assert.match(E({ email: "a@x.com", track: "cpp", start: "2026-12-10 09:00" }).error, /choose the assessment level/);
assert.match(E({ email: "a@x.com", track: "python", start: "2026-12-10" }).error, /the start must be/);
// The same candidate can have several slots, but they can't overlap.
assert.match(E({ email: "a@x.com", track: "cpp", level: "advanced", start: "2026-12-10 09:00" }, { email: "A@x.com", track: "python", start: "2026-12-10 09:59" }).error, /^Entry 2 \(a@x.com\): overlaps another slot/);
assert.ok(E({ email: "a@x.com", track: "cpp", level: "advanced", start: "2026-12-10 09:00" }, { email: "a@x.com", track: "python", start: "2026-12-10 10:00" }).entries, "back to back is fine");
assert.ok(E({ email: "a@x.com", track: "python", start: "2026-12-10 09:00" }, { email: "b@x.com", track: "python", start: "2026-12-10 09:00" }).entries, "other candidates can share a time");
// Normalised for storage: email lower-cased, name trimmed, "T" accepted, Python's level dropped.
assert.deepStrictEqual(E({ email: " Nimal@X.com ", name: " Nimal P ", track: "python", level: "advanced", start: "2026-12-10T09:00" }).entries,
  [{ email: "nimal@x.com", name: "Nimal P", track: "python", start: "2026-12-10 09:00" }]);
assert.deepStrictEqual(schedule.describe([{ email: "a@x.com", track: "cpp", level: "intermediate", start: "2026-12-10 23:30" }]),
  [{ email: "a@x.com", track: "cpp", level: "intermediate", start: "2026-12-10 23:30", end: "2026-12-11 00:15", minutes: 45, assessment: "C++ Developer (Intermediate)" }]);

// Puts a schedule straight into the (fake) storage, as the admin page would have saved it.
const KEY = "settings/exam-schedule.json";
const seed = (entries, enabled = true) => { blobs.set(KEY, { text: JSON.stringify({ enabled, entries, updatedAt: 1 }), etag: `"e${++etagN}"` }); schedule.clearCache(); };
const useStorage = (on) => { if (on) process.env.BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_test"; else delete process.env.BLOB_READ_WRITE_TOKEN; schedule.clearCache(); };
const A = (email, when) => schedule.checkAccess(email, at(when));

(async () => {
  // Off without storage, and with storage but nothing saved yet: everyone allowed.
  assert.strictEqual(await schedule.isEnabled(), false);
  assert.deepStrictEqual(await schedule.checkAccess("anyone@example.com"), { ok: true });
  useStorage(true);
  assert.strictEqual(await schedule.isEnabled(), false);
  assert.deepStrictEqual(await schedule.checkAccess("anyone@example.com"), { ok: true });

  seed([
    { email: "alice@example.com", track: "python", start: "2026-12-10 09:00" },                    // 09:00-09:30
    { email: "bob@example.com", track: "cpp", level: "advanced", start: "2026-12-10 10:00" },      // 10:00-11:00
    { email: "bob@example.com", track: "android", start: "2026-12-11 14:00" },                     // 14:00-14:45
  ]);
  assert.strictEqual(await schedule.isEnabled(), true);
  assert.deepStrictEqual((await A(" ALICE@example.com ", "2026-12-10 09:00")).slot, { start: at("2026-12-10 09:00"), end: at("2026-12-10 09:30"), track: "python", level: null }, "start inclusive, case ignored");
  assert.strictEqual((await A("alice@example.com", "2026-12-10 09:29")).ok, true);
  assert.strictEqual((await A("alice@example.com", "2026-12-10 09:30")).reason, "ended", "the slot ends after the assessment's 30 minutes");
  let r = await A("alice@example.com", "2026-12-10 08:59");
  assert.strictEqual(r.reason, "early"); assert.strictEqual(r.error, "Your Python Developer assessment is scheduled for Thu 10 Dec 2026, 09:00 to 09:30 (Sri Lanka time). Please come back then.");
  assert.match((await A("alice@example.com", "2026-12-12 09:00")).error, /ended on Thu 10 Dec 2026, 09:30/);
  assert.strictEqual((await A("carol@example.com", "2026-12-10 10:00")).reason, "not-listed");
  assert.strictEqual((await A("", "2026-12-10 10:00")).reason, "not-listed");
  assert.deepStrictEqual((await A("bob@example.com", "2026-12-10 10:59")).slot, { start: at("2026-12-10 10:00"), end: at("2026-12-10 11:00"), track: "cpp", level: "advanced" });
  assert.match((await A("bob@example.com", "2026-12-10 11:00")).error, /Android\/Kotlin Embedded Developer \(Mid-level\) assessment is scheduled for Fri 11 Dec 2026, 14:00 to 14:45/);
  assert.strictEqual((await A("bob@example.com", "2026-12-11 14:44")).slot.track, "android");
  assert.match((await A("bob@example.com", "2026-12-11 14:45")).error, /ended on Fri 11 Dec 2026, 14:45/);

  const verifyEmail = require("../api/verify-email"), verifyCode = require("../api/verify-code"), start = require("../api/start");
  const switchTest = require("../api/switch"), submit = require("../api/submit"), { createVerified } = require("../lib/verify-email");
  const receipt = require("../lib/receipt");

  // Not listed / too early: refused before any email is sent.
  sent = null;
  r = await withNow(at("2026-12-10 09:10"), () => call(verifyEmail, { name: "Carol", email: "carol@example.com" }));
  assert.strictEqual(r.code, 403); assert.strictEqual(r.body.reason, "schedule"); assert.strictEqual(sent, null);
  r = await withNow(at("2026-12-10 08:00"), () => call(verifyEmail, { name: "Alice", email: "alice@example.com" }));
  assert.strictEqual(r.code, 403); assert.match(r.body.error, /scheduled for/); assert.strictEqual(sent, null);

  // Inside the slot: code sent; entering it tells the page the assigned assessment and slot.
  const v = await withNow(at("2026-12-10 09:05"), () => call(verifyEmail, { name: "Alice", email: "alice@example.com" }));
  assert.strictEqual(v.code, 200); assert.strictEqual(sent.to, "alice@example.com");
  const code = sent.subject.match(/(\d{6})$/)[1];
  const vc = await withNow(at("2026-12-10 09:06"), () => call(verifyCode, { challenge: v.body.challenge, code }));
  assert.strictEqual(vc.code, 200);
  assert.deepStrictEqual(vc.body.assigned, { track: "python", level: null, title: "Python Developer", levelLabel: null, minutes: 30, start: at("2026-12-10 09:00"), end: at("2026-12-10 09:30") });
  // The code was requested in the slot but entered after it ended: refused.
  const lateCh = await withNow(at("2026-12-10 09:28"), () => call(verifyEmail, { name: "Alice", email: "alice@example.com" }));
  const lateCode = sent.subject.match(/(\d{6})$/)[1];
  r = await withNow(at("2026-12-10 09:31"), () => call(verifyCode, { challenge: lateCh.body.challenge, code: lateCode }));
  assert.strictEqual(r.code, 403); assert.match(r.body.error, /ended/);
  // Verified in the slot, but started after it ended: refused.
  const lateVerified = await withNow(at("2026-12-10 09:20"), () => createVerified("Alice", "alice@example.com").verified);
  r = await withNow(at("2026-12-10 09:30"), () => call(start, { verified: lateVerified }));
  assert.strictEqual(r.code, 403); assert.strictEqual(r.body.reason, "schedule");

  // Scheduled start: the assessment comes from the schedule (what the browser asks for is ignored), and the candidate
  // gets the full time from when they press Start, even near the end of the slot (09:25 in a 09:00-09:30 slot).
  const st = await withNow(at("2026-12-10 09:25"), () => call(start, { verified: vc.body.verified, track: "cpp", level: "advanced" }));
  assert.strictEqual(st.code, 200); assert.strictEqual(st.body.track, "python"); assert.strictEqual(st.body.level, null);
  assert.strictEqual(st.body.deadline, at("2026-12-10 09:55"), "30 minutes from Start, past the slot's end"); assert.strictEqual(st.body.graceMs, 5 * MIN);
  assert.strictEqual(st.body.minutes, 30); assert.strictEqual(st.body.scheduled, true); assert.strictEqual(st.body.serverNow, at("2026-12-10 09:25"));
  assert.strictEqual(st.body.paper.length, 20);
  // Scheduled tests can't switch assessment.
  r = await withNow(at("2026-12-10 09:26"), () => call(switchTest, { token: st.body.token, track: "android" }));
  assert.strictEqual(r.code, 400); assert.match(r.body.error, /set by the hiring team/);
  // The deadline is signed into the token: moving it breaks the signature.
  const [tb, tm] = st.body.token.split(".");
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(tb, "base64url")), deadline: 9e15 })).toString("base64url") + "." + tm;
  assert.strictEqual((await call(submit, { token: forged, answers: [] })).code, 400);
  // On time: no timing notes beyond the slot and the limit.
  let sub = await withNow(at("2026-12-10 09:54"), () => call(submit, { token: st.body.token, answers: [] }));
  assert.strictEqual(sub.code, 200);
  assert.ok(sent.text.includes("Scheduled slot: Thu 10 Dec 2026, 09:00 to 09:30 (Sri Lanka time)"), sent.text);
  assert.ok(sent.text.includes("Time limit: 10/12/2026, 09:55:00 (Asia/Colombo), plus a 5-minute extension"), sent.text);
  assert.ok(!/Note:/.test(sent.text)); assert.ok(!sent.subject.startsWith("[LATE]"));
  assert.strictEqual(receipt.open(sub.body.receipt).deadline, at("2026-12-10 09:55"));
  // In the extension, accepted from the time-up prompt.
  sub = await withNow(at("2026-12-10 09:58"), () => call(submit, { token: st.body.token, answers: [], auto: true }));
  assert.ok(sent.text.includes("Note: Used the extension: submitted 3m 0s after the time limit"), sent.text);
  assert.ok(sent.text.includes("Note: Submitted from the time-up prompt"));
  assert.ok(!sent.subject.startsWith("[LATE]")); assert.strictEqual(receipt.open(sub.body.receipt).auto, true);
  // After the extension (e.g. the page was closed): still graded, but flagged as late.
  sub = await withNow(at("2026-12-10 10:05"), () => call(submit, { token: st.body.token, answers: [] }));
  assert.strictEqual(sub.code, 200); assert.ok(sent.subject.startsWith("[LATE] Python Developer test"), sent.subject);
  assert.ok(sent.text.includes("Note: LATE: submitted 10m 0s after the time limit, past the 5-minute extension"));
  assert.ok(sent.html.includes("LATE: submitted"));

  const cfg = res(); await require("../api/config")({ method: "GET" }, cfg);
  assert.strictEqual(cfg.body.scheduled, true); assert.strictEqual(cfg.body.timezone, "Asia/Colombo");

  // Schedule off: the candidate chooses, and the countdown starts when they start.
  seed([], false);
  const t0 = at("2026-12-12 10:00");
  const v2 = await withNow(t0, () => createVerified("Dan", "dan@example.com").verified);
  const py = await withNow(t0, () => call(start, { verified: v2, track: "python" }));
  assert.strictEqual(py.code, 200); assert.strictEqual(py.body.deadline, t0 + 30 * MIN); assert.strictEqual(py.body.scheduled, false);
  const an = await withNow(t0, () => call(start, { verified: v2, track: "android" }));
  assert.strictEqual(an.body.deadline, t0 + 45 * MIN); assert.strictEqual(an.body.minutes, 45);
  // Switching keeps the start time; the limit becomes the new assessment's.
  const sw = await withNow(t0 + 10 * MIN, () => call(switchTest, { token: py.body.token, track: "android" }));
  assert.strictEqual(sw.code, 200); assert.strictEqual(sw.body.startedAt, t0); assert.strictEqual(sw.body.deadline, t0 + 45 * MIN); assert.strictEqual(sw.body.graceMs, 5 * MIN);
  sub = await withNow(t0 + 44 * MIN, () => call(submit, { token: sw.body.token, answers: [] }));
  assert.strictEqual(sub.code, 200); assert.ok(!/Note:/.test(sent.text)); assert.ok(!sent.text.includes("Scheduled slot"));
  assert.ok(sent.text.includes("Time limit: 12/12/2026, 10:45:00 (Asia/Colombo)"), sent.text);

  // Result files from before time limits (no deadline) show no timing lines.
  const { buildEmail } = require("../lib/report");
  const old = buildEmail({ name: "Old", email: null, track: "python", seed: 1, startedAt: t0, finishedAt: t0 + 99 * MIN, result: { total: 1, max: 2, percent: 50, byModule: {}, details: [] } });
  assert.ok(!/Time limit|Scheduled slot|Note:/.test(old.text));

  // The schedule needs email verification.
  seed([{ email: "alice@example.com", track: "python", start: "2026-12-10 09:00" }]);
  process.env.EMAIL_VERIFICATION = "off";
  r = await withNow(at("2026-12-10 09:10"), () => call(start, { name: "Alice", track: "python" }));
  assert.strictEqual(r.code, 503);
  delete process.env.EMAIL_VERIFICATION;

  // A broken schedule fails closed.
  seed([{ email: "alice@example.com", track: "python", start: "oops" }]);
  const errLog = console.error; console.error = () => {};
  r = await withNow(at("2026-12-10 09:10"), () => call(verifyEmail, { name: "Alice", email: "alice@example.com" }));
  console.error = errLog;
  assert.strictEqual(r.code, 503);

  // Schedule editor (/api/schedule, admin password) and the schedule saved in storage.
  useStorage(false); blobs.clear();
  const api = require("../api/schedule");
  const quiet = async (fn) => { const w = console.warn; console.warn = () => {}; try { return await fn(); } finally { console.warn = w; } };
  assert.strictEqual((await call(api, { password: "x", action: "get" })).code, 503, "off without ADMIN_PASSWORD");
  process.env.ADMIN_PASSWORD = "correct-horse-battery";
  assert.strictEqual((await quiet(() => call(api, { password: "wrong", action: "get" }))).code, 401);
  const PW = "correct-horse-battery";
  // No storage: the schedule is off, and saving explains what to set up.
  let g = await call(api, { password: PW, action: "get" });
  assert.strictEqual(g.code, 200); assert.strictEqual(g.body.source, "none"); assert.strictEqual(g.body.storage, false); assert.strictEqual(g.body.enabled, false);
  assert.deepStrictEqual(g.body.entries, []);
  assert.deepStrictEqual(g.body.assessments.map((a) => [a.track, a.level, a.minutes]), [["python", null, 30], ["cpp", "beginner", 30], ["cpp", "intermediate", 45], ["cpp", "advanced", 60], ["android", null, 45]]);
  r = await call(api, { password: PW, action: "save", enabled: true, entries: [], version: null });
  assert.strictEqual(r.code, 503); assert.match(r.body.error, /Vercel Blob/);

  // With storage but nothing saved yet: still off.
  useStorage(true);
  g = await call(api, { password: PW, action: "get" });
  assert.strictEqual(g.body.source, "none"); assert.strictEqual(g.body.enabled, false); assert.strictEqual(g.body.storage, true);
  assert.strictEqual(g.body.updatedAt, null); assert.strictEqual(g.body.version, null);
  // Invalid entries are refused with the entry named, and nothing is written.
  r = await call(api, { password: PW, action: "save", enabled: true, version: null, entries: [{ email: "dan@example.com", track: "cpp", start: "2026-12-10 13:00" }] });
  assert.strictEqual(r.code, 400); assert.match(r.body.error, /Entry 1 \(dan@example.com\): choose the assessment level/); assert.strictEqual(blobs.size, 0);
  // Save: written as a private blob, applies at once, and comes back with end times.
  const entriesB = [
    { email: "Dan@example.com", name: "Dan", track: "cpp", level: "intermediate", start: "2026-12-10T13:00" },
    { email: "erin@example.com", track: "android", start: "2026-12-10 13:00" },
  ];
  r = await call(api, { password: PW, action: "save", enabled: true, version: null, entries: entriesB });
  assert.strictEqual(r.code, 200); assert.strictEqual(r.body.source, "store"); assert.ok(r.body.updatedAt); assert.ok(r.body.version);
  assert.deepStrictEqual(r.body.entries, [
    { email: "dan@example.com", name: "Dan", track: "cpp", level: "intermediate", start: "2026-12-10 13:00", end: "2026-12-10 13:45", minutes: 45, assessment: "C++ Developer (Intermediate)" },
    { email: "erin@example.com", track: "android", start: "2026-12-10 13:00", end: "2026-12-10 13:45", minutes: 45, assessment: "Android/Kotlin Embedded Developer (Mid-level)" },
  ]);
  assert.deepStrictEqual(JSON.parse(blobs.get(KEY).text).entries[0], { email: "dan@example.com", name: "Dan", track: "cpp", level: "intermediate", start: "2026-12-10 13:00" }, "end times aren't stored");
  const v1 = r.body.version;
  assert.strictEqual((await A("alice@example.com", "2026-12-10 09:10")).reason, "not-listed", "only saved entries apply");
  assert.strictEqual((await A("dan@example.com", "2026-12-10 13:30")).slot.level, "intermediate");
  // The candidate flow reads the saved schedule.
  sent = null;
  r = await withNow(at("2026-12-10 13:30"), () => call(verifyEmail, { name: "Erin", email: "erin@example.com" }));
  assert.strictEqual(r.code, 200); assert.strictEqual(sent.to, "erin@example.com");
  // Saving over someone else's change is refused: creating when it already exists, or a stale version.
  assert.strictEqual((await call(api, { password: PW, action: "save", enabled: true, version: null, entries: entriesB })).code, 409);
  assert.strictEqual((await call(api, { password: PW, action: "save", enabled: true, version: '"stale"', entries: entriesB })).code, 409);
  // Opening the editor and saving with nobody else editing works (the loaded version matches what the save checks).
  { const g0 = await call(api, { password: PW, action: "get" }); assert.strictEqual(g0.body.version, blobs.get(KEY).etag);
    const before = blobs.get(KEY);
    // A version tag that doesn't match but the same updatedAt: nobody else saved, so it's retried and saved.
    const r0 = await call(api, { password: PW, action: "save", enabled: true, version: '"odd-form"', updatedAt: g0.body.updatedAt, entries: entriesB });
    assert.strictEqual(r0.code, 200, "same updatedAt: saved");
    // A different updatedAt means someone else saved: still refused.
    assert.strictEqual((await call(api, { password: PW, action: "save", enabled: true, version: '"odd-form"', updatedAt: 1, entries: entriesB })).code, 409);
    blobs.set(KEY, before); schedule.clearCache(); }
  // Switching the schedule off lets anyone with a verified email in, and keeps the entries for later.
  r = await call(api, { password: PW, action: "save", enabled: false, version: v1, entries: entriesB });
  assert.strictEqual(r.code, 200); assert.strictEqual(r.body.enabled, false); assert.strictEqual(r.body.entries.length, 2); assert.notStrictEqual(r.body.version, v1);
  assert.strictEqual(await schedule.isEnabled(), false);
  assert.deepStrictEqual(await schedule.checkAccess("anyone@example.com"), { ok: true });
  const cfgOff = res(); await require("../api/config")({ method: "GET" }, cfgOff); assert.strictEqual(cfgOff.body.scheduled, false);
  assert.strictEqual((await call(api, { password: PW, action: "save", enabled: true, version: v1, entries: entriesB })).code, 409, "the old version is stale now");
  // On with no entries: nobody can start.
  r = await call(api, { password: PW, action: "save", enabled: true, version: r.body.version, entries: [] });
  assert.strictEqual(r.code, 200);
  assert.strictEqual((await A("dan@example.com", "2026-12-10 13:30")).reason, "not-listed");

  // Candidate checks reuse a read for 30 seconds (Blob operations are limited on the free plan); the admin page reads fresh.
  const c0 = Date.now();
  await withNow(c0, async () => { schedule.clearCache(); await schedule.isEnabled(); });
  blobs.set(KEY, { text: JSON.stringify({ enabled: false, entries: [], updatedAt: 2 }), etag: '"other-instance"' }); // saved from another server instance
  const ops = blobOps;
  assert.strictEqual(await withNow(c0 + 29000, () => schedule.isEnabled()), true, "cached for 30s");
  for (let i = 0; i < 5; i++) await withNow(c0 + 1000, () => schedule.checkAccess("dan@example.com"));
  assert.strictEqual(blobOps, ops, "no Blob reads while cached");
  assert.strictEqual((await call(api, { password: PW, action: "get" })).body.version, '"other-instance"', "admin page reads fresh");
  schedule.clearCache(); await withNow(c0, () => schedule.isEnabled()); blobs.set(KEY, { text: JSON.stringify({ enabled: false, entries: [], updatedAt: 3 }), etag: '"e-later"' });
  assert.strictEqual(await withNow(c0 + 31000, () => schedule.isEnabled()), false, "re-read after 30s");

  // Storage down or holding a broken value: fails closed (an error is never cached), and the editor shows the problem.
  const errLog2 = console.error; console.error = () => {};
  schedule.clearCache(); blobDown = true;
  assert.strictEqual((await A("dan@example.com", "2026-12-10 13:30")).reason, "config");
  g = await call(api, { password: PW, action: "get" }); assert.match(g.body.error, /couldn't be read/);
  const cfgDown = res(); await require("../api/config")({ method: "GET" }, cfgDown); assert.strictEqual(cfgDown.body.scheduled, true);
  r = await call(api, { password: PW, action: "save", enabled: true, version: null, entries: [] }); assert.strictEqual(r.code, 500);
  blobDown = false;
  assert.notStrictEqual((await A("dan@example.com", "2026-12-10 13:30")).reason, "config", "recovers on the next request");
  seed([{ email: "a@x.com", track: "python", start: "bad" }]);
  assert.strictEqual((await A("a@x.com", "2026-12-10 10:00")).reason, "config");
  console.error = errLog2;
  useStorage(false); delete process.env.ADMIN_PASSWORD;

  console.log("Schedule tests passed.");
})().catch((e) => { console.error(e); process.exit(1); });
