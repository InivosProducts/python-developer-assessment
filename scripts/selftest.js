// Local check: builds many papers, verifies the mix, and runs a full start -> submit cycle with Mailgun stubbed.
// The question bank is encrypted with TOKEN_SECRET, so the test needs the deployment's real secret.
if (!process.env.TOKEN_SECRET) { console.error("Set TOKEN_SECRET (the deployment's value) to run the tests: TOKEN_SECRET=... npm test"); process.exit(1); }
process.env.MAILGUN_API_KEY = "x"; process.env.MAILGUN_DOMAIN = "example.mailgun.org"; process.env.RESULTS_TO = "test@example.com";
const assert = require("assert");

// Encrypted bank: round trip, wrong secret and tampering are rejected.
{
  const bc = require("../lib/bank-crypto");
  const enc = bc.encrypt("module.exports = { x: /a+/ };", "bank-test-secret-1234567890");
  assert.ok(bc.load(bc.decrypt(enc, "bank-test-secret-1234567890")).x.test("aa"));
  assert.throws(() => bc.decrypt(enc, "another-secret-1234567890"), /wrong TOKEN_SECRET/);
  const raw = Buffer.from(enc.trim().slice(bc.PREFIX.length), "base64"); raw[raw.length - 1] ^= 1;
  assert.throws(() => bc.decrypt(bc.PREFIX + raw.toString("base64"), "bank-test-secret-1234567890"), /modified/);
  assert.throws(() => bc.decrypt(enc, "short"), /TOKEN_SECRET/);
}
const { buildPaper, publicPaper, LEVELS } = require("../lib/paper");
const { MODULES } = require("../lib/bank");
const CPP = require("../lib/bank-cpp");
const AND = require("../lib/bank-android");
let sent = null, mgValidate = null, mgSend = [], sendCalls = 0;
global.fetch = async (url, opts = {}) => {
  if (url.includes("/address/validate")) {
    const addr = new URL(url).searchParams.get("address");
    if (mgValidate === "down") return { ok: false, status: 402, text: async () => "payment required" };
    return { ok: true, json: async () => ({ address: addr, result: addr.startsWith("nobody@") ? "undeliverable" : "deliverable", did_you_mean: addr.startsWith("nobody@") ? "somebody@example.com" : undefined }) };
  }
  sendCalls++;
  const fail = mgSend.shift(); // queue of failures to simulate: a status code or "network"
  if (fail === "network") throw new Error("fetch failed");
  if (fail) return { ok: false, status: fail, text: async () => "simulated failure" };
  sent = { url, body: Object.fromEntries(new URLSearchParams(opts.body)) }; return { ok: true, text: async () => JSON.stringify({ id: "<test-id@mailgun>", message: "Queued" }) };
};

// Fake DNS so the test runs offline.
const emailCheck = require("../lib/email-check");
const err = (code) => Promise.reject(Object.assign(new Error(code), { code }));
const DNS = {
  "example.com": { mx: [{ exchange: "mx.example.com", priority: 10 }] },
  "gmail.com": { mx: [{ exchange: "gmail-smtp-in.l.google.com", priority: 5 }] },
  "a-only.org": { mx: "ENODATA", a: ["1.2.3.4"] },
  "nomail.org": { mx: [{ exchange: ".", priority: 0 }] },
  "empty.org": { mx: "ENODATA", a: "ENODATA", aaaa: "ENODATA" },
  "flaky.org": { mx: "ESERVFAIL" },
  "gmial.com": { mx: [{ exchange: "mx.gmial.com", priority: 10 }] },
};
const look = (d, k) => { const v = DNS[d] ? DNS[d][k] : "ENOTFOUND"; return Array.isArray(v) ? Promise.resolve(v) : err(v || "ENODATA"); };
emailCheck.resolver.resolveMx = (d) => look(d, "mx");
emailCheck.resolver.resolve4 = (d) => look(d, "a");
emailCheck.resolver.resolve6 = (d) => look(d, "aaaa");

