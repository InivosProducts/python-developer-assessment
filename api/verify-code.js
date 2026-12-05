// POST /api/verify-code  { challenge, code }  ->  { verified, expiresAt, name, email, assessments }
// Checks the 6-digit code from /api/verify-email. On success it returns a signed "verified" token: the
// candidate then chooses an assessment (and, for C++, a level) and passes the token to /api/start.
const { isEnabled, checkChallenge, createVerified } = require("../lib/verify-email");
const { trackList } = require("../lib/paper");
const schedule = require("../lib/schedule");

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST" });
  res.setHeader("Cache-Control", "no-store");
  try {
    if (!isEnabled()) return res.status(400).json({ error: "Email verification is turned off." });
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    const v = checkChallenge(body.challenge, body.code);
    if (v.error) return res.status(400).json({ error: v.error });
    const access = await schedule.checkAccess(v.email);
    if (!access.ok) {
      console.warn(`SCHEDULE DENIED step=verify-code reason=${access.reason} email=${v.email}`);
      return res.status(access.reason === "config" ? 503 : 403).json({ error: access.error, reason: "schedule" });
    }
    const { verified, exp } = createVerified(v.name, v.email);
    return res.status(200).json({ verified, expiresAt: exp, name: v.name, email: v.email, assessments: trackList(), slotEnd: access.slot ? access.slot.end : null });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: "Server is not configured correctly." });
  }
};
