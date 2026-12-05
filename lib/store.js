// Small key-value store for settings edited in the app (the exam schedule). Uses Upstash Redis over its REST API,
// so no npm packages are needed. On Vercel: Storage / Marketplace -> Upstash for Redis -> connect it to the project,
// which sets KV_REST_API_URL and KV_REST_API_TOKEN (UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN also work).
const PREFIX = "pda:";
const TIMEOUT_MS = 5000;

function conf() {
  const url = (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || "").replace(/\/+$/, "");
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || "";
  return url && token ? { url, token } : null;
}

function isConfigured() {
  return !!conf();
}

async function command(args) {
  const c = conf();
  if (!c) throw new Error("storage is not configured (set KV_REST_API_URL and KV_REST_API_TOKEN)");
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(c.url, { method: "POST", headers: { Authorization: `Bearer ${c.token}`, "Content-Type": "application/json" }, body: JSON.stringify(args), signal: ctrl.signal });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) throw new Error(`storage ${r.status}: ${j.error || "request failed"}`);
    return j.result;
  } finally {
    clearTimeout(timer);
  }
}

// Returns the parsed JSON value, or null when the key doesn't exist.
async function getJSON(key) {
  const v = await command(["GET", PREFIX + key]);
  return v == null ? null : JSON.parse(v);
}

async function setJSON(key, value) {
  await command(["SET", PREFIX + key, JSON.stringify(value)]);
}

module.exports = { isConfigured, getJSON, setJSON };
