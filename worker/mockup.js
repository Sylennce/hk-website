// Free-mockup uploads (2026-12-11; spec docs/superpowers/specs/2026-12-11-mockup-uploads-design.md in Assistant/).
// The "site" auto-reply sends people to /mockup/?t=<signed link>. This file is the API behind that page and the
// private files page Harrison gets by email:
//   POST   /api/mockup/start      {t?, handle?}                → {sid, needHandle}
//   PUT    /api/mockup/file?sid&kind&name   (raw body)          → {ok, n}
//   DELETE /api/mockup/file?sid&n                               → {ok}
//   POST   /api/mockup/mp/create?sid&name&size                  → {ok, key, uploadId, n}   (videos over 95 MB)
//   PUT    /api/mockup/mp/part?sid&key&uploadId&n (≤ 50 MB)      → {ok, part}
//   POST   /api/mockup/mp/complete {sid, key, uploadId, parts}  → {ok, n}
//   POST   /api/mockup/finish {sid, handle?, reel_links?, vibe?, email?} → {ok}
//   GET    /mockup/files/<sid>?k=        → list;   GET /mockup/files/<sid>/<n>?k= → the file (attachment)
// Files go to the private bucket MOCKUPS (hk-mockups), never served from a public path. Nothing here ever mentions a price.
import { verifyLink, signKey, b64url } from './mockup-link.js';
import { sniff, TYPES } from './sniff.js';

const SITE = 'https://harrisonkeen.tech';
const MB = 1024 * 1024;
const HOUR = 3600e3;
const OPEN_MS = 24 * HOUR;
const KEEP_MS = 90 * 24 * HOUR;
const MAX_TOTAL = 2048 * MB;
const DAILY_ALL = 20480 * MB;   // all submissions together, per rolling 24 h: the page needs no link, so this caps abuse
const MAX_MP = 1024 * MB;
const PART = 50 * MB;
const MAX_PARTS = 21;
const STARTS_PER_HOUR = 5;
const KINDS = {
  photo: { col: 'photos', cap: 15, max: 30 * MB, ok: ['jpeg', 'png', 'webp', 'heic'], words: 'photos', size: '30 MB' },
  video: { col: 'videos', cap: 2, max: 95 * MB, ok: ['mp4', 'mov'], words: 'videos', size: '95 MB' },
  resume: { col: 'resumes', cap: 2, max: 20 * MB, ok: ['pdf', 'docx', 'jpeg', 'png', 'heic'], words: 'resumes', size: '20 MB' },
};
const HANDLE = /^@?([A-Za-z0-9._]{1,30})$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const err = (status, error) => json({ ok: false, error }, status);
const iso = (ms) => new Date(ms).toISOString();
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const clip = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);
export const safeName = (name) => String(name ?? '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+/, '').slice(-60) || 'file';
const handleOf = (h) => { const m = typeof h === 'string' && h.trim().match(HANDLE); return m ? m[1] : null; };
const sameText = (a, b) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
const sid = () => b64url(crypto.getRandomValues(new Uint8Array(18)));

async function readJson(request) {
  if (Number(request.headers.get('content-length') || 0) > 20000) return null;
  try { const v = await request.json(); return v && typeof v === 'object' ? v : null; } catch { return null; }
}

// The body's first bytes for sniffing, plus a stream that still yields the whole body (nothing buffered beyond them).
async function peek(body, need = 16) {
  const reader = body.getReader();
  const chunks = [];
  let got = 0;
  while (got < need) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); got += value.length;
  }
  const head = new Uint8Array(Math.min(got, need));
  let o = 0;
  for (const c of chunks) { if (o >= head.length) break; head.set(c.subarray(0, head.length - o), o); o += c.length; }
  const stream = new ReadableStream({
    start(c) { for (const ch of chunks) c.enqueue(ch); },
    async pull(c) { const { done, value } = await reader.read(); if (done) c.close(); else c.enqueue(value); },
    cancel(r) { return reader.cancel(r); },
  });
  return { head, stream };
}

// Exactly `len` bytes or an error, so a cut-off upload is never stored. In Workers the result also goes through
// FixedLengthStream, which R2 needs to accept a stream.
function exact(stream, len) {
  let n = 0;
  const guarded = stream.pipeThrough(new TransformStream({
    transform(chunk, c) { n += chunk.length; if (n > len) c.error(new Error('body longer than content-length')); else c.enqueue(chunk); },
    flush(c) { if (n !== len) c.error(new Error('body shorter than content-length')); },
  }));
  return globalThis.FixedLengthStream ? guarded.pipeThrough(new FixedLengthStream(len)) : guarded;
}