for (let s = 100000; s < 101000; s++) {
  const p = buildPaper(s);
  assert.strictEqual(p.length, 20);
  assert.strictEqual(p.filter(q => q.type === "text").length, 6);
  assert.strictEqual(new Set(p.map(q => q.id)).size, 20);
  const per = {}; p.forEach(q => per[q.m] = (per[q.m] || 0) + 1);
  assert.strictEqual(Object.keys(per).length, MODULES.length);
  Object.values(per).forEach(v => assert.ok(v >= 2 && v <= 3));
  const pub = JSON.stringify(publicPaper(p));
  assert.ok(!/"a":|"keys"|"model"|"why"/.test(pub), "answers leaked to client");
}
// C++ papers: same shape as Python, plus the level mix (60% chosen level, 20% each of the others; no expert questions).
for (const level of LEVELS) {
  for (let s = 100000; s < 101000; s++) {
    const p = buildPaper(s, "cpp", level);
    assert.strictEqual(p.length, 20);
    assert.strictEqual(p.filter(q => q.type === "text").length, 6);
    assert.strictEqual(new Set(p.map(q => q.id)).size, 20);
    p.forEach(q => assert.strictEqual(CPP.BANK[q.id], CPP.BANK.find(b => b.q === q.q && b.m === q.m && b.type === q.type)));
    const per = {}; p.forEach(q => per[q.m] = (per[q.m] || 0) + 1);
    assert.strictEqual(Object.keys(per).length, CPP.MODULES.length);
    Object.values(per).forEach(v => assert.ok(v >= 2 && v <= 3));
    assert.strictEqual(new Set(p.filter(q => q.type === "text").map(q => q.m)).size, 6, "free text from 6 different modules");
    for (const lv of LEVELS) {
      const mine = lv === level;
      assert.strictEqual(p.filter(q => q.lv === lv).length, mine ? 12 : 4, `${level} paper: ${lv} count`);
      assert.strictEqual(p.filter(q => q.lv === lv && q.type === "mcq").length, mine ? 10 : 2);
      assert.strictEqual(p.filter(q => q.lv === lv && q.type === "text").length, 2);
    }
    assert.ok(!p.some(q => q.lv === "expert"), "expert questions are never used");
    const pub = JSON.stringify(publicPaper(p));
    assert.ok(!/"a":|"keys"|"model"|"why"|"lv"|"src"/.test(pub), "answers leaked to client");
  }
  assert.deepStrictEqual(buildPaper(123456, "cpp", level), buildPaper(123456, "cpp", level), "same seed, same paper");
}
// Android/Kotlin papers (mid-level, no levels): same shape as Python.
for (let s = 100000; s < 101000; s++) {
  const p = buildPaper(s, "android");
  assert.strictEqual(p.length, 20);
  assert.strictEqual(p.filter(q => q.type === "text").length, 6);
  assert.strictEqual(new Set(p.map(q => q.id)).size, 20);
  p.forEach(q => assert.strictEqual(AND.BANK[q.id].q, q.q));
  const per = {}; p.forEach(q => per[q.m] = (per[q.m] || 0) + 1);
  assert.strictEqual(Object.keys(per).length, AND.MODULES.length);
  Object.values(per).forEach(v => assert.ok(v >= 2 && v <= 3));
  assert.ok(!/"a":|"keys"|"model"|"why"|"src"/.test(JSON.stringify(publicPaper(p))), "answers leaked to client");
}
assert.deepStrictEqual(buildPaper(123456, "android", "advanced"), buildPaper(123456, "android"), "Android ignores levels");
assert.throws(() => buildPaper(1, "cpp"), /unknown assessment/);
assert.throws(() => buildPaper(1, "java"), /unknown assessment/);
const res = () => { const r = { code: 0, body: null, headers: {} }; r.status = c => (r.code = c, r); r.json = b => (r.body = b, r); r.setHeader = (k, v) => r.headers[k] = v; return r; };
(async () => {
  const start = require("../api/start"), submit = require("../api/submit"), verifyEmail = require("../api/verify-email");

  // Email verification (default): request a code, then start with it.
  const bad = res(); await verifyEmail({ method: "POST", body: { name: "Test Candidate", email: "not-an-email" } }, bad);
  assert.strictEqual(bad.code, 400);
  const v = res(); await verifyEmail({ method: "POST", body: { name: "Test Candidate", email: " Cand@Example.com " } }, v);
  assert.strictEqual(v.code, 200);
  assert.strictEqual(sent.body.to, "cand@example.com");
  const code = sent.body.subject.match(/(\d{6})$/)[1];
  assert.ok(!JSON.stringify(v.body).includes(code), "code leaked to client");
  const wrong = String((+code + 1) % 1000000).padStart(6, "0");
  const r0 = res(); await start({ method: "POST", body: { challenge: v.body.challenge, code: wrong } }, r0);
  assert.strictEqual(r0.code, 400);
  const r0b = res(); await start({ method: "POST", body: { name: "No Email" } }, r0b);
  assert.strictEqual(r0b.code, 400, "start without verification must be rejected");
  const r1 = res(); await start({ method: "POST", body: { challenge: v.body.challenge, code } }, r1);
  assert.strictEqual(r1.code, 200);
  assert.strictEqual(r1.body.email, "cand@example.com");
  assert.strictEqual(r1.body.track, "python", "Python is the default assessment");

  // Code first (/api/verify-code), then choose the assessment and level (/api/start).
  const verifyCode = require("../api/verify-code");
  const vcBad = res(); await verifyCode({ method: "POST", body: { challenge: v.body.challenge, code: wrong } }, vcBad);
  assert.strictEqual(vcBad.code, 400);
  const vc = res(); await verifyCode({ method: "POST", body: { challenge: v.body.challenge, code } }, vc);
  assert.strictEqual(vc.code, 200); assert.strictEqual(vc.body.email, "cand@example.com");
  assert.deepStrictEqual(vc.body.assessments.map(a => a.id), ["python", "cpp", "android"]);
  assert.strictEqual(vc.body.assessments[2].levels, null, "Android/Kotlin has no levels");
  assert.deepStrictEqual(vc.body.assessments[1].levels.map(l => l.id), ["beginner", "intermediate", "advanced"]);
  assert.strictEqual(vc.body.assessments[0].levels, null, "levels are for C++ only");
  const noLevel = res(); await start({ method: "POST", body: { verified: vc.body.verified, track: "cpp" } }, noLevel);
  assert.strictEqual(noLevel.code, 400); assert.match(noLevel.body.error, /level/);
  const badTrack = res(); await start({ method: "POST", body: { verified: vc.body.verified, track: "java" } }, badTrack);
  assert.strictEqual(badTrack.code, 400);
  const fakeVerified = res(); await start({ method: "POST", body: { verified: v.body.challenge, track: "python" } }, fakeVerified);
  assert.strictEqual(fakeVerified.code, 400, "a challenge is not a verified token"); assert.ok(fakeVerified.body.reverify);
  const rv = res(); await submit({ method: "POST", body: { token: vc.body.verified, answers: [] } }, rv);
  assert.strictEqual(rv.code, 400, "a verified token is not a test token");
  const py = res(); await start({ method: "POST", body: { verified: vc.body.verified, track: "python", level: "advanced" } }, py);
  assert.strictEqual(py.code, 200); assert.strictEqual(py.body.level, null, "Python ignores levels");
  const and = res(); await start({ method: "POST", body: { verified: vc.body.verified, track: "android" } }, and);
  assert.strictEqual(and.code, 200); assert.strictEqual(and.body.title, "Android/Kotlin Embedded Developer (Mid-level)"); assert.strictEqual(and.body.level, null);
  assert.ok(!/"a":|"keys"|"model"|"why"/.test(JSON.stringify(and.body.paper)));
  const andSub = res(); await submit({ method: "POST", body: { token: and.body.token, answers: and.body.paper.map(q => q.type === "mcq" ? 0 : "binder thread; jni; test") } }, andSub);
  assert.strictEqual(andSub.code, 200); assert.ok(andSub.body.emailed);
  assert.ok(sent.body.subject.startsWith("Android/Kotlin Embedded Developer (Mid-level) test: Test Candidate"), sent.body.subject);
  assert.strictEqual(require("../lib/receipt").open(andSub.body.receipt).track, "android");
  const cpp = res(); await start({ method: "POST", body: { verified: vc.body.verified, track: "cpp", level: "intermediate" } }, cpp);
  assert.strictEqual(cpp.code, 200); assert.strictEqual(cpp.body.title, "C++ Developer"); assert.strictEqual(cpp.body.levelLabel, "Intermediate");
  assert.strictEqual(cpp.body.paper.length, 20);
  assert.ok(!/"a":|"keys"|"model"|"why"|"lv"/.test(JSON.stringify(cpp.body.paper)));
  const cppSub = res(); await submit({ method: "POST", body: { token: cpp.body.token, answers: cpp.body.paper.map(q => q.type === "mcq" ? 0 : "a copy; modify; large") } }, cppSub);
  assert.strictEqual(cppSub.code, 200); assert.ok(cppSub.body.emailed);
  assert.ok(sent.body.subject.startsWith("C++ Developer test (Intermediate): Test Candidate"), sent.body.subject);
  assert.ok(sent.body.text.includes("Assessment: C++ Developer") && sent.body.text.includes("Level chosen: Intermediate"));
  assert.ok(/By question level:\n- Beginner: [\d.]+\/6\n- Intermediate: [\d.]+\/14\n- Advanced: [\d.]+\/6/.test(sent.body.text), "level breakdown");
  const cppRec = require("../lib/receipt").open(cppSub.body.receipt);
  assert.strictEqual(cppRec.track, "cpp"); assert.strictEqual(cppRec.level, "intermediate");
  // The assessment and level are signed into the token, so they can't be changed after starting.
  const [tb, tm] = cpp.body.token.split(".");
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(tb, "base64url")), level: "beginner" })).toString("base64url") + "." + tm;
  const rf2 = res(); await submit({ method: "POST", body: { token: forged, answers: [] } }, rf2);
  assert.strictEqual(rf2.code, 400);
  // Changing the assessment or level during the test: new paper, same start time, recorded for the hiring team.
  const sw = require("../api/switch");
  const swCall = async (body) => { const r = res(); await sw({ method: "POST", body }, r); return r; };
  assert.strictEqual((await swCall({ token: cpp.body.token, track: "cpp", level: "intermediate" })).code, 400, "same choice refused");
  assert.strictEqual((await swCall({ token: cpp.body.token, track: "cpp" })).code, 400, "C++ needs a level");
  assert.strictEqual((await swCall({ token: vc.body.verified, track: "python" })).code, 400, "needs a test token");
  assert.strictEqual((await swCall({ token: cpp.body.token.replace(/.$/, "x"), track: "python" })).code, 400, "tampered token refused");
  const sw1 = await swCall({ token: cpp.body.token, track: "cpp", level: "beginner" });
  assert.strictEqual(sw1.code, 200); assert.strictEqual(sw1.body.startedAt, cpp.body.startedAt, "timer not reset");
  assert.strictEqual(sw1.body.levelLabel, "Beginner"); assert.strictEqual(sw1.body.paper.length, 20);
  assert.ok(!/"a":|"keys"|"model"|"why"|"lv"/.test(JSON.stringify(sw1.body.paper)));
  const sw2 = await swCall({ token: sw1.body.token, track: "python" });
  assert.strictEqual(sw2.code, 200); assert.strictEqual(sw2.body.startedAt, cpp.body.startedAt); assert.strictEqual(sw2.body.level, null);
  assert.strictEqual(sw2.body.switches, 2);
  const swSub = res(); await submit({ method: "POST", body: { token: sw2.body.token, answers: [] } }, swSub);
  assert.strictEqual(swSub.code, 200);
  assert.ok(sent.body.subject.startsWith("Python Developer test: Test Candidate"), sent.body.subject);
  assert.ok(/Assessment changed during the test \(2x[^\n]*\n- [^\n]*C\+\+ Developer \(Intermediate\) → C\+\+ Developer \(Beginner\)[^\n]*\n- [^\n]*C\+\+ Developer \(Beginner\) → Python Developer/.test(sent.body.text), "switch history in email");
  assert.strictEqual(require("../lib/receipt").open(swSub.body.receipt).switches.length, 2);
  { const realNow = Date.now; Date.now = () => cpp.body.startedAt + 3 * 60 * 60 * 1000 + 1000;
    const exp = await swCall({ token: sw2.body.token, track: "cpp", level: "advanced" }); Date.now = realNow;
    assert.strictEqual(exp.code, 400, "expired session can't switch"); }
  { let tk = r1.body.token; for (let i = 0; i < 10; i++) { const r = await swCall({ token: tk, track: i % 2 ? "python" : "cpp", level: "beginner" }); assert.strictEqual(r.code, 200); tk = r.body.token; }
    assert.strictEqual((await swCall({ token: tk, track: "cpp", level: "advanced" })).code, 400, "switch limit"); }
  const vExp = require("../lib/verify-email");
  const realNow = Date.now; Date.now = () => realNow() + vExp.VERIFIED_TTL_MS + 1000;
  const late = res(); await start({ method: "POST", body: { verified: vc.body.verified, track: "python" } }, late);
  Date.now = realNow;
  assert.strictEqual(late.code, 400); assert.match(late.body.error, /expired/);
  // A challenge token must not be accepted as a test token.
  const rx = res(); await submit({ method: "POST", body: { token: v.body.challenge, answers: [] } }, rx);
  assert.strictEqual(rx.code, 400);

  const answers = r1.body.paper.map(q => q.type === "mcq" ? 0 : "isolate and replace external dependencies with a mock using patch");
  const r2 = res(); await submit({ method: "POST", body: { token: r1.body.token, answers } }, r2);
  assert.strictEqual(r2.code, 200); assert.ok(r2.body.emailed);
  assert.ok(sent.body.subject.startsWith("Python Developer test: "));
  assert.ok(!sent.body.text.includes("Level chosen"), "no level for Python");
  assert.ok(sent.body.subject.includes("Test Candidate"));
  assert.strictEqual(sent.body.to, "test@example.com");
  assert.ok(sent.body.text.includes("Email: cand@example.com"));
  const r3 = res(); await submit({ method: "POST", body: { token: r1.body.token.replace(/.$/, "x"), answers } }, r3);
  assert.strictEqual(r3.code, 400);

  // EMAIL_VERIFICATION=off keeps the old name-only flow.
  process.env.EMAIL_VERIFICATION = "off";
  const r4 = res(); await start({ method: "POST", body: { name: "Test Candidate" } }, r4);
  assert.strictEqual(r4.code, 200);
  const r4c = res(); await start({ method: "POST", body: { name: "Test Candidate", track: "cpp", level: "advanced" } }, r4c);
  assert.strictEqual(r4c.code, 200); assert.strictEqual(r4c.body.level, "advanced");
  const cfg = res(); await require("../api/config")({ method: "GET" }, cfg);
  assert.strictEqual(cfg.body.emailVerification, false); assert.strictEqual(cfg.body.assessments.length, 3);
  delete process.env.EMAIL_VERIFICATION;

  // Email existence checks run before any code is sent.
  const ask = async (email, extra = {}) => { sent = null; const r = res(); await verifyEmail({ method: "POST", body: { name: "Test Candidate", email, ...extra } }, r); return r; };
  let r;
  r = await ask("someone@gmial.com"); assert.strictEqual(r.code, 400); assert.strictEqual(r.body.reason, "typo"); assert.strictEqual(r.body.suggestion, "someone@gmail.com"); assert.strictEqual(sent, null, "no email for a typo");
  r = await ask("someone@gmial.com", { skipTypoCheck: true }); assert.strictEqual(r.code, 200, "candidate can keep a flagged domain if it accepts mail");
  r = await ask("someone@company.con"); assert.strictEqual(r.body.suggestion, "someone@company.com");
  r = await ask("someone@ymail.com"); assert.notStrictEqual(r.body.reason, "typo", "real providers are not typos");
  r = await ask("someone@no-such-domain-xyz.com"); assert.strictEqual(r.code, 400); assert.strictEqual(r.body.reason, "domain"); assert.strictEqual(sent, null);
  r = await ask("someone@nomail.org"); assert.strictEqual(r.code, 400); assert.strictEqual(r.body.reason, "domain");
  r = await ask("someone@empty.org"); assert.strictEqual(r.code, 400); assert.strictEqual(r.body.reason, "domain");
  r = await ask("someone@a-only.org"); assert.strictEqual(r.code, 200, "A-record fallback accepted");
  r = await ask("someone@flaky.org"); assert.strictEqual(r.code, 200, "DNS errors fail open");
  r = await ask("nobody@example.com"); assert.strictEqual(r.code, 200, "mailbox check is off by default");
  const realMx = emailCheck.resolver.resolveMx; emailCheck.resolver.resolveMx = () => err("ENOTFOUND");
  r = await ask("someone@example.com"); assert.strictEqual(r.code, 200, "broken server DNS fails open");
  emailCheck.resolver.resolveMx = realMx;
  process.env.MAILGUN_VALIDATION = "on";
  r = await ask("nobody@example.com"); assert.strictEqual(r.code, 400); assert.strictEqual(r.body.reason, "mailbox"); assert.strictEqual(r.body.suggestion, "somebody@example.com"); assert.strictEqual(sent, null);
  r = await ask("cand@example.com"); assert.strictEqual(r.code, 200);
  mgValidate = "down"; r = await ask("nobody@example.com"); assert.strictEqual(r.code, 200, "Mailgun validation outage fails open"); mgValidate = null;
  delete process.env.MAILGUN_VALIDATION;
  process.env.EMAIL_DOMAIN_CHECK = "off";
  r = await ask("someone@no-such-domain-xyz.com"); assert.strictEqual(r.code, 200, "domain check can be turned off");
  delete process.env.EMAIL_DOMAIN_CHECK;

  // Result recovery without a database: every submission returns an encrypted result file.
  const receipt = require("../lib/receipt"), admin = require("../api/admin");
  const submitFresh = async (failures = []) => {
    const v2 = res(); await verifyEmail({ method: "POST", body: { name: "Recovery Test", email: "rec@example.com" } }, v2);
    const c2 = sent.body.subject.match(/(\d{6})$/)[1];
    const s2 = res(); await start({ method: "POST", body: { challenge: v2.body.challenge, code: c2 } }, s2);
    mgSend = failures; sendCalls = 0;
    const r = res(); await submit({ method: "POST", body: { token: s2.body.token, answers } }, r); return r;
  };
  let sr = await submitFresh();
  assert.ok(sr.body.emailed && /^PDA1\./.test(sr.body.receipt));
  assert.ok(!/Recovery Test|rec@example|"correct"/.test(Buffer.from(sr.body.receipt.slice(5), "base64url").toString("latin1")), "result file must be encrypted");
  const opened = receipt.open("Some header text\n\n" + sr.body.receipt + "\n");
  assert.strictEqual(opened.name, "Recovery Test"); assert.strictEqual(opened.email, "rec@example.com"); assert.strictEqual(opened.result.details.length, 20);
  const bad1 = sr.body.receipt.slice(0, 40) + (sr.body.receipt[40] === "A" ? "B" : "A") + sr.body.receipt.slice(41);
  assert.strictEqual(receipt.open(bad1), null, "edited result file rejected");
  // Mailgun hiccups are retried; configuration errors are not.
  sr = await submitFresh([503, "network"]);
  assert.ok(sr.body.emailed, "retried after transient failures"); assert.strictEqual(sendCalls, 3);
  sr = await submitFresh([401]);
  assert.strictEqual(sr.body.emailed, false); assert.strictEqual(sendCalls, 1, "no retry on 401"); assert.ok(/^PDA1\./.test(sr.body.receipt));
  mgSend = [];
  // Admin viewer.
  const adm = async (body) => { const r = res(); await admin({ method: "POST", body }, r); return r; };
  assert.strictEqual((await adm({ password: "x", receipt: sr.body.receipt })).code, 503, "off without ADMIN_PASSWORD");
  process.env.ADMIN_PASSWORD = "correct-horse-battery";
  assert.strictEqual((await adm({ password: "wrong-password", receipt: sr.body.receipt })).code, 401);
  assert.strictEqual((await adm({ password: "correct-horse-battery", receipt: bad1 })).code, 400);
  const view = await adm({ password: "correct-horse-battery", receipt: "pasted from logs RESULT FILE: " + sr.body.receipt, action: "view" });
  assert.strictEqual(view.code, 200); assert.strictEqual(view.body.name, "Recovery Test"); assert.ok(view.body.html.includes("Recovery Test"));
  sent = null; const rs = await adm({ password: "correct-horse-battery", receipt: sr.body.receipt, action: "resend" });
  assert.strictEqual(rs.code, 200); assert.ok(sent.body.subject.startsWith("[Resent] ")); assert.strictEqual(sent.body.to, "test@example.com");
  mgSend = [401]; const rf = await adm({ password: "correct-horse-battery", receipt: sr.body.receipt, action: "resend" });
  assert.strictEqual(rf.code, 502); mgSend = [];
  process.env.TOKEN_SECRET = "a-different-secret-0987654321";
  assert.strictEqual(receipt.open(sr.body.receipt), null, "other deployments can't open it");
  process.env.TOKEN_SECRET = "local-test-secret-1234567890";
  delete process.env.ADMIN_PASSWORD;

  console.log("OK  1000 Python papers, 1000 Android/Kotlin papers and 3x1000 C++ papers (beginner/intermediate/advanced mix) valid, assessment choice signed into the token, mid-test switching keeps the start time, no answers leaked, email verification enforced, email existence checks, tamper rejected, result recovery");
  console.log("Email subject:", sent.body.subject);
})().catch(e => { console.error(e); process.exit(1); });
