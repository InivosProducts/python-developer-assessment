// Stateless email verification (no database).
// /api/verify-email emails a 6-digit code and returns a signed "challenge" token that holds the
// name, email, expiry and an HMAC of the code. /api/verify-code checks the code against that HMAC and
// returns a signed "verified" token, which /api/start accepts once the candidate has chosen an assessment.
// The code itself never leaves the server except in the email, and the challenge can't be
// edited or reused for another address because it is signed with TOKEN_SECRET.
const crypto = require("crypto");
const { sign, verify, secret } = require("./paper");

const CODE_TTL_MS = 15 * 60 * 1000;
const VERIFIED_TTL_MS = 60 * 60 * 1000; // time to choose an assessment after entering the code
const EMAIL_RE = /^[^\s@"<>(),;:\\[\]]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;

function isEnabled() {
  return (process.env.EMAIL_VERIFICATION || "on").toLowerCase() !== "off";
}

function normaliseEmail(s) {
  const email = String(s || "").trim().toLowerCase();
  if (email.length > 254 || !EMAIL_RE.test(email)) return null;
  return email;
}

function codeMac(email, code, exp) {
  return crypto.createHmac("sha256", secret()).update(`otp|${email}|${code}|${exp}`).digest("base64url");
}

function createChallenge(name, email) {
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
  const exp = Date.now() + CODE_TTL_MS;
  const challenge = sign({ typ: "otp", name, email, exp, h: codeMac(email, code, exp) });
  return { code, challenge, exp };
}

// Returns { name, email } when the code matches, otherwise { error }.
function checkChallenge(challenge, code) {
  const c = verify(challenge);
  if (!c || c.typ !== "otp") return { error: "Your verification session is invalid. Please request a new code." };
  if (Date.now() > c.exp) return { error: "This code has expired. Please request a new one." };
  const clean = String(code || "").replace(/\D/g, "");
  if (clean.length !== 6) return { error: "Please enter the 6-digit code from the email." };
  const a = Buffer.from(codeMac(c.email, clean, c.exp)), b = Buffer.from(String(c.h));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { error: "That code is not correct. Please check the email and try again." };
  return { name: c.name, email: c.email };
}

// After a correct code: a token proving this name and email were verified, valid for VERIFIED_TTL_MS.
function createVerified(name, email) {
  const exp = Date.now() + VERIFIED_TTL_MS;
  return { verified: sign({ typ: "verified", name, email, exp }), exp };
}

// Returns { name, email } for a valid, unexpired verified token, otherwise { error }.
function checkVerified(token) {
  const v = verify(token);
  if (!v || v.typ !== "verified") return { error: "Your email verification is invalid. Please verify your email again." };
  if (Date.now() > v.exp) return { error: "Your email verification has expired. Please verify your email again.", expired: true };
  return { name: v.name, email: v.email };
}

module.exports = { isEnabled, normaliseEmail, createChallenge, checkChallenge, createVerified, checkVerified, CODE_TTL_MS, VERIFIED_TTL_MS };