const getRow = (env, id) => env.DB.prepare('SELECT * FROM mockup_submissions WHERE id = ?').bind(id).first();
const isOpen = (row, now) => row && row.status === 'open' && Date.parse(row.created_at) > now - OPEN_MS;

// Reserve a slot (count + bytes) before any byte is stored, atomically, so parallel uploads can't pass a cap together.
async function reserve(env, id, kind, bytes, now) {
  const k = KINDS[kind];
  const r = await env.DB.prepare(`UPDATE mockup_submissions SET ${k.col} = ${k.col} + 1, bytes = bytes + ?, next_n = next_n + 1
    WHERE id = ? AND status = 'open' AND created_at > ? AND ${k.col} < ? AND bytes + ? <= ?
      AND (SELECT COALESCE(SUM(bytes), 0) FROM mockup_submissions WHERE created_at > ?) + ? <= ? RETURNING next_n`)
    .bind(bytes, id, iso(now - OPEN_MS), k.cap, bytes, MAX_TOTAL, iso(now - OPEN_MS), bytes, DAILY_ALL).first();
  if (r) return { n: r.next_n };
  const row = await getRow(env, id);
  if (!row) return { res: err(404, 'This upload has expired. Reload the page to start again.') };
  if (!isOpen(row, now)) return { res: err(409, 'This upload is closed. Reload the page to start again.') };
  if (row[k.col] >= k.cap) return { res: err(409, `That's the limit: up to ${k.cap} ${k.words}.`) };
  if (row.bytes + bytes <= MAX_TOTAL) return { res: err(409, 'Uploads are paused for today. Paste a link instead, or try again tomorrow.') };
  return { res: err(409, "That's over 2 GB in total. Send a link instead.") };
}
const release = (env, id, kind, bytes) => env.DB.prepare(`UPDATE mockup_submissions SET ${KINDS[kind].col} = ${KINDS[kind].col} - 1,
  bytes = bytes - ? WHERE id = ?`).bind(bytes, id).run();
const record = (env, id, file) => env.DB.prepare(`UPDATE mockup_submissions SET files = json_insert(files, '$[#]', json(?)) WHERE id = ?`)
  .bind(JSON.stringify(file), id).run();

