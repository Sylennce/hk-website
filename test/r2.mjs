// Map-backed stand-in for an R2 bucket binding (test only): put/get/head/delete + multipart.
async function bytesOf(v) {
  if (v == null) return new Uint8Array();
  if (typeof v === 'string') return new TextEncoder().encode(v);
  if (v instanceof Uint8Array) return v;
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  const chunks = []; let n = 0;
  for await (const c of v) { chunks.push(c); n += c.length; }
  const out = new Uint8Array(n); let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}
const obj = (key, { bytes, httpMetadata = {} }) => ({
  key, size: bytes.length, httpMetadata, httpEtag: `"${key}"`,
  body: new Blob([bytes]).stream(),
  writeHttpMetadata(h) { if (httpMetadata.contentType) h.set('content-type', httpMetadata.contentType); },
});

export function makeR2() {
  const store = new Map();
  const uploads = new Map();
  let ids = 0;
  const mp = (key, uploadId) => ({
    key, uploadId,
    async uploadPart(partNumber, value) {
      const u = uploads.get(uploadId);
      if (!u) throw new Error('no such upload');
      u.parts.set(partNumber, await bytesOf(value));
      return { partNumber, etag: `e${partNumber}` };
    },
    async complete(parts) {
      const u = uploads.get(uploadId);
      const chunks = [...parts].sort((a, b) => a.partNumber - b.partNumber).map((p) => u.parts.get(p.partNumber));
      const bytes = new Uint8Array(chunks.reduce((s, c) => s + c.length, 0));
      let o = 0; for (const c of chunks) { bytes.set(c, o); o += c.length; }
      store.set(key, { bytes, httpMetadata: u.httpMetadata });
      uploads.delete(uploadId);
      return obj(key, store.get(key));
    },
    async abort() { uploads.delete(uploadId); },
  });
  return {
    store, uploads,
    async put(key, value, opts = {}) {
      const bytes = await bytesOf(value);
      store.set(key, { bytes, httpMetadata: opts.httpMetadata ?? {} });
      return { key, size: bytes.length };
    },
    async get(key) { const v = store.get(key); return v ? obj(key, v) : null; },
    async head(key) { const v = store.get(key); return v ? { ...obj(key, v), body: undefined } : null; },
    async delete(keys) { for (const k of [].concat(keys)) store.delete(k); },
    async createMultipartUpload(key, opts = {}) {
      const uploadId = `up-${++ids}`;
      uploads.set(uploadId, { key, parts: new Map(), httpMetadata: opts.httpMetadata ?? {} });
      return mp(key, uploadId);
    },
    resumeMultipartUpload: (key, uploadId) => mp(key, uploadId),
  };
}
