// POST /api/submit  { token, answers, auto? }  ->  grades on the server, emails the result via Mailgun and
// returns an encrypted result file (receipt) the candidate can download. If the email never arrives,
// the hiring team can open that file at /admin.html. See lib/receipt.js.
const { buildPaper, verify, grade, normaliseChoice, durationMs, MAX_DURATION_MS, GRACE_MS } = require("../lib/paper");
const { sendWithRetry } = require("../lib/mail");
const { buildEmail, fmtDuration } = require("../lib/report");
const receipt = require("../lib/receipt");
const { applyAiGrading } = require("../lib/ai-grade");

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST" });
  res.setHeader("Cache-Control", "no-store");
  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    const t = verify(body.token);
    if (!t || t.typ !== "test" || !Number.isInteger(t.seed)) return res.status(400).json({ error: "Invalid or tampered test session." });
    const choice = normaliseChoice(t.track, t.level); // tokens from before C++ was added have no track: Python
    if (!choice) return res.status(400).json({ error: "Invalid or tampered test session." });
    const finishedAt = Date.now();
    if (finishedAt - t.startedAt > MAX_DURATION_MS) return res.status(400).json({ error: "This test session has expired." });

    // When the time and the extension run out, the page locks the answers and asks the candidate to accept submitting
    // them (auto: true). A submission after the extension is still graded so nothing is lost, but the email flags it.
    const deadline = Number.isInteger(t.deadline) ? t.deadline : t.startedAt + durationMs(choice.track, choice.level);
    // Free-text answers are re-marked by AI when AI_GRADING_API_KEY is set; otherwise (or if it fails) the
    // keyword scores stand. See lib/ai-grade.js.
    const { result, ai } = await applyAiGrading(grade(buildPaper(t.seed, choice.track, choice.level), body.answers));
    const record = { v: 1, name: t.name, email: t.email || null, track: choice.track, level: choice.level, seed: t.seed, startedAt: t.startedAt, finishedAt, switches: Array.isArray(t.switches) ? t.switches : [], deadline, auto: body.auto === true, ai, ...(t.slot ? { slot: t.slot } : {}), result };
    const sealed = receipt.seal(record);
    const msg = buildEmail(record);
    const who = `name="${t.name}" email=${t.email || "-"} assessment=${choice.track}${choice.level ? "/" + choice.level : ""} score=${result.total}/${result.max} paper=${t.seed}${t.switches && t.switches.length ? " switches=" + t.switches.length : ""}${finishedAt > deadline ? ` overtime=${Math.round((finishedAt - deadline) / 1000)}s${finishedAt > deadline + GRACE_MS ? " LATE" : ""}` : ""}${body.auto === true ? " auto" : ""} ai=${ai.status}`;
    console.log(`SUBMIT RECEIVED ${who}`);
    if (ai.status === "failed") console.warn(`AI GRADING FAILED ${who} error=${ai.error}`);

    let emailed = false;
    try {
      const id = await sendWithRetry({ ...msg, to: process.env.RESULTS_TO, replyTo: t.email || undefined });
      console.log(`RESULT EMAILED ${who} mailgun_id=${id}`);
      emailed = true;
    } catch (e) {
      // Keep the result recoverable: the full text and the encrypted result file go to the logs.
      console.error(`EMAIL FAILED ${who} attempts=${e.attempts || 1} error=${e.message}\n${msg.text}\nRESULT FILE: ${sealed}`);
    }

    const showScore = (process.env.SHOW_SCORE_TO_CANDIDATE || "true").toLowerCase() !== "false";
    return res.status(200).json({
      emailed,
      duration: fmtDuration(finishedAt - t.startedAt),
      receipt: sealed,
      ...(showScore ? { total: result.total, max: result.max, percent: result.percent } : {}),
    });
  } catch (e) {
    console.error("SUBMIT ERROR", e);
    return res.status(500).json({ error: "Could not submit the test. Please tell the test administrator." });
  }
};
