// Storage for settings edited in the app (the exam schedule), in Vercel Blob.
// Each setting is a small JSON file saved as a *private* blob, so it can't be fetched by URL without the store's
// token. On Vercel: Storage -> Create -> Blob, then connect the store to the project; that sets
// BLOB_READ_WRITE_TOKEN. Available on the free Hobby plan.
//
// Reads skip the CDN cache (useCache: false), so they always see the latest save. Writes are conditional on the
// blob's ETag, so two people saving at once can't silently overwrite each other.
// Loaded on first use, so deployments without a Blob store never load the SDK.
const sdk = () => require("@vercel/blob");

const PREFIX = "settings/";

class ConflictError extends Error {}

function isConfigured() {
  return !!(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID);
}

// Returns { value, etag } or null when the setting has never been saved.
// The ETag comes from head() (the Blob API), the same source put() checks ifMatch against. The ETag on the
// download response can differ in form (for example a weak W/"..." tag from a compressed response), and using
// it made every save fail with a conflict although nobody else had saved. head() runs before the download, so
// if a save lands in between, the ETag is the older one and the next save is refused, never silently lost.
async function read(key) {
  const pathname = PREFIX + key + ".json";
  let etag;
  try { etag = (await sdk().head(pathname)).etag; } catch (e) {
    if (e instanceof sdk().BlobNotFoundError) return null;
    throw e;
  }
  const r = await sdk().get(pathname, { access: "private", useCache: false });
  if (!r || r.statusCode !== 200) return null;
  const text = await new Response(r.stream).text();
  return { value: JSON.parse(text), etag };
}

// Saves a setting. `etag` is the version that was read (null if it didn't exist then). Throws ConflictError if
// it has changed since. Returns the new etag.
async function write(key, value, etag) {
  const pathname = PREFIX + key + ".json";
  const opts = { access: "private", contentType: "application/json", addRandomSuffix: false, cacheControlMaxAge: 60 };
  try {
    const r = await sdk().put(pathname, JSON.stringify(value), etag ? { ...opts, ifMatch: etag } : { ...opts, allowOverwrite: false });
    return r.etag;
  } catch (e) {
    if (e instanceof sdk().BlobPreconditionFailedError) throw new ConflictError("changed since it was read");
    // Creating it failed: if someone else created it in the meantime, that's a conflict too.
    if (!etag && (await read(key).catch(() => null))) throw new ConflictError("created since it was read");
    throw e;
  }
}

module.exports = { isConfigured, read, write, ConflictError };
