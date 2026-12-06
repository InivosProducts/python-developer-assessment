// POST /api/switch  { token, track, level? }  ->  same shape as /api/start
// Lets a candidate change their assessment or level during the test. They get a new paper (answers so far
// are discarded), but the signed start time is kept, so the duration counter doesn't reset. Every switch is
// recorded in the token and shown in the result email. The deadline becomes the original start time plus the new
// assessment's time. Not allowed for scheduled tests: the hiring team set the assessment and slot.
const crypto = require("crypto");
const { buildPaper, publicPaper, sign, verify, normaliseChoice, durationMs, TRACKS, LEVEL_LABELS, MAX_DURATION_MS, GRACE_MS } = require("../lib/paper");

const MAX_SWITCHES = 10;

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST" });
  res.setHeader("Cache-Control", "no-store");
  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    const t = verify(body.token);
    if (!t || t.typ !== "test" || !Number.isInteger(t.seed) || !Number.isInteger(t.startedAt)) return res.status(400).json({ error: "Invalid or tampered test session." });
    const now = Date.now();
    if (now - t.startedAt > MAX_DURATION_MS) return res.status(400).json({ error: "This test session has expired." });
    if (t.slot) return res.status(400).json({ error: "Your assessment was set by the hiring team, so it can't be changed." });
    const from = normaliseChoice(t.track, t.level);
    if (!from) return res.status(400).json({ error: "Invalid or tampered test session." });

    const to = normaliseChoice(body.track, body.level);
    if (!to) {
      const tr = TRACKS[body.track];
      return res.status(400).json({ error: tr && tr.levels ? "Please choose your level." : "Please choose an assessment." });
    }
    if (to.track === from.track && to.level === from.level) return res.status(400).json({ error: "You're already taking that assessment. Choose a different assessment or level." });
    const switches = Array.isArray(t.switches) ? t.switches : [];
    if (switches.length >= MAX_SWITCHES) return res.status(400).json({ error: "You can't change the assessment again. Please continue with the current test." });

    const seed = crypto.randomInt(100000, 1000000);
    const history = switches.concat([{ from: from.track, fromLevel: from.level, fromSeed: t.seed, to: to.track, toLevel: to.level, at: now }]);
    const deadline = t.startedAt + durationMs(to.track, to.level);
    const token = sign({ typ: "test", name: t.name, email: t.email, track: to.track, level: to.level, seed, startedAt: t.startedAt, deadline, switches: history });
    const label = (c) => c.track + (c.level ? "/" + c.level : "");
    console.log(`TEST SWITCHED name="${t.name}" email=${t.email || "-"} from=${label(from)} to=${label(to)} paper=${seed} switches=${history.length}`);
    return res.status(200).json({
      token, startedAt: t.startedAt, deadline, graceMs: GRACE_MS, serverNow: Date.now(), minutes: durationMs(to.track, to.level) / 60000, scheduled: false,
      name: t.name, email: t.email, track: to.track, level: to.level,
      title: TRACKS[to.track].title, levelLabel: to.level ? LEVEL_LABELS[to.level] : null, switches: history.length,
      paper: publicPaper(buildPaper(seed, to.track, to.level)),
    });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: "Server is not configured correctly." });
  }
};
