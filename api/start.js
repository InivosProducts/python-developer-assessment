// POST /api/start  { verified, track, level? }          (default: email verified first via /api/verify-email + /api/verify-code)
// POST /api/start  { challenge, code, track, level? }   (also accepted: verify the code and start in one step)
// POST /api/start  { name, track, level? }              (when EMAIL_VERIFICATION=off)
//   ->  { token, paper, startedAt, deadline, graceMs, serverNow, minutes, scheduled, name, email, track, level, title }
// track is "python" (default) or "cpp"; level ("beginner" | "intermediate" | "advanced") is required for C++ only.
// The token is HMAC-signed and carries the candidate name, verified email, assessment, level, paper seed and
// server start time, so none of them can be changed by the browser. When the exam schedule is on (lib/schedule.js), the
// email must be listed and the test must start inside its time slot, and the assessment comes from the schedule
// (track and level in the request are ignored). The deadline (the slot's end, or the start time plus the assessment's
// time when there's no schedule) is signed into the token too; GRACE_MS more is allowed after it.
const crypto = require("crypto");
const { buildPaper, publicPaper, sign, normaliseChoice, durationMs, TRACKS, LEVEL_LABELS, GRACE_MS } = require("../lib/paper");
const { isEnabled, checkChallenge, checkVerified } = require("../lib/verify-email");
const schedule = require("../lib/schedule");

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST" });
  res.setHeader("Cache-Control", "no-store");
  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    let name, email = null;
    // The exam schedule is checked by email address, so it needs email verification.
    if ((await schedule.isEnabled()) && !isEnabled()) {
      console.error("EXAM SCHEDULE NEEDS EMAIL VERIFICATION: the exam schedule is on but EMAIL_VERIFICATION=off");
      return res.status(503).json({ error: "The assessment schedule is not set up correctly. Please contact the hiring team." });
    }
    if (isEnabled()) {
      const v = body.verified ? checkVerified(body.verified) : checkChallenge(body.challenge, body.code);
      if (v.error) return res.status(400).json({ error: v.error, reverify: !!body.verified });
      ({ name, email } = v);
    } else {
      name = String(body.name || "").trim().slice(0, 100);
      if (name.length < 2) return res.status(400).json({ error: "Please enter your full name." });
    }

    // Checked again here: the verified token lasts an hour, and the slot may have closed since the code was entered.
    const access = await schedule.checkAccess(email);
    if (!access.ok) {
      console.warn(`SCHEDULE DENIED step=start reason=${access.reason} email=${email}`);
      return res.status(access.reason === "config" ? 503 : 403).json({ error: access.error, reason: "schedule" });
    }
    const slot = access.slot ? { start: access.slot.start, end: access.slot.end } : undefined;

    const choice = access.slot ? { track: access.slot.track, level: access.slot.level } : normaliseChoice(body.track, body.level);
    if (!choice) {
      const t = TRACKS[body.track];
      return res.status(400).json({ error: t && t.levels ? "Please choose your level." : "Please choose an assessment." });
    }
    const { track, level } = choice;
    const seed = crypto.randomInt(100000, 1000000);
    const startedAt = Date.now();
    const deadline = slot ? slot.end : startedAt + durationMs(track, level);
    const token = sign({ typ: "test", name, email, track, level, seed, startedAt, deadline, slot });
    console.log(`TEST STARTED name="${name}" email=${email || "-"} assessment=${track}${level ? "/" + level : ""} paper=${seed} deadline=${new Date(deadline).toISOString()}${slot ? " scheduled" : ""}`);
    return res.status(200).json({
      token, startedAt, deadline, graceMs: GRACE_MS, serverNow: Date.now(), minutes: durationMs(track, level) / 60000, scheduled: !!slot,
      name, email, track, level,
      title: TRACKS[track].title, levelLabel: level ? LEVEL_LABELS[level] : null,
      paper: publicPaper(buildPaper(seed, track, level)),
    });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: "Server is not configured correctly." });
  }
};
