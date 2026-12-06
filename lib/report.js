// Builds the result report (email subject, plain text and HTML). Shared by /api/submit and /api/admin.
const { TRACKS, LEVEL_LABELS, GRACE_MS } = require("./paper");
const schedule = require("./schedule");
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const stripTags = (s) => String(s).replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

function fmtDuration(ms) {
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return (h ? h + "h " : "") + m + "m " + sec + "s";
}

// Result files and emails from before C++ was added have no track: they are Python.
function buildEmail({ name, email, track, level, seed, startedAt, finishedAt, switches = [], slot = null, deadline = null, auto = false, ai = null, result }) {
  const title = (TRACKS[track] || TRACKS.python).title;
  const levelLabel = level ? LEVEL_LABELS[level] || level : null;
  const duration = fmtDuration(finishedAt - startedAt);
  const tz = process.env.RESULTS_TIMEZONE || "Asia/Colombo";
  const when = (t) => new Date(t).toLocaleString("en-GB", { timeZone: tz }) + " (" + tz + ")";
  // Timing: the scheduled slot (if any), the time limit, and whether the 5-minute extension was used or the
  // submission came even later. Result files from before time limits have no deadline.
  const graceMin = GRACE_MS / 60000;
  const slotText = slot ? schedule.fmtRange(slot.start, slot.end) : null;
  const limitText = deadline ? `${when(deadline)}, plus a ${graceMin}-minute extension` : null;
  const over = deadline && finishedAt > deadline ? finishedAt - deadline : 0;
  const late = over > GRACE_MS;
  const noteText = !deadline ? null
    : late ? `LATE: submitted ${fmtDuration(over)} after the time limit, past the ${graceMin}-minute extension`
    : over ? `Used the extension: submitted ${fmtDuration(over)} after the time limit`
    : null;
  const autoText = auto ? "Submitted from the time-up prompt (the answers were locked when the time and the extension ran out)" : null;
  // How the free-text answers were marked: by AI (lib/ai-grade.js), or by the keyword check when AI is off or failed.
  const aiOk = ai && ai.status === "ok";
  const markingText = aiOk ? `Free-text answers marked by AI (${ai.model}${ai.regraded ? ", re-marked from the admin page" : ""}); keyword estimates shown for comparison`
    : ai && ai.status === "failed" ? `AI marking failed (${ai.error}); free-text scores are keyword estimates`
    : null;
  const ftScore = (d) => d.keywordPoints !== undefined ? `AI score: ${d.points}/2 (keyword estimate: ${d.keywordPoints}/2)` : `Auto-score: ${d.points}/2`;
  const subject = `${late ? "[LATE] " : ""}${title} test${levelLabel ? ` (${levelLabel})` : ""}: ${name}, ${result.total}/${result.max} (${result.percent}%) in ${duration}`;

  const modRows = Object.entries(result.byModule).map(([m, s]) => `${m}: ${s.points}/${s.max}`);
  const levelRows = Object.entries(result.byLevel || {}).map(([l, s]) => `${l}: ${s.points}/${s.max}`);
  const lvTag = (d) => (d.level ? ` (${d.level})` : "");
  // Assessment changes made during the test (the timer kept running; answers to earlier papers were discarded).
  const choiceName = (t, l) => (TRACKS[t] || TRACKS.python).title + (l ? ` (${LEVEL_LABELS[l] || l})` : "");
  const switchRows = (switches || []).map((s) => `${fmtDuration(s.at - startedAt)} into the test: ${choiceName(s.from, s.fromLevel)} → ${choiceName(s.to, s.toLevel)} (left paper ${s.fromSeed})`);
  const text = [
    `Candidate: ${name}`,
    `Email: ${email || "(not verified)"}`,
    `Assessment: ${title}`,
    ...(levelLabel ? [`Level chosen: ${levelLabel}`] : []),
    `Score: ${result.total} / ${result.max} (${result.percent}%)`,
    `Duration: ${duration}`,
    `Started: ${when(startedAt)}`,
    `Finished: ${when(finishedAt)}`,
    ...(slotText ? [`Scheduled slot: ${slotText}`] : []),
    ...(limitText ? [`Time limit: ${limitText}`] : []),
    ...(noteText ? [`Note: ${noteText}`] : []),
    ...(autoText ? [`Note: ${autoText}`] : []),
    ...(markingText ? [`Marking: ${markingText}`] : []),
    `Paper version: ${seed}`,
    ...(switchRows.length ? ["", `Assessment changed during the test (${switchRows.length}x; only the final paper is graded):`, ...switchRows.map((r) => "- " + r)] : []),
    "",
    "By module:",
    ...modRows.map((r) => "- " + r),
    ...(levelRows.length ? ["", "By question level:", ...levelRows.map((r) => "- " + r)] : []),
    "",
    aiOk ? "Free-text answers (marked by AI; please review):" : "Free-text answers (auto-scored; please review):",
    ...result.details.filter((d) => d.type === "text").flatMap((d) => [
      "",
      `Q${d.n} [${d.module}${lvTag(d)}] ${stripTags(d.question)}`,
      `Answer: ${d.answer || "(no answer)"}`,
      `${ftScore(d)}. Key points: ${d.keyPoints.map((k) => (k.hit ? "✓ " : "✗ ") + k.label).join(", ")}`,
      ...(d.aiReason ? [`AI reasoning: ${d.aiReason}`] : []),
      `Model answer: ${d.model}`,
    ]),
  ].join("\n");

  const row = (k, v) => `<tr><td style="padding:4px 12px 4px 0;color:#666">${k}</td><td style="padding:4px 0"><b>${esc(v)}</b></td></tr>`;
  const html = `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#222;max-width:720px">
<h2 style="margin:0 0 12px">${esc(title)} Assessment result</h2>
<table>${row("Candidate", name)}${row("Email", email ? email + " (verified)" : "(not verified)")}${row("Assessment", title)}${levelLabel ? row("Level chosen", levelLabel) : ""}${row("Score", `${result.total} / ${result.max} (${result.percent}%)`)}${row("Duration", duration)}${row("Started", when(startedAt))}${row("Finished", when(finishedAt))}${slotText ? row("Scheduled slot", slotText) : ""}${limitText ? row("Time limit", limitText) : ""}${[noteText, autoText].filter(Boolean).map((t) => `<tr><td style="padding:4px 12px 4px 0;color:#666">Note</td><td style="padding:4px 0;color:${late && t === noteText ? "#b3261e" : "#9a6700"}"><b>${esc(t)}</b></td></tr>`).join("")}${markingText ? `<tr><td style="padding:4px 12px 4px 0;color:#666">Marking</td><td style="padding:4px 0;color:${aiOk ? "#222" : "#9a6700"}">${esc(markingText)}</td></tr>` : ""}${row("Paper version", seed)}</table>
${switchRows.length ? `<h3 style="margin:20px 0 6px">Assessment changed during the test</h3>
<p style="margin:0 0 6px;color:#666">The timer kept running. Only the final paper is graded; answers to earlier papers were discarded.</p>
<ul style="margin:0;padding-left:18px">${switchRows.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>` : ""}
<h3 style="margin:20px 0 6px">By module</h3>
<table style="border-collapse:collapse">${Object.entries(result.byModule).map(([m, s]) => `<tr><td style="padding:3px 16px 3px 0;border-bottom:1px solid #eee">${esc(m)}</td><td style="padding:3px 0;border-bottom:1px solid #eee">${s.points} / ${s.max}</td></tr>`).join("")}</table>
${levelRows.length ? `<h3 style="margin:20px 0 6px">By question level</h3>
<table style="border-collapse:collapse">${Object.entries(result.byLevel).map(([l, s]) => `<tr><td style="padding:3px 16px 3px 0;border-bottom:1px solid #eee">${esc(l)}</td><td style="padding:3px 0;border-bottom:1px solid #eee">${s.points} / ${s.max}</td></tr>`).join("")}</table>` : ""}
<h3 style="margin:20px 0 6px">All questions</h3>
${result.details.map((d) => `<div style="border:1px solid #e5e5e5;border-radius:8px;padding:10px 12px;margin:0 0 8px">
<div style="color:#666;font-size:12px">Q${d.n} · ${esc(d.module)}${d.level ? " · " + esc(d.level) : ""} · ${d.type === "mcq" ? "Multiple choice" : "Free text"} · <b style="color:${d.points === d.max ? "#1f7a4d" : d.points > 0 ? "#9a6700" : "#b3261e"}">${d.points}/${d.max}</b></div>
<div style="margin:4px 0">${esc(stripTags(d.question))}</div>
${d.type === "mcq"
  ? `<div style="white-space:pre-wrap">Chosen: ${esc(d.chosen ?? "(no answer)")}
Correct: ${esc(d.correct)}</div>`
  : `<div style="background:#f7f7f5;padding:8px;border-radius:6px;white-space:pre-wrap">${esc(d.answer || "(no answer)")}</div>
${d.keywordPoints !== undefined ? `<div style="font-size:12px;margin-top:6px"><b>AI score ${d.points}/2</b> (keyword estimate ${d.keywordPoints}/2)${d.aiReason ? ": " + esc(d.aiReason) : ""}</div>` : ""}
<div style="font-size:12px;margin-top:4px">Key points: ${d.keyPoints.map((k) => (k.hit ? "✓ " : "✗ ") + esc(k.label)).join(", ")}</div>
<div style="font-size:12px;color:#555;margin-top:4px"><i>Model answer:</i> ${esc(d.model)}</div>`}
</div>`).join("")}
<p style="color:#888;font-size:12px">${aiOk ? "Free-text scores were given by AI against the model answer and should be checked by a marker." : "Free-text scores are automatic (keyword-based) and should be checked by a marker."}</p></div>`;
  return { subject, text, html, title, levelLabel };
}

module.exports = { buildEmail, fmtDuration, esc };
