// Exam schedule tests (EXAM_SCHEDULE, lib/schedule.js). Runs without the question banks, so it needs no real
// TOKEN_SECRET: Mailgun and DNS are stubbed, and only the paths that don't build a paper are exercised.
process.env.TOKEN_SECRET = "schedule-test-secret-1234567890";
process.env.MAILGUN_API_KEY = "x"; process.env.MAILGUN_DOMAIN = "example.mailgun.org"; process.env.RESULTS_TO = "test@example.com";
delete process.env.EMAIL_VERIFICATION; delete process.env.MAILGUN_VALIDATION; delete process.env.EXAM_SCHEDULE;
const assert = require("assert");
const schedule = require("../lib/schedule");

// Small stand-in for the encrypted Python and Android banks (8 modules x 3 MCQ + 1 free text), so full test sessions run.
const fakeBank = { MODULES: [...Array(8).keys()].map((m) => "Module " + m), BANK: [] };
for (let m = 0; m < 8; m++) {
  for (let i = 0; i < 3; i++) fakeBank.BANK.push({ m, type: "mcq", q: `Q${m}.${i}`, options: ["a", "b", "c", "d"], a: 0 });
  fakeBank.BANK.push({ m, type: "text", q: `T${m}`, keys: [["x"]], model: "x" });
}
for (const b of ["bank", "bank-android"]) { const f = require.resolve("../lib/" + b); require.cache[f] = { id: f, filename: f, loaded: true, exports: fakeBank }; }

let sent = null;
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

// Parsing and validation.
assert.match(schedule.parse("{").error, /not valid JSON/);
assert.match(schedule.parse("{}").error, /JSON array/);
assert.match(schedule.parse('[{"start":"2026-12-10 12:00","end":"2026-12-10 09:00","emails":["a@x.com"]}]').error, /after/);
assert.match(schedule.parse('[{"start":"2026-12-10","end":"2026-12-10 09:00","emails":["a@x.com"]}]').error, /slot 1: "start"/);
assert.match(schedule.parse('[{"start":"2026-12-10 09:00","end":"2026-12-10 12:00","emails":["not-an-email"]}]').error, /emails/);
assert.match(schedule.parse('[{"start":"2026-12-10 09:00","end":"2026-12-10 12:00","emails":[]}]').error, /emails/);
assert.ok(schedule.parse('[{"start":"2026-12-10 09:00","end":"2026-12-10 12:00","emails":"one@x.com"}]').slots, "a single address string is fine");

// Off when unset: everyone allowed.
assert.strictEqual(schedule.isEnabled(), false);
assert.deepStrictEqual(schedule.checkAccess("anyone@example.com"), { ok: true });

process.env.EXAM_SCHEDULE = JSON.stringify([
  { start: "2026-12-10 09:00", end: "2026-12-10 12:00", emails: ["Alice@Example.com", "bob@example.com"] },
  { start: "2026-12-11 14:00", end: "2026-12-11 17:00", emails: ["bob@example.com"] },
]);
assert.strictEqual(schedule.isEnabled(), true);
const A = (email, when) => schedule.checkAccess(email, at(when));
assert.strictEqual(A("alice@example.com", "2026-12-10 09:00").ok, true, "start is inclusive; email case ignored");
assert.deepStrictEqual(A(" ALICE@example.com ", "2026-12-10 11:59").slot, { start: at("2026-12-10 09:00"), end: at("2026-12-10 12:00") });
assert.strictEqual(A("alice@example.com", "2026-12-10 12:00").reason, "ended", "end is exclusive");
let r = A("alice@example.com", "2026-12-10 08:59");
assert.strictEqual(r.reason, "early"); assert.match(r.error, /opens on Thu 10 Dec 2026, 09:00 \(Sri Lanka time\)/);
assert.match(A("alice@example.com", "2026-12-12 09:00").error, /ended on Thu 10 Dec 2026, 12:00/);
assert.strictEqual(A("carol@example.com", "2026-12-10 10:00").reason, "not-listed");
assert.strictEqual(A("", "2026-12-10 10:00").reason, "not-listed");
// Several slots for one address: between slots it points at the next one; inside the second it's allowed.
assert.match(A("bob@example.com", "2026-12-10 13:00").error, /opens on Fri 11 Dec 2026, 14:00/);
assert.strictEqual(A("bob@example.com", "2026-12-11 15:00").slot.end, at("2026-12-11 17:00"));
assert.match(A("bob@example.com", "2026-12-11 18:00").error, /ended on Fri 11 Dec 2026, 17:00/);

(async () => {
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
  process.env.EXAM_SCHEDULE = "[{oops";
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

  console.log("Schedule tests passed.");
})().catch((e) => { console.error(e); process.exit(1); });
