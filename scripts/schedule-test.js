// Exam schedule tests (lib/schedule.js, api/schedule.js and the storage the admin page saves the schedule in).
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
  async get(pathname, opts) {
    blobOps++;
    assert.strictEqual(opts.access, "private"); assert.strictEqual(opts.useCache, false, "reads must skip the CDN cache");
    if (blobDown) throw new Error("Vercel Blob: service unavailable");
    const b = blobs.get(pathname);
    return b ? { statusCode: 200, stream: new Response(b.text).body, headers: new Headers(), blob: { pathname, etag: b.etag } } : null;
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

// Validation.
const P = (slot) => schedule.parseSlots([slot]);
assert.match(schedule.parseSlots({}).error, /must be a list/);
assert.match(P(null).error, /must be an object/);
assert.match(P({ start: "2026-12-10 12:00", end: "2026-12-10 09:00", emails: ["a@x.com"] }).error, /after/);
assert.match(P({ start: "2026-12-10", end: "2026-12-10 09:00", emails: ["a@x.com"] }).error, /^Slot 1: the start must be/);
assert.match(P({ start: "2026-12-10 09:00", end: "2026-12-10 12:00", emails: ["not-an-email"] }).error, /"not-an-email" is not a valid email/);
assert.match(P({ start: "2026-12-10 09:00", end: "2026-12-10 12:00", emails: [] }).error, /at least one email/);
assert.match(schedule.parseSlots([{ label: "Batch 2", start: "2026-12-10 09:00", end: "2026-12-10 08:00", emails: ["a@x.com"] }]).error, /^Slot 1 \(Batch 2\): the end must be after the start/);
// Normalised for storage: "T" accepted, addresses lower-cased, de-duplicated, and may be pasted as one block of text.
assert.deepStrictEqual(schedule.parseSlots([{ label: " B1 ", start: "2026-12-10T09:00", end: "2026-12-10 12:00", emails: "A@x.com, b@x.com\nb@x.com;c@x.com" }]).slots,
  [{ label: "B1", start: "2026-12-10 09:00", end: "2026-12-10 12:00", emails: ["a@x.com", "b@x.com", "c@x.com"] }]);
assert.strictEqual(schedule.toLocal(at("2027-01-01 00:15")), "2027-01-01 00:15");
assert.ok(P({ start: "2026-12-10 09:00", end: "2026-12-10 12:00", emails: "one@x.com" }).slots, "a single address string is fine");

// Puts a schedule straight into the (fake) storage, as the admin page would have saved it.
const KEY = "settings/schedule.json";
const seed = (slots, enabled = true) => { blobs.set(KEY, { text: JSON.stringify({ enabled, slots, updatedAt: 1 }), etag: `"e${++etagN}"` }); schedule.clearCache(); };
const useStorage = (on) => { if (on) process.env.BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_test"; else delete process.env.BLOB_READ_WRITE_TOKEN; schedule.clearCache(); };

(async () => {
// Off without storage, and with storage but nothing saved yet: everyone allowed.
assert.strictEqual(await schedule.isEnabled(), false);
assert.deepStrictEqual(await schedule.checkAccess("anyone@example.com"), { ok: true });
useStorage(true);
assert.strictEqual(await schedule.isEnabled(), false);
assert.deepStrictEqual(await schedule.checkAccess("anyone@example.com"), { ok: true });

seed([
  { start: "2026-12-10 09:00", end: "2026-12-10 12:00", emails: ["Alice@Example.com", "bob@example.com"] },
  { start: "2026-12-11 14:00", end: "2026-12-11 17:00", emails: ["bob@example.com"] },
]);
assert.strictEqual(await schedule.isEnabled(), true);
const A = (email, when) => schedule.checkAccess(email, at(when));
assert.strictEqual((await A("alice@example.com", "2026-12-10 09:00")).ok, true, "start is inclusive; email case ignored");
assert.deepStrictEqual((await A(" ALICE@example.com ", "2026-12-10 11:59")).slot, { start: at("2026-12-10 09:00"), end: at("2026-12-10 12:00") });
assert.strictEqual((await A("alice@example.com", "2026-12-10 12:00")).reason, "ended", "end is exclusive");
let r = await A("alice@example.com", "2026-12-10 08:59");
assert.strictEqual(r.reason, "early"); assert.match(r.error, /opens on Thu 10 Dec 2026, 09:00 \(Sri Lanka time\)/);
assert.match((await A("alice@example.com", "2026-12-12 09:00")).error, /ended on Thu 10 Dec 2026, 12:00/);
assert.strictEqual((await A("carol@example.com", "2026-12-10 10:00")).reason, "not-listed");
assert.strictEqual((await A("", "2026-12-10 10:00")).reason, "not-listed");
// Several slots for one address: between slots it points at the next one; inside the second it's allowed.
assert.match((await A("bob@example.com", "2026-12-10 13:00")).error, /opens on Fri 11 Dec 2026, 14:00/);
assert.strictEqual((await A("bob@example.com", "2026-12-11 15:00")).slot.end, at("2026-12-11 17:00"));
assert.match((await A("bob@example.com", "2026-12-11 18:00")).error, /ended on Fri 11 Dec 2026, 17:00/);

  const verifyEmail = require("../api/verify-email"), verifyCode = require("../api/verify-code"), start = require("../api/start");
  const inSlot = at("2026-12-10 10:00");

  // Not listed / too early: refused before any email is sent.
  sent = null;
  r = await withNow(inSlot, () => call(verifyEmail, { name: "Carol", email: "carol@example.com" }));
  assert.strictEqual(r.code, 403); assert.strictEqual(r.body.reason, "schedule"); assert.strictEqual(sent, null);
  r = await withNow(at("2026-12-10 08:00"), () => call(verifyEmail, { name: "Alice", email: "alice@example.com" }));
  assert.strictEqual(r.code, 403); assert.match(r.body.error, /opens on/); assert.strictEqual(sent, null);

  // Listed and inside the slot: code is sent and accepted.
  const v = await withNow(inSlot, () => call(verifyEmail, { name: "Alice", email: "alice@example.com" }));
  assert.strictEqual(v.code, 200); assert.strictEqual(sent.to, "alice@example.com");
  const code = sent.subject.match(/(\d{6})$/)[1];
  const vc = await withNow(inSlot, () => call(verifyCode, { challenge: v.body.challenge, code }));
  assert.strictEqual(vc.code, 200); assert.strictEqual(vc.body.slotEnd, at("2026-12-10 12:00"));

  // The code was requested in the slot but entered after it closed: refused.
  const late = await withNow(at("2026-12-10 11:55"), () => call(verifyEmail, { name: "Alice", email: "alice@example.com" }));
  const lateCode = sent.subject.match(/(\d{6})$/)[1];
  r = await withNow(at("2026-12-10 12:01"), () => call(verifyCode, { challenge: late.body.challenge, code: lateCode }));
  assert.strictEqual(r.code, 403); assert.match(r.body.error, /ended/);
  // Verified in the slot, but the test is started after it closed: refused.
  const { createVerified } = require("../lib/verify-email");
  const lateVerified = await withNow(at("2026-12-10 11:30"), () => createVerified("Alice", "alice@example.com").verified);
  r = await withNow(at("2026-12-10 12:05"), () => call(start, { verified: lateVerified, track: "python" }));
  assert.strictEqual(r.code, 403); assert.strictEqual(r.body.reason, "schedule");

  // Full session: start inside the slot, switch, submit after the slot ended (allowed, but flagged).
  const switchTest = require("../api/switch"), submit = require("../api/submit");
  const st = await withNow(at("2026-12-10 10:30"), () => call(start, { verified: vc.body.verified, track: "python" }));
  assert.strictEqual(st.code, 200); assert.strictEqual(st.body.slotEnd, at("2026-12-10 12:00"));
  const sw = await withNow(at("2026-12-10 11:45"), () => call(switchTest, { token: st.body.token, track: "android" }));
  assert.strictEqual(sw.code, 200); assert.strictEqual(sw.body.slotEnd, at("2026-12-10 12:00"), "slot kept through a switch");
  // The slot is signed into the token: extending it breaks the signature.
  const [tb, tm] = sw.body.token.split(".");
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(tb, "base64url")), slot: { start: 0, end: 9e15 } })).toString("base64url") + "." + tm;
  assert.strictEqual((await call(submit, { token: forged, answers: [] })).code, 400);
  const sub = await withNow(at("2026-12-10 12:10"), () => call(submit, { token: sw.body.token, answers: [] }));
  assert.strictEqual(sub.code, 200); assert.ok(sub.body.emailed);
  assert.ok(sent.text.includes("Time slot: Thu 10 Dec 2026, 09:00 (Sri Lanka time) to Thu 10 Dec 2026, 12:00 (Sri Lanka time)"), sent.text);
  assert.ok(sent.text.includes("Note: Submitted 10m 0s after the slot ended"));
  assert.deepStrictEqual(require("../lib/receipt").open(sub.body.receipt).slot, { start: at("2026-12-10 09:00"), end: at("2026-12-10 12:00") });
  const cfg = res(); await require("../api/config")({ method: "GET" }, cfg);
  assert.strictEqual(cfg.body.scheduled, true); assert.strictEqual(cfg.body.timezone, "Asia/Colombo");

  // The schedule needs email verification.
  process.env.EMAIL_VERIFICATION = "off";
  r = await withNow(inSlot, () => call(start, { name: "Alice", track: "python" }));
  assert.strictEqual(r.code, 503);
  delete process.env.EMAIL_VERIFICATION;

  // A broken schedule fails closed.
  seed([{ start: "oops", end: "2026-12-10 12:00", emails: ["alice@example.com"] }]);
  const errLog = console.error; console.error = () => {};
  r = await withNow(inSlot, () => call(verifyEmail, { name: "Alice", email: "alice@example.com" }));
  console.error = errLog;
  assert.strictEqual(r.code, 503);

  // The result email shows the slot and flags a submission after it ended.
  const { buildEmail } = require("../lib/report");
  const slot = { start: at("2026-12-10 09:00"), end: at("2026-12-10 12:00") };
  const result = { total: 1, max: 2, percent: 50, byModule: {}, details: [] };
  const base = { name: "Alice", email: "alice@example.com", track: "python", seed: 1, startedAt: at("2026-12-10 11:00"), result, slot };
  let m = buildEmail({ ...base, finishedAt: at("2026-12-10 11:50") });
  assert.ok(m.text.includes("Time slot: Thu 10 Dec 2026, 09:00 (Sri Lanka time) to Thu 10 Dec 2026, 12:00 (Sri Lanka time)"), m.text);
  assert.ok(!m.text.includes("after the slot ended"));
  m = buildEmail({ ...base, finishedAt: at("2026-12-10 12:30") });
  assert.ok(m.text.includes("Note: Submitted 30m 0s after the slot ended")); assert.ok(m.html.includes("after the slot ended"));
  assert.ok(!buildEmail({ ...base, slot: undefined, finishedAt: at("2026-12-10 12:30") }).text.includes("Time slot"));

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
  assert.deepStrictEqual(g.body.slots, []);
  r = await call(api, { password: PW, action: "save", enabled: true, slots: [], version: null });
  assert.strictEqual(r.code, 503); assert.match(r.body.error, /Vercel Blob/);

  // With storage but nothing saved yet: still off.
  useStorage(true);
  g = await call(api, { password: PW, action: "get" });
  assert.strictEqual(g.body.source, "none"); assert.strictEqual(g.body.enabled, false); assert.strictEqual(g.body.storage, true);
  assert.strictEqual(g.body.updatedAt, null); assert.strictEqual(g.body.version, null);
  // Invalid slots are refused with the slot named, and nothing is written.
  r = await call(api, { password: PW, action: "save", enabled: true, version: null, slots: [{ label: "Batch 1", start: "2026-12-10 09:00", end: "2026-12-10 08:00", emails: "dan@example.com" }] });
  assert.strictEqual(r.code, 400); assert.match(r.body.error, /Slot 1 \(Batch 1\): the end must be after the start/); assert.strictEqual(blobs.size, 0);
  // Save: written as a private blob, and applies at once.
  const slotsB = [{ label: "Batch 1", start: "2026-12-10T13:00", end: "2026-12-10T15:00", emails: "Dan@example.com\nerin@example.com" }];
  r = await call(api, { password: PW, action: "save", enabled: true, version: null, slots: slotsB });
  assert.strictEqual(r.code, 200); assert.strictEqual(r.body.source, "store"); assert.ok(r.body.updatedAt); assert.ok(r.body.version);
  assert.deepStrictEqual(r.body.slots, [{ label: "Batch 1", start: "2026-12-10 13:00", end: "2026-12-10 15:00", emails: ["dan@example.com", "erin@example.com"] }]);
  assert.deepStrictEqual(JSON.parse(blobs.get(KEY).text).slots, r.body.slots);
  const v1 = r.body.version;
  assert.strictEqual((await A("alice@example.com", "2026-12-10 10:00")).reason, "not-listed", "only saved slots apply");
  assert.strictEqual((await A("dan@example.com", "2026-12-10 13:30")).ok, true);
  // The candidate flow reads the saved schedule.
  sent = null;
  r = await withNow(at("2026-12-10 13:30"), () => call(verifyEmail, { name: "Erin", email: "erin@example.com" }));
  assert.strictEqual(r.code, 200); assert.strictEqual(sent.to, "erin@example.com");
  r = await withNow(at("2026-12-10 13:30"), () => call(verifyEmail, { name: "Alice", email: "alice@example.com" }));
  assert.strictEqual(r.code, 403);
  // Saving over someone else's change is refused: creating when it already exists, or a stale version.
  r = await call(api, { password: PW, action: "save", enabled: true, version: null, slots: slotsB });
  assert.strictEqual(r.code, 409);
  r = await call(api, { password: PW, action: "save", enabled: true, version: '"stale"', slots: slotsB });
  assert.strictEqual(r.code, 409);
  // Switching the schedule off lets anyone with a verified email in, and keeps the slots for later.
  r = await call(api, { password: PW, action: "save", enabled: false, version: v1, slots: slotsB });
  assert.strictEqual(r.code, 200); assert.strictEqual(r.body.enabled, false); assert.strictEqual(r.body.slots.length, 1); assert.notStrictEqual(r.body.version, v1);
  assert.strictEqual(await schedule.isEnabled(), false);
  assert.deepStrictEqual(await schedule.checkAccess("anyone@example.com"), { ok: true });
  const cfgOff = res(); await require("../api/config")({ method: "GET" }, cfgOff); assert.strictEqual(cfgOff.body.scheduled, false);
  assert.strictEqual((await call(api, { password: PW, action: "save", enabled: true, version: v1, slots: slotsB })).code, 409, "the old version is stale now");
  // On with no slots: nobody can start.
  r = await call(api, { password: PW, action: "save", enabled: true, version: r.body.version, slots: [] });
  assert.strictEqual(r.code, 200);
  assert.strictEqual((await A("dan@example.com", "2026-12-10 13:30")).reason, "not-listed");

  // Candidate checks reuse a read for 30 seconds (Blob operations are limited on the free plan); the admin page reads fresh.
  const t0 = Date.now();
  await withNow(t0, async () => { schedule.clearCache(); await schedule.isEnabled(); });
  blobs.set(KEY, { text: JSON.stringify({ enabled: false, slots: [], updatedAt: 2 }), etag: '"other-instance"' }); // saved from another server instance
  let ops = blobOps;
  assert.strictEqual(await withNow(t0 + 29000, () => schedule.isEnabled()), true, "cached for 30s");
  for (let i = 0; i < 5; i++) await withNow(t0 + 1000, () => schedule.checkAccess("dan@example.com"));
  assert.strictEqual(blobOps, ops, "no Blob reads while cached");
  assert.strictEqual((await call(api, { password: PW, action: "get" })).body.version, '"other-instance"', "admin page reads fresh");
  schedule.clearCache(); await withNow(t0, () => schedule.isEnabled()); blobs.set(KEY, { text: JSON.stringify({ enabled: false, slots: [], updatedAt: 3 }), etag: '"e-later"' });
  assert.strictEqual(await withNow(t0 + 31000, () => schedule.isEnabled()), false, "re-read after 30s");

  // Storage down or holding a broken value: fails closed (an error is never cached), and the editor shows the problem.
  const errLog2 = console.error; console.error = () => {};
  schedule.clearCache(); blobDown = true;
  assert.strictEqual((await A("dan@example.com", "2026-12-10 13:30")).reason, "config");
  g = await call(api, { password: PW, action: "get" }); assert.match(g.body.error, /couldn't be read/);
  const cfgDown = res(); await require("../api/config")({ method: "GET" }, cfgDown); assert.strictEqual(cfgDown.body.scheduled, true);
  r = await call(api, { password: PW, action: "save", enabled: true, version: null, slots: [] }); assert.strictEqual(r.code, 500);
  blobDown = false;
  assert.notStrictEqual((await A("dan@example.com", "2026-12-10 13:30")).reason, "config", "recovers on the next request");
  seed([{ start: "bad", end: "2026-12-10 12:00", emails: ["a@x.com"] }]);
  assert.strictEqual((await A("a@x.com", "2026-12-10 10:00")).reason, "config");
  console.error = errLog2;
  useStorage(false); delete process.env.ADMIN_PASSWORD;

  console.log("Schedule tests passed.");
})().catch((e) => { console.error(e); process.exit(1); });
