// Builds the result report (email subject, plain text and HTML). Shared by /api/submit and /api/admin.
const { TRACKS, LEVEL_LABELS } = require("./paper");
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const stripTags = (s) => String(s).replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

function fmtDuration(ms) {
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return (h ? h + "h " : "") + m + "m " + sec + "s";
}

// Result files and emails from before C++ was added have no track: they are Python.
function buildEmail({ name, email, track, level, seed, startedAt, finishedAt, result }) {
  const title = (TRACKS[track] || TRACKS.python).title;
  const levelLabel = level ? LEVEL_LABELS[level] || level : null;
  const duration = fmtDuration(finishedAt - startedAt);
  const tz = process.env.RESULTS_TIMEZONE || "Asia/Colombo";
  const when = (t) => new Date(t).toLocaleString("en-GB", { timeZone: tz }) + " (" + tz + ")";
  const subject = `${title} test${levelLabel ? ` (${levelLabel})` : ""}: ${name}, ${result.total}/${result.max} (${result.percent}%) in ${duration}`;

  const modRows = Object.entries(result.byModule).map(([m, s]) => `${m}: ${s.points}/${s.max}`);
  const levelRows = Object.entries(result.byLevel || {}).map(([l, s]) => `${l}: ${s.points}/${s.max}`);
  const lvTag = (d) => (d.level ? ` (${d.level})` : "");
  const text = [
    `Candidate: ${name}`,
    `Email: ${email || "(not verified)"}`,
    `Assessment: ${title}`,
    ...(levelLabel ? [`Level chosen: ${levelLabel}`] : []),
    `Score: ${result.total} / ${result.max} (${result.percent}%)`,
    `Duration: ${duration}`,
    `Started: ${when(startedAt)}`,
    `Finished: ${when(finishedAt)}`,
    `Paper version: ${seed}`,
    "",
    "By module:",
    ...modRows.map((r) => "- " + r),
    ...(levelRows.length ? ["", "By question level:", ...levelRows.map((r) => "- " + r)] : []),
    "",
    "Free-text answers (auto-scored; please review):",
    ...result.details.filter((d) => d.type === "text").flatMap((d) => [
      "",
      `Q${d.n} [${d.module}${lvTag(d)}] ${stripTags(d.question)}`,
      `Answer: ${d.answer || "(no answer)"}`,
      `Auto-score: ${d.points}/2. Key points: ${d.keyPoints.map((k) => (k.hit ? "✓ " : "✗ ") + k.label).join(", ")}`,
      `Model answer: ${d.model}`,
    ]),
  ].join("\n");

  const row = (k, v) => `<tr><td style="padding:4px 12px 4px 0;color:#666">${k}</td><td style="padding:4px 0"><b>${esc(v)}</b></td></tr>`;
  const html = `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#222;max-width:720px">
<h2 style="margin:0 0 12px">${esc(title)} Assessment result</h2>
<table>${row("Candidate", name)}${row("Email", email ? email + " (verified)" : "(not verified)")}${row("Assessment", title)}${levelLabel ? row("Level chosen", levelLabel) : ""}${row("Score", `${result.total} / ${result.max} (${result.percent}%)`)}${row("Duration", duration)}${row("Started", when(startedAt))}${row("Finished", when(finishedAt))}${row("Paper version", seed)}</table>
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
<div style="font-size:12px;margin-top:4px">Key points: ${d.keyPoints.map((k) => (k.hit ? "✓ " : "✗ ") + esc(k.label)).join(", ")}</div>
<div style="font-size:12px;color:#555;margin-top:4px"><i>Model answer:</i> ${esc(d.model)}</div>`}
</div>`).join("")}
<p style="color:#888;font-size:12px">Free-text scores are automatic (keyword-based) and should be checked by a marker.</p></div>`;
  return { subject, text, html, title, levelLabel };
}

module.exports = { buildEmail, fmtDuration, esc };
