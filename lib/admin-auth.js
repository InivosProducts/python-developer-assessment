// Admin password check shared by /api/admin (result files) and /api/schedule (exam schedule).
// The admin endpoints are turned off unless ADMIN_PASSWORD is set (at least 8 characters).
const crypto = require("crypto");

const digest = (s) => crypto.createHash("sha256").update(String(s)).digest();

// Sends the error response and returns false when the request isn't allowed; returns true otherwise.
async function requireAdmin(body, res) {
  const expected = process.env.ADMIN_PASSWORD || "";
  if (expected.length < 8) {
    res.status(503).json({ error: "The admin page is turned off. Set ADMIN_PASSWORD (8+ characters) in Vercel and redeploy." });
    return false;
  }
  if (!crypto.timingSafeEqual(digest((body && body.password) || ""), digest(expected))) {
    console.warn("ADMIN LOGIN FAILED");
    await new Promise((r) => setTimeout(r, 1000)); // slows down password guessing
    res.status(401).json({ error: "Wrong password." });
    return false;
  }
  return true;
}

module.exports = { requireAdmin };