async function start(request, env, now) {
  const body = (await readJson(request)) ?? {};
  const ip = request.headers.get('cf-connecting-ip') || '';
  const recent = await env.DB.prepare('SELECT COUNT(*) AS n FROM mockup_submissions WHERE ip = ? AND created_at > ?')
    .bind(ip, iso(now - HOUR)).first();
  if (recent.n >= STARTS_PER_HOUR) return err(429, 'Too many tries from here. Give it an hour.');
  const p = typeof body.t === 'string' ? await verifyLink(env.MOCKUP_LINK_SECRET, body.t, Math.floor(now / 1000)) : null;
  const handle = handleOf(body.handle);
  if (!p && !handle) return err(400, 'Add your Instagram handle.');
  const id = sid();
  const username = p?.u ?? handle;
  await env.DB.prepare(`INSERT INTO mockup_submissions (id, created_at, ip, ig_id, username, src, reel) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .bind(id, iso(now), ip, p?.id ?? null, username ?? null, p?.src ?? null, p?.reel ?? null).run();
  return json({ ok: true, sid: id, needHandle: !p?.u });
}

async function putFile(request, env, url, now) {
  const id = url.searchParams.get('sid') || '';
  const kind = url.searchParams.get('kind');
  const spec = KINDS[kind];
  if (!spec) return err(400, 'Unknown file kind.');
  const lenHeader = request.headers.get('content-length');
  if (lenHeader == null || !/^\d+$/.test(lenHeader)) return err(411, 'Missing file size.');
  const len = Number(lenHeader);
  if (len > spec.max) return err(413, `That file is too big: ${spec.words} can be up to ${spec.size}.`);
  if (len < 12 || !request.body) return err(400, "That file looks empty.");
  const slot = await reserve(env, id, kind, len, now);
  if (slot.res) return slot.res;
  const name = safeName(url.searchParams.get('name'));
  const key = `sub/${id}/${slot.n}-${name}`;
  try {
    const { head, stream } = await peek(request.body);
    const type = sniff(head);
    if (!spec.ok.includes(type)) {
      await stream.cancel().catch(() => {});
      await release(env, id, kind, len);
      return err(415, kind === 'video' ? 'That video type isn\'t supported. Use MP4 or MOV.'
        : kind === 'resume' ? 'Use a PDF, a Word file or a photo of your resume.' : 'That isn\'t a photo we can use (JPEG, PNG, HEIC or WebP).');
    }
    await env.MOCKUPS.put(key, exact(stream, len), { httpMetadata: { contentType: TYPES[type] } });
    await record(env, id, { n: slot.n, key, kind, name: url.searchParams.get('name')?.slice(0, 120) || name, type, bytes: len });
    return json({ ok: true, n: slot.n });
  } catch (e) {
    console.error('mockup upload failed', String(e));
    await env.MOCKUPS.delete(key).catch(() => {});
    await release(env, id, kind, len);
    return err(400, "That file didn't arrive in one piece. Try again.");
  }
}

async function deleteFile(env, url, now) {
  const id = url.searchParams.get('sid') || '';
  const n = Number(url.searchParams.get('n'));
  const row = await getRow(env, id);
  if (!isOpen(row, now)) return err(409, 'This upload is closed.');
  const f = JSON.parse(row.files).find((x) => x.n === n);
  if (!f) return json({ ok: true });
  const r = await env.DB.prepare(`UPDATE mockup_submissions SET files = (SELECT json_group_array(json(value)) FROM json_each(files)
    WHERE json_extract(value, '$.n') != ?) WHERE id = ? AND EXISTS (SELECT 1 FROM json_each(files) WHERE json_extract(value, '$.n') = ?)`)
    .bind(n, id, n).run();
  if (r.meta.changes) { await release(env, id, f.kind, f.bytes); await env.MOCKUPS.delete(f.key); }
  return json({ ok: true });
}

async function mpCreate(env, url, now) {
  const id = url.searchParams.get('sid') || '';
  const size = Number(url.searchParams.get('size'));
  if (!Number.isFinite(size) || size <= 0) return err(411, 'Missing file size.');
  if (size > MAX_MP) return err(413, 'That video is over 1 GB. Send a link to it instead.');
  const slot = await reserve(env, id, 'video', size, now);
  if (slot.res) return slot.res;
  const rawName = url.searchParams.get('name') || '';
  const key = `sub/${id}/${slot.n}-${safeName(rawName)}`;
  const up = await env.MOCKUPS.createMultipartUpload(key, { httpMetadata: { contentType: /\.mov$/i.test(rawName) ? TYPES.mov : TYPES.mp4 } });
  await env.DB.prepare('INSERT INTO mockup_uploads (upload_id, sid, key, n, name, size) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(up.uploadId, id, key, slot.n, rawName.slice(0, 120) || 'video', size).run();
  return json({ ok: true, key, uploadId: up.uploadId, n: slot.n });
}

async function mpUpload(env, id, key, uploadId) {
  if (!key.startsWith(`sub/${id}/`)) return null;
  return env.DB.prepare('SELECT * FROM mockup_uploads WHERE upload_id = ? AND sid = ? AND key = ?').bind(uploadId, id, key).first();
}
async function mpAbort(env, up) {
  await env.MOCKUPS.resumeMultipartUpload(up.key, up.upload_id).abort().catch(() => {});
  await env.DB.prepare('DELETE FROM mockup_uploads WHERE upload_id = ?').bind(up.upload_id).run();
  await release(env, up.sid, 'video', up.size);
}

async function mpPart(request, env, url, now) {
  const id = url.searchParams.get('sid') || '';
  const up = await mpUpload(env, id, url.searchParams.get('key') || '', url.searchParams.get('uploadId') || '');
  if (!up) return err(403, 'Unknown upload.');
  if (!isOpen(await getRow(env, id), now)) return err(409, 'This upload is closed. Reload the page to start again.');
  const n = Number(url.searchParams.get('n'));
  if (!Number.isInteger(n) || n < 1 || n > MAX_PARTS) return err(400, 'Bad part number.');
  const lenHeader = request.headers.get('content-length');
  if (lenHeader == null || !/^\d+$/.test(lenHeader)) return err(411, 'Missing part size.');
  const len = Number(lenHeader);
  if (len > PART) return err(413, 'Part too big.');
  if (!request.body || len === 0) return err(400, 'Empty part.');
  try {
    let stream = request.body;
    if (n === 1) {
      const p = await peek(request.body);
      if (!KINDS.video.ok.includes(sniff(p.head))) {
        await p.stream.cancel().catch(() => {});
        await mpAbort(env, up);
        return err(415, "That video type isn't supported. Use MP4 or MOV.");
      }
      stream = p.stream;
    }
    const part = await env.MOCKUPS.resumeMultipartUpload(up.key, up.upload_id).uploadPart(n, exact(stream, len));
    return json({ ok: true, part: { partNumber: part.partNumber, etag: part.etag } });
  } catch (e) {
    console.error('mockup part failed', String(e));
    return err(400, "That part didn't arrive in one piece. Try again.");
  }
}

async function mpComplete(request, env, now) {
  const b = (await readJson(request)) ?? {};
  const up = await mpUpload(env, String(b.sid ?? ''), String(b.key ?? ''), String(b.uploadId ?? ''));
  if (!up) return err(403, 'Unknown upload.');
  if (!isOpen(await getRow(env, up.sid), now)) return err(409, 'This upload is closed. Reload the page to start again.');
  const parts = Array.isArray(b.parts) ? b.parts.filter((p) => Number.isInteger(p?.partNumber) && typeof p?.etag === 'string') : [];
  if (!parts.length) return err(400, 'No parts.');
  try {
    const obj = await env.MOCKUPS.resumeMultipartUpload(up.key, up.upload_id).complete(parts);
    await env.DB.prepare('DELETE FROM mockup_uploads WHERE upload_id = ?').bind(up.upload_id).run();
    await env.DB.prepare('UPDATE mockup_submissions SET bytes = bytes - ? + ? WHERE id = ?').bind(up.size, obj.size, up.sid).run();
    const type = /\.mov$/i.test(up.name) ? 'mov' : 'mp4';
    await record(env, up.sid, { n: up.n, key: up.key, kind: 'video', name: up.name, type, bytes: obj.size });
    return json({ ok: true, n: up.n });
  } catch (e) {
    console.error('mockup complete failed', String(e));
    await mpAbort(env, up);
    return err(400, "That video didn't arrive in one piece. Try again.");
  }
}

const filesLink = async (env, id) => `${SITE}/mockup/files/${id}?k=${await signKey(env.MOCKUP_LINK_SECRET, `files:${id}`)}`;

function counts(row) {
  const out = [];
  if (row.photos) out.push(`${row.photos} photo${row.photos === 1 ? '' : 's'}`);
  if (row.videos || row.reel_links) out.push('reel');
  if (row.resumes) out.push('resume');
  return out.join(', ') || 'nothing attached';
}

async function emailHim(env, row, fetchFn) {
  const who = row.username ? `@${row.username}` : row.ig_id ? `Instagram user ${row.ig_id}` : 'someone';
  const via = row.src === 'comment' ? `comment${row.reel ? ` on ${row.reel}` : ''}` : row.src === 'dm' ? 'DM' : 'the upload page without a link';
  const files = JSON.parse(row.files);
  const link = await filesLink(env, row.id);
  const lines = [
    `${who} sent material for a free website mockup.`,
    row.unpressed ? "(They didn't press send. This is whatever arrived in 24 hours.)" : null, '',
    row.username ? `Profile: https://www.instagram.com/${row.username}/` : null,
    `Came in via: ${via}`,
    row.vibe ? `Vibe: ${row.vibe}` : null,
    row.reel_links ? `Reel links:\n${row.reel_links}` : null,
    row.email ? `Email: ${row.email}` : null, '',
    `Files (${files.length}): ${link}`,
    ...files.map((f) => `  ${f.n}. ${f.kind}: ${f.name} (${(f.bytes / MB).toFixed(1)} MB)`), '',
    `Download all: hk-website/bin/pull-mockup.sh '${link}' <folder>`,
    'The files and this link expire after 90 days.',
  ].filter((l) => l !== null);
  const subject = `Mockup material: ${who} (${counts(row)})${row.unpressed ? " (they didn't press send)" : ''}`;
  try {
    const res = await fetchFn('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: env.SENDER, to: [env.OWNER_EMAIL], subject, text: lines.join('\n'),
        ...(row.email && EMAIL.test(row.email) ? { reply_to: row.email } : {}) }),
    });
    if (!res.ok) console.error('mockup email failed', res.status);
    return res.ok;
  } catch (e) { console.error('mockup email threw', String(e)); return false; }
}

