// POST /api/admin  { password, receipt, action: "view" | "resend" | "regrade" }
// Opens a candidate's encrypted result file for the hiring team (used by /admin.html).
//   view   -> { name, email, assessment, level, total, max, percent, submittedAt, subject, html }
//   resend -> emails the result to RESULTS_TO again and returns { sent: true, id }
//   regrade -> re-marks the free-text answers with AI (lib/ai-grade.js) and returns the view plus a new result file
//              ({ ..., receipt }) holding the new scores; the original file is unchanged
// Turned off unless the ADMIN_PASSWORD environment variable is set (at least 8 characters).
const { requireAdmin } = require("../lib/admin-auth");
const receipt = require("../lib/receipt");
const { buildEmail } = require("../lib/report");
const { sendWithRetry } = require("../lib/mail");
const ai = require("../lib/ai-grade");

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST" });
  res.setHeader("Cache-Control", "no-store");
  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    if (!(await requireAdmin(body, res))) return;

    let r = receipt.open(body.receipt);
    if (!r) return res.status(400).json({ error: "This isn't a valid result file. It may be incomplete, edited, or from a deployment with a different TOKEN_SECRET." });
    let sealed;
    if (body.action === "regrade") {
      if (!ai.enabled()) return res.status(400).json({ error: "AI marking is off. Set AI_GRADING_API_KEY in Vercel and redeploy." });
      const before = r.result.total;
      const { result, ai: status } = await ai.applyAiGrading(r.result);
      if (status.status !== "ok") {
        console.warn(`ADMIN REGRADE FAILED name="${r.name}" paper=${r.seed} error=${status.error}`);
        return res.status(502).json({ error: "AI marking failed: " + (status.error || "no free-text answers") });
      }
      r = { ...r, result, ai: { ...status, regraded: true, regradedAt: Date.now() } };
      sealed = receipt.seal(r);
      console.log(`ADMIN REGRADE name="${r.name}" email=${r.email || "-"} paper=${r.seed} score=${before}->${result.total}/${result.max}`);
    }
    const msg = buildEmail(r);
    const who = `name="${r.name}" email=${r.email || "-"} assessment=${r.track || "python"}${r.level ? "/" + r.level : ""} score=${r.result.total}/${r.result.max} paper=${r.seed}${r.switches && r.switches.length ? " switches=" + r.switches.length : ""}`;

    if (body.action === "resend") {
      const id = await sendWithRetry({ ...msg, subject: "[Resent] " + msg.subject, to: process.env.RESULTS_TO, replyTo: r.email || undefined })
        .catch((e) => { console.error(`ADMIN RESEND FAILED ${who} error=${e.message}`); throw Object.assign(e, { userMessage: "Mailgun rejected the email: " + e.message }); });
      console.log(`ADMIN RESEND ${who} mailgun_id=${id}`);
      return res.status(200).json({ sent: true, id });
    }

    if (!sealed) console.log(`ADMIN VIEW ${who}`);
    return res.status(200).json({
      name: r.name, email: r.email, assessment: msg.title, level: msg.levelLabel, total: r.result.total, max: r.result.max, percent: r.result.percent,
      startedAt: r.startedAt, submittedAt: r.finishedAt, subject: msg.subject, html: msg.html,
      aiAvailable: ai.enabled(), aiMarked: !!(r.ai && r.ai.status === "ok"), ...(sealed ? { receipt: sealed } : {}),
    });
  } catch (e) {
    if (e.userMessage) return res.status(502).json({ error: e.userMessage });
    console.error("ADMIN ERROR", e);
    return res.status(500).json({ error: "Something went wrong on the server." });
  }
};
