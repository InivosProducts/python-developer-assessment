// POST /api/schedule  { password, action: "get" }
//   -> { source, enabled, entries, assessments, updatedAt, version, storage, error?, now }
// POST /api/schedule  { password, action: "save", enabled, entries, version, updatedAt }
//   -> the saved schedule, same shape as "get"
// The exam schedule editor on /admin.html: which candidates can take the test, which assessment, and when
// (Asia/Colombo). Entries are { email, name?, track, level?, start: "2026-12-10 09:00" }; the slot lasts as long as
// the assessment, so "get" adds each entry's end, minutes and assessment name. assessments lists the choices. Saving needs a Vercel
// Blob store (lib/store.js); version must be the one that was loaded, or the save is refused with 409.
// See lib/schedule.js.
const { requireAdmin } = require("../lib/admin-auth");
const schedule = require("../lib/schedule");
const store = require("../lib/store");
const { TRACKS, LEVELS, LEVEL_LABELS, durationMs } = require("../lib/paper");

// The assessments an entry can be given, with their length.
const ASSESSMENTS = Object.entries(TRACKS).flatMap(([track, t]) => (t.levels ? LEVELS : [null]).map((level) => ({
  track, level, label: t.title + (level ? ` (${LEVEL_LABELS[level]})` : ""), minutes: durationMs(track, level) / 60000,
  short: { python: "Python", cpp: "C++", android: "Android/Kotlin" }[track] + (level ? " " + LEVEL_LABELS[level] : ""),
})));

async function view(saved) {
  const s = saved || (await schedule.load({ fresh: true }));
  return {
    source: s.source, enabled: !!s.enabled, entries: schedule.describe(s.entries), assessments: ASSESSMENTS, updatedAt: s.updatedAt || null, version: s.version || null,
    storage: store.isConfigured(), timezone: schedule.TIMEZONE, now: Date.now(),
    ...(s.error ? { error: s.error } : {}),
  };
}

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST" });
  res.setHeader("Cache-Control", "no-store");
  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    if (!(await requireAdmin(body, res))) return;

    if (body.action === "save") {
      const r = await schedule.save({ enabled: body.enabled !== false, entries: body.entries, expectVersion: body.version || null, expectUpdatedAt: body.updatedAt || null });
      if (!r.ok) return res.status(r.status).json({ error: r.error });
      console.log(`SCHEDULE SAVED enabled=${r.schedule.enabled} entries=${r.schedule.entries.length}`);
      return res.status(200).json(await view(r.schedule));
    }
    return res.status(200).json(await view());
  } catch (e) {
    console.error("SCHEDULE ADMIN ERROR", e);
    return res.status(500).json({ error: "Something went wrong on the server: " + e.message });
  }
};