async function mailRow(env, id, fetchFn) {
  await env.DB.prepare('UPDATE mockup_submissions SET email_attempts = email_attempts + 1 WHERE id = ?').bind(id).run();
  if (await emailHim(env, await getRow(env, id), fetchFn)) {
    await env.DB.prepare('UPDATE mockup_submissions SET emailed = 1 WHERE id = ?').bind(id).run();
  }
}

async function finish(request, env, fetchFn, now) {
  const b = (await readJson(request)) ?? {};
  const row = await getRow(env, String(b.sid ?? ''));
  if (!row) return err(404, 'This upload has expired. Reload the page to start again.');
  if (row.status === 'sent') return json({ ok: true });
  const reelLinks = clip(b.reel_links, 2000);
  if (!row.photos && !row.videos && !reelLinks) return err(400, 'Add a photo or your reel first.');
  const username = row.username ?? handleOf(b.handle);
  if (!username) return err(400, 'Add your Instagram handle.');
  const pending = await env.DB.prepare('SELECT COUNT(*) AS n FROM mockup_uploads WHERE sid = ?').bind(row.id).first();
  if (pending.n) return err(409, 'A video is still uploading. Give it a moment.');
  const r = await env.DB.prepare(`UPDATE mockup_submissions SET status = 'sent', sent_at = ?, username = ?, reel_links = ?, vibe = ?, email = ?
    WHERE id = ? AND status = 'open'`).bind(iso(now), username, reelLinks, clip(b.vibe, 1000), clip(b.email, 200), row.id).run();
  if (r.meta.changes) await mailRow(env, row.id, fetchFn);
  return json({ ok: true });
}

