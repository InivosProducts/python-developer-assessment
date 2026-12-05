// POST /api/schedule  { password, action: "get" }
//   -> { source, enabled, slots, updatedAt, storage, error?, now }
// POST /api/schedule  { password, action: "save", enabled, slots, updatedAt }
//   -> the saved schedule, same shape as "get"
// The exam schedule editor on /admin.html: which email addresses can take the test, and when (Asia/Colombo).
// Slots are { label?, start: "2026-12-10 09:00", end: "2026-12-10 12:00", emails: [..] }. Saving needs Upstash
// Redis (lib/store.js); updatedAt must be the version that was loaded, or the save is refused with 409.
// See lib/schedule.js.
const { requireAdmin } = require("../lib/admin-auth");
const schedule = require("../lib/schedule");
const store = require("../lib/store");

async function view() {
  const s = await schedule.load();
  return {
    source: s.source, enabled: !!s.enabled, slots: s.slots, updatedAt: s.updatedAt || null,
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
      const r = await schedule.save({ enabled: body.enabled !== false, slots: body.slots, expectUpdatedAt: body.updatedAt || null });
      if (!r.ok) return res.status(r.status).json({ error: r.error });
      const emails = new Set(r.schedule.slots.flatMap((s) => s.emails)).size;
      console.log(`SCHEDULE SAVED enabled=${r.schedule.enabled} slots=${r.schedule.slots.length} emails=${emails} version=${r.schedule.updatedAt}`);
      return res.status(200).json(await view());
    }
    return res.status(200).json(await view());
  } catch (e) {
    console.error("SCHEDULE ADMIN ERROR", e);
    return res.status(500).json({ error: "Something went wrong on the server: " + e.message });
  }
};
