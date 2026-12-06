// Tests AI marking of free-text answers (lib/ai-grade.js) with the AI service stubbed. Needs no real secrets:
//   node scripts/ai-grade-test.js
const assert = require("assert");
process.env.TOKEN_SECRET = process.env.TOKEN_SECRET || "test-secret-for-ai-grade-0123456789";
const ai = require("../lib/ai-grade");
const { buildEmail } = require("../lib/report");

// A graded result shaped like lib/paper.js grade(): two MCQs, two free-text questions (one blank).
const result = () => ({
  total: 1.5, max: 6, percent: 25,
  byModule: { A: { points: 1, max: 3 }, B: { points: 0.5, max: 3 } },
  details: [
    { n: 1, type: "mcq", module: "A", question: "Q1", points: 1, max: 1, chosen: "x", correct: "x" },
    { n: 2, type: "text", module: "A", question: "Explain <code>with</code>.", points: 0, max: 2, answer: "It calls __exit__ even on errors, so files get closed.",
      keyPoints: [{ label: "context manager", hit: false }, { label: "cleanup", hit: false }], model: "A context manager guarantees cleanup." },
    { n: 3, type: "mcq", module: "B", question: "Q3", points: 0, max: 1, chosen: "y", correct: "x" },
    { n: 4, type: "text", module: "B", question: "Explain GIL.", points: 0.5, max: 2, answer: "", keyPoints: [{ label: "lock", hit: false }], model: "One thread runs bytecode." },
  ],
});

let calls = [];
const stub = (reply, status = 200) => async (url, opts) => {
  calls.push({ url, body: JSON.parse(opts.body), headers: opts.headers });
  return { ok: status < 400, status, text: async () => (typeof reply === "string" ? reply : JSON.stringify(reply)) };
};
const chat = (content) => ({ choices: [{ message: { content } }] });

(async () => {
  // Off without a key: result unchanged.
  delete process.env.AI_GRADING_API_KEY;
  let r = await ai.applyAiGrading(result(), { fetchImpl: stub(chat("{}")) });
  assert.strictEqual(r.ai.status, "off");
  assert.strictEqual(r.result.total, 1.5);
  assert.strictEqual(calls.length, 0);

  // Gemini by default; only the non-blank answer is sent, and never a name or email.
  process.env.AI_GRADING_API_KEY = "test-key";
  r = await ai.applyAiGrading(result(), { fetchImpl: stub(chat('```json\n{"scores":[{"id":1,"score":2,"reason":"Correct."}]}\n```')) });
  assert.strictEqual(r.ai.status, "ok");
  assert.ok(calls[0].url.includes("generativelanguage.googleapis.com"));
  assert.strictEqual(calls[0].headers.Authorization, "Bearer test-key");
  assert.strictEqual(calls[0].body.model, "gemini-flash-latest");
  const sent = calls[0].body.messages[1].content;
  assert.ok(sent.includes("It calls __exit__") && sent.includes("Explain with.") && !sent.includes("Explain GIL"));
  const d2 = r.result.details[1], d4 = r.result.details[3];
  assert.deepStrictEqual([d2.points, d2.keywordPoints, d2.aiReason], [2, 0, "Correct."]);
  assert.deepStrictEqual([d4.points, d4.keywordPoints], [0, 0.5], "blank answer scores 0 without asking");
  assert.strictEqual(r.result.total, 3); // 1 + 2 + 0 + 0
  assert.strictEqual(r.result.percent, 50);
  assert.deepStrictEqual(r.result.byModule, { A: { points: 3, max: 3 }, B: { points: 0, max: 3 } });

  // Report shows the AI score, keyword estimate, reasoning and the model.
  const rec = { name: "N", email: "n@example.com", track: "python", level: null, seed: 1, startedAt: 0, finishedAt: 60000, ai: r.ai, result: r.result };
  const msg = buildEmail(rec);
  assert.ok(msg.text.includes("AI score: 2/2 (keyword estimate: 0/2)") && msg.text.includes("AI reasoning: Correct."));
  assert.ok(msg.text.includes("Marking: Free-text answers marked by AI (gemini-flash-latest)"));
  assert.ok(msg.html.includes("AI score 2/2") && msg.subject.includes("3/6 (50%)"));

  // Re-marking a re-marked result keeps the original keyword estimate.
  const again = await ai.applyAiGrading(r.result, { fetchImpl: stub(chat('{"scores":[{"id":1,"score":1}]}')) });
  assert.deepStrictEqual([again.result.details[1].points, again.result.details[1].keywordPoints], [1, 0]);

  // Out-of-range and odd scores are clamped to 0-2 in 0.5 steps.
  assert.deepStrictEqual([ai.clampScore(5), ai.clampScore(-1), ai.clampScore("1.3"), ai.clampScore("x")], [2, 0, 1.5, null]);

  // Failures never throw: keyword scores stand.
  for (const f of [stub("quota exceeded", 429), stub(chat("not json")), stub(chat('{"scores":[]}')), async () => { throw new Error("timeout"); }]) {
    r = await ai.applyAiGrading(result(), { fetchImpl: f });
    assert.strictEqual(r.ai.status, "failed");
    assert.strictEqual(r.result.total, 1.5);
    assert.ok(buildEmail({ ...rec, ai: r.ai, result: r.result }).text.includes("AI marking failed"));
  }

  // Groq preset and a custom endpoint.
  process.env.AI_GRADING_PROVIDER = "groq"; calls = [];
  await ai.applyAiGrading(result(), { fetchImpl: stub(chat('{"scores":[{"id":1,"score":1}]}')) });
  assert.ok(calls[0].url.startsWith("https://api.groq.com/") && calls[0].body.model === "openai/gpt-oss-120b");
  process.env.AI_GRADING_URL = "https://example.com/v1/chat/completions"; process.env.AI_GRADING_MODEL = "m"; calls = [];
  await ai.applyAiGrading(result(), { fetchImpl: stub(chat('{"scores":[{"id":1,"score":1}]}')) });
  assert.ok(calls[0].url === process.env.AI_GRADING_URL && calls[0].body.model === "m");
  process.env.AI_GRADING = "off";
  assert.strictEqual(ai.enabled(), false);

  console.log("AI grading tests passed.");
})().catch((e) => { console.error(e); process.exit(1); });