async function filesRoute(env, url, now) {
  const m = url.pathname.match(/^\/mockup\/files\/([A-Za-z0-9_-]{8,64})(?:\/(\d{1,4}))?\/?$/);
  if (!m || !env.MOCKUP_LINK_SECRET) return null;
  const notFound = () => new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });
  const k = url.searchParams.get('k') || '';
  if (!sameText(k, await signKey(env.MOCKUP_LINK_SECRET, `files:${m[1]}`))) return notFound();
  const row = await getRow(env, m[1]);
  if (!row || Date.parse(row.created_at) <= now - KEEP_MS) return notFound();
  const files = JSON.parse(row.files);
  const priv = { 'cache-control': 'private, no-store', 'x-robots-tag': 'noindex, nofollow', 'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff' };
  if (m[2]) {
    const f = files.find((x) => x.n === Number(m[2]));
    const obj = f && await env.MOCKUPS.get(f.key);
    if (!obj) return notFound();
    const view = url.searchParams.get('view') === '1' && ['jpeg', 'png', 'webp'].includes(f.type);
    return new Response(obj.body, { headers: { ...priv,
      'content-type': view ? TYPES[f.type] : 'application/octet-stream',
      'content-disposition': `${view ? 'inline' : 'attachment'}; filename="${f.key.split('/').pop()}"`,
      'content-security-policy': "default-src 'none'; sandbox",
      ...(obj.size != null ? { 'content-length': String(obj.size) } : {}) } });
  }
  const who = row.username ? `@${row.username}` : row.ig_id ? `Instagram user ${row.ig_id}` : 'someone';
  const item = (f) => {
    const href = `/mockup/files/${row.id}/${f.n}?k=${encodeURIComponent(k)}`;
    const thumb = ['jpeg', 'png', 'webp'].includes(f.type) ? `<img src="${href}&amp;view=1" alt="" loading="lazy">` : `<span class="t">${esc(f.type)}</span>`;
    return `<li>${thumb}<div><b>${esc(f.name)}</b><small>${esc(f.kind)} · ${(f.bytes / MB).toFixed(1)} MB</small></div><a href="${href}" download>Download</a></li>`;
  };
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>Mockup material: ${esc(who)}</title><style>
body{font:15px/1.5 system-ui,sans-serif;margin:0;padding:24px;background:#0f0e0c;color:#efe9dd;max-width:720px;margin:auto}
h1{font-size:22px;margin:0 0 4px}p{margin:0 0 20px;color:#a69d8c}ul{list-style:none;padding:0;margin:0}
li{display:flex;gap:14px;align-items:center;padding:10px 0;border-bottom:1px solid #2a2722}
img,.t{width:64px;height:64px;object-fit:cover;border-radius:6px;background:#1f1d19;flex:none;display:grid;place-items:center;font-size:12px;color:#a69d8c}
li div{flex:1;min-width:0}b{display:block;overflow-wrap:anywhere;font-weight:600}small{color:#a69d8c}
a{color:#0f0e0c;background:#d9b46a;padding:8px 14px;border-radius:999px;text-decoration:none;font-weight:600}</style></head><body>
<h1>${esc(who)}</h1><p>${esc([row.src ? `via ${row.src}${row.reel ? ` on ${row.reel}` : ''}` : null, row.vibe ? `vibe: ${row.vibe}` : null].filter(Boolean).join(' · ') || 'Mockup material')}
${row.reel_links ? `<br>Reel: ${esc(row.reel_links)}` : ''}${row.email ? `<br>Email: ${esc(row.email)}` : ''}</p>
<ul>${files.map(item).join('') || '<li>No files.</li>'}</ul></body></html>`;
  return new Response(html, { headers: { ...priv, 'content-type': 'text/html; charset=utf-8',
    'content-security-policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'" } });
}

export async function handleMockup(request, env, { fetchFn = fetch, now = Date.now() } = {}) {
  const url = new URL(request.url);
  const p = url.pathname;
  if (p.startsWith('/mockup/files/')) return request.method === 'GET' || request.method === 'HEAD' ? filesRoute(env, url, now) : null;
  if (!p.startsWith('/api/mockup/')) return null;
  const origin = request.headers.get('origin');
  if (origin && new URL(origin).host !== url.host) return err(403, 'origin');
  if (!env.MOCKUP_LINK_SECRET || !env.MOCKUPS) return err(503, 'Uploads are not available right now.');
  const route = `${request.method} ${p}`;
  if (route === 'POST /api/mockup/start') return start(request, env, now);
  if (route === 'PUT /api/mockup/file') return putFile(request, env, url, now);
  if (route === 'DELETE /api/mockup/file') return deleteFile(env, url, now);
  if (route === 'POST /api/mockup/mp/create') return mpCreate(env, url, now);
  if (route === 'PUT /api/mockup/mp/part') return mpPart(request, env, url, now);
  if (route === 'POST /api/mockup/mp/complete') return mpComplete(request, env, now);
  if (route === 'POST /api/mockup/finish') return finish(request, env, fetchFn, now);
  return err(404, 'not found');
}

// Daily: finish what was left open for a day (email "they didn't press send"), drop empty ones, retry unsent
// emails, and delete rows past 90 days (R2's lifecycle rule deletes the files; this deletes them too).
export async function sweepMockups(env, { fetchFn = fetch, now = Date.now() } = {}) {
  const db = env.DB;
  const stale = (await db.prepare(`SELECT * FROM mockup_submissions WHERE status = 'open' AND created_at <= ? LIMIT 25`)
    .bind(iso(now - OPEN_MS)).all()).results;
  for (const row of stale) {
    if (row.photos || row.videos || row.resumes || row.reel_links) {
      const r = await db.prepare(`UPDATE mockup_submissions SET status = 'sent', sent_at = ?, unpressed = 1 WHERE id = ? AND status = 'open'`)
        .bind(iso(now), row.id).run();
      if (r.meta.changes) await mailRow(env, row.id, fetchFn);
    } else {
      await db.prepare(`DELETE FROM mockup_submissions WHERE id = ? AND status = 'open'`).bind(row.id).run();
    }
  }
  const unmailed = (await db.prepare(`SELECT id FROM mockup_submissions WHERE status = 'sent' AND emailed = 0 AND email_attempts < 5
    AND created_at > ? LIMIT 10`).bind(iso(now - KEEP_MS)).all()).results;
  for (const { id } of unmailed) await mailRow(env, id, fetchFn);
  const old = (await db.prepare('SELECT id, files FROM mockup_submissions WHERE created_at <= ? LIMIT 25').bind(iso(now - KEEP_MS)).all()).results;
  for (const row of old) {
    const keys = JSON.parse(row.files).map((f) => f.key);
    if (keys.length) await env.MOCKUPS.delete(keys).catch(() => {});
    await db.prepare('DELETE FROM mockup_submissions WHERE id = ?').bind(row.id).run();
    await db.prepare('DELETE FROM mockup_uploads WHERE sid = ?').bind(row.id).run();
  }
  return { finished: stale.length, retried: unmailed.length, deleted: old.length };
}
