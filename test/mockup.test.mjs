// node --test test/*.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './d1.mjs';
import { makeR2 } from './r2.mjs';
import { handleMockup, sweepMockups } from '../worker/mockup.js';
import { signLink, signKey } from '../worker/mockup-link.js';

const SECRET = 'link-secret';
const ORIGIN = 'https://harrisonkeen.tech';
const T0 = Date.parse('2026-12-11T20:00:00Z');
const H = 3600e3;
const MB = 1024 * 1024;

const pad = (head, n = 64) => { const b = new Uint8Array(n); b.set(head); return b; };
const ascii = (s) => [...s].map((c) => c.charCodeAt(0));
const BYTES = {
  jpeg: pad([0xff, 0xd8, 0xff, 0xe0]),
  png: pad([0x89, ...ascii('PNG\r\n')]),
  webp: pad([...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WEBP')]),
  heic: pad([0, 0, 0, 0x18, ...ascii('ftypheic')]),
  mov: pad([0, 0, 0, 0x14, ...ascii('ftypqt  ')]),
  mp4: pad([0, 0, 0, 0x18, ...ascii('ftypisom')]),
  pdf: pad(ascii('%PDF-1.7\n')),
  docx: pad([0x50, 0x4b, 0x03, 0x04]),
  html: pad(ascii('<!doctype html><script>')),
};

function world() {
  const sent = [];
  const env = { DB: makeD1(), MOCKUPS: makeR2(), MOCKUP_LINK_SECRET: SECRET, RESEND_API_KEY: 'k', SENDER: 'S <s@x>', OWNER_EMAIL: 'o@x' };
  const fetchFn = async (url, init) => { sent.push(JSON.parse(init.body)); return new Response('{}', { status: 200 }); };
  let now = T0;
  const call = (method, path, { body, headers = {}, json } = {}) => {
    const h = { origin: ORIGIN, 'cf-connecting-ip': '1.2.3.4', ...headers };
    let b = body;
    if (json !== undefined) { b = JSON.stringify(json); h['content-type'] = 'application/json'; }
    if (b instanceof Uint8Array && !('content-length' in h)) h['content-length'] = String(b.length);
    const init = { method, headers: h };
    if (b !== undefined) { init.body = b; if (b instanceof ReadableStream) init.duplex = 'half'; }
    return handleMockup(new Request(ORIGIN + path, init), env, { fetchFn, now });
  };
  const w = { env, sent, call, get now() { return now; }, set now(v) { now = v; } };
  w.start = async (json = {}) => (await call('POST', '/api/mockup/start', { json })).json();
  w.put = (sid, kind, name, bytes, extra) => call('PUT', `/api/mockup/file?sid=${sid}&kind=${kind}&name=${encodeURIComponent(name)}`, { body: bytes, ...extra });
  w.row = (sid) => env.DB.prepare('SELECT * FROM mockup_submissions WHERE id = ?').bind(sid).first();
  return w;
}
const token = (p = {}) => signLink(SECRET, { id: '189', u: 'vittorinotucci', src: 'comment', reel: 'R024', iat: Math.floor(T0 / 1000), ...p });

test('start with valid t → ig/username from token, needHandle false', async () => {
  const w = world();
  const r = await w.start({ t: await token() });
  assert.equal(r.needHandle, false);
  const row = await w.row(r.sid);
  assert.deepEqual([row.ig_id, row.username, row.src, row.reel, row.status], ['189', 'vittorinotucci', 'comment', 'R024', 'open']);
  assert.match(r.sid, /^[A-Za-z0-9_-]{20,}$/);
});

test('start with a DM token (no username) → ok, needHandle true', async () => {
  const w = world();
  const r = await w.start({ t: await token({ u: undefined, src: 'dm', reel: undefined }) });
  assert.equal(r.needHandle, true);
  assert.equal((await w.row(r.sid)).src, 'dm');
});

test('start with tampered/expired t and no handle → 400', async () => {
  const w = world();
  const t = await token();
  for (const bad of [t.slice(0, -2) + 'xx', await token({ iat: Math.floor(T0 / 1000) - 31 * 86400 }), 'junk', undefined]) {
    const res = await w.call('POST', '/api/mockup/start', { json: { t: bad } });
    assert.equal(res.status, 400, String(bad));
    assert.equal((await res.json()).ok, false);
  }
});

test('start with tampered t + handle → ok, needHandle true; a bad handle → 400', async () => {
  const w = world();
  const r = await w.start({ t: 'junk.junk', handle: '@jane.acts' });
  assert.equal(r.needHandle, true);
  assert.equal((await w.row(r.sid)).username, 'jane.acts');
  assert.equal((await w.row(r.sid)).ig_id, null);
  const res = await w.call('POST', '/api/mockup/start', { json: { handle: 'not a handle!' } });
  assert.equal(res.status, 400);
});

test('6th start from one IP in an hour → 429', async () => {
  const w = world();
  for (let i = 0; i < 5; i++) assert.ok((await w.start({ handle: 'a' })).sid);
  assert.equal((await w.call('POST', '/api/mockup/start', { json: { handle: 'a' } })).status, 429);
  w.now = T0 + H + 1;
  assert.ok((await w.start({ handle: 'a' })).sid);
});

test('foreign Origin → 403', async () => {
  const w = world();
  const res = await w.call('POST', '/api/mockup/start', { json: { handle: 'a' }, headers: { origin: 'https://evil.test' } });
  assert.equal(res.status, 403);
  const { sid } = await w.start({ handle: 'a' });
  assert.equal((await w.put(sid, 'photo', 'a.jpg', BYTES.jpeg, { headers: { origin: 'https://evil.test' } })).status, 403);
});

test('photo JPEG/PNG/HEIC/WebP accepted, a .jpg that is really HTML → 415', async () => {
  const w = world();
  const { sid } = await w.start({ handle: 'a' });
  for (const k of ['jpeg', 'png', 'heic', 'webp']) {
    const res = await w.put(sid, 'photo', `IMG 1.${k}`, BYTES[k]);
    assert.equal(res.status, 200, k);
  }
  assert.equal((await w.put(sid, 'photo', 'x.jpg', BYTES.html)).status, 415);
  const files = JSON.parse((await w.row(sid)).files);
  assert.deepEqual(files.map((f) => f.kind), ['photo', 'photo', 'photo', 'photo']);
  assert.equal(files[0].key, `sub/${sid}/1-IMG-1.jpeg`);
  assert.equal(w.env.MOCKUPS.store.get(files[2].key).bytes.length, 64);
  assert.equal(w.env.MOCKUPS.store.get(files[2].key).httpMetadata.contentType, 'image/heic');
  assert.equal(w.env.MOCKUPS.store.size, 4);
});

test('MOV + MP4 video accepted', async () => {
  const w = world();
  const { sid } = await w.start({ handle: 'a' });
  assert.equal((await w.put(sid, 'video', 'reel.mov', BYTES.mov)).status, 200);
  assert.equal((await w.put(sid, 'video', 'reel.mp4', BYTES.mp4)).status, 200);
  assert.equal((await w.put(sid, 'video', 'x.mp4', BYTES.jpeg)).status, 409); // 2 videos max
});

test('resume PDF + DOCX accepted', async () => {
  const w = world();
  const { sid } = await w.start({ handle: 'a' });
  assert.equal((await w.put(sid, 'resume', 'cv.pdf', BYTES.pdf)).status, 200);
  assert.equal((await w.put(sid, 'resume', 'cv.docx', BYTES.docx)).status, 200);
  const w2 = world();
  const s2 = (await w2.start({ handle: 'a' })).sid;
  assert.equal((await w2.put(s2, 'resume', 'cv.html', BYTES.html)).status, 415);
  assert.equal((await w2.put(s2, 'photo', 'cv.pdf', BYTES.pdf)).status, 415);
});

test('31 MB photo → 413 and body never read', async () => {
  const w = world();
  const { sid } = await w.start({ handle: 'a' });
  let pulled = false;
  const body = new ReadableStream({ pull(c) { pulled = true; c.enqueue(BYTES.jpeg); c.close(); } }, { highWaterMark: 0 });
  const res = await w.put(sid, 'photo', 'big.jpg', body, { headers: { 'content-length': String(31 * MB) } });
  assert.equal(res.status, 413);
  assert.equal(pulled, false);
  assert.equal((await w.put(sid, 'photo', 'x.jpg', body, { headers: {} })).status, 411); // no content-length
});

test('16th photo → 409 cap', async () => {
  const w = world();
  const { sid } = await w.start({ handle: 'a' });
  for (let i = 0; i < 15; i++) assert.equal((await w.put(sid, 'photo', `${i}.jpg`, BYTES.jpeg)).status, 200);
  const res = await w.put(sid, 'photo', '16.jpg', BYTES.jpeg);
  assert.equal(res.status, 409);
  assert.match((await res.json()).error, /15 photos/);
});

test('a short body (less than content-length) is not recorded and frees its slot', async () => {
  const w = world();
  const { sid } = await w.start({ handle: 'a' });
  const res = await w.put(sid, 'photo', 'a.jpg', BYTES.jpeg, { headers: { 'content-length': '100' } });
  assert.equal(res.status, 400);
  const row = await w.row(sid);
  assert.deepEqual([JSON.parse(row.files).length, row.photos], [0, 0]);
});

test('removing a file deletes it and frees its slot', async () => {
  const w = world();
  const { sid } = await w.start({ handle: 'a' });
  const { n } = await (await w.put(sid, 'photo', 'a.jpg', BYTES.jpeg)).json();
  const res = await w.call('DELETE', `/api/mockup/file?sid=${sid}&n=${n}`);
  assert.equal(res.status, 200);
  const row = await w.row(sid);
  assert.deepEqual([JSON.parse(row.files).length, row.photos, w.env.MOCKUPS.store.size], [0, 0, 0]);
});

test('file on a sent or 25-h-old submission → 409; unknown sid → 404', async () => {
  const w = world();
  const a = (await w.start({ handle: 'a' })).sid;
  await w.put(a, 'photo', 'a.jpg', BYTES.jpeg);
  assert.equal((await w.call('POST', '/api/mockup/finish', { json: { sid: a } })).status, 200);
  assert.equal((await w.put(a, 'photo', 'b.jpg', BYTES.jpeg)).status, 409);
  const b = (await w.start({ handle: 'a' })).sid;
  w.now = T0 + 25 * H;
  assert.equal((await w.put(b, 'photo', 'b.jpg', BYTES.jpeg)).status, 409);
  assert.equal((await w.put('nope', 'photo', 'b.jpg', BYTES.jpeg)).status, 404);
});

test('multipart: 3 parts complete → one file recorded', async () => {
  const w = world();
  const { sid } = await w.start({ handle: 'a' });
  const cr = await (await w.call('POST', `/api/mockup/mp/create?sid=${sid}&name=reel.mov&size=${3 * 64}`)).json();
  assert.ok(cr.uploadId && cr.key.startsWith(`sub/${sid}/`));
  const part = (n, bytes) => w.call('PUT', `/api/mockup/mp/part?sid=${sid}&key=${encodeURIComponent(cr.key)}&uploadId=${cr.uploadId}&n=${n}`, { body: bytes });
  const parts = [];
  for (const [n, b] of [[1, BYTES.mov], [2, pad([1])], [3, pad([2])]]) {
    const r = await part(n, b);
    assert.equal(r.status, 200);
    parts.push((await r.json()).part);
  }
  const done = await w.call('POST', '/api/mockup/mp/complete', { json: { sid, key: cr.key, uploadId: cr.uploadId, parts } });
  assert.equal(done.status, 200);
  const files = JSON.parse((await w.row(sid)).files);
  assert.deepEqual(files.map((f) => [f.kind, f.bytes]), [['video', 192]]);
  assert.equal(w.env.MOCKUPS.store.get(cr.key).bytes.length, 192);
});

test('multipart: part 1 that is not a video → 415 and the upload is aborted; other keys refused', async () => {
  const w = world();
  const { sid } = await w.start({ handle: 'a' });
  const cr = await (await w.call('POST', `/api/mockup/mp/create?sid=${sid}&name=reel.mov&size=${200 * MB}`)).json();
  const r = await w.call('PUT', `/api/mockup/mp/part?sid=${sid}&key=${encodeURIComponent(cr.key)}&uploadId=${cr.uploadId}&n=1`, { body: BYTES.html });
  assert.equal(r.status, 415);
  assert.equal(w.env.MOCKUPS.uploads.size, 0);
  assert.equal((await w.row(sid)).videos, 0);
  const other = (await w.start({ handle: 'b' })).sid;
  const r2 = await w.call('PUT', `/api/mockup/mp/part?sid=${other}&key=${encodeURIComponent(cr.key)}&uploadId=x&n=2`, { body: pad([1]) });
  assert.equal(r2.status, 403);
  assert.equal((await w.call('POST', `/api/mockup/mp/create?sid=${sid}&name=huge.mov&size=${1100 * MB}`)).status, 413);
});

test('finish with nothing → 400 with that message', async () => {
  const w = world();
  const { sid } = await w.start({ t: await token() });
  const res = await w.call('POST', '/api/mockup/finish', { json: { sid, vibe: 'moody' } });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, 'Add a photo or your reel first.');
  assert.equal((await w.call('POST', '/api/mockup/finish', { json: { sid, reel_links: 'https://vimeo.com/1' } })).status, 200);
});

test('finish needs a handle when the link carried none', async () => {
  const w = world();
  const { sid } = await w.start({ t: await token({ u: undefined, src: 'dm', reel: undefined }) });
  await w.put(sid, 'photo', 'a.jpg', BYTES.jpeg);
  const res = await w.call('POST', '/api/mockup/finish', { json: { sid } });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /Instagram handle/);
  assert.equal((await w.call('POST', '/api/mockup/finish', { json: { sid, handle: 'sam.acts' } })).status, 200);
  assert.equal((await w.row(sid)).username, 'sam.acts');
});

test('finish twice → one email', async () => {
  const w = world();
  const { sid } = await w.start({ t: await token() });
  await w.put(sid, 'photo', 'a.jpg', BYTES.jpeg);
  const [a, b] = await Promise.all([w.call('POST', '/api/mockup/finish', { json: { sid } }), w.call('POST', '/api/mockup/finish', { json: { sid } })]);
  assert.deepEqual([a.status, b.status], [200, 200]);
  assert.equal((await w.call('POST', '/api/mockup/finish', { json: { sid } })).status, 200);
  assert.equal(w.sent.length, 1);
  assert.equal((await w.row(sid)).emailed, 1);
});

test('email has files link whose k verifies', async () => {
  const w = world();
  const { sid } = await w.start({ t: await token() });
  for (let i = 0; i < 6; i++) await w.put(sid, 'photo', `${i}.jpg`, BYTES.jpeg);
  await w.put(sid, 'resume', 'cv.pdf', BYTES.pdf);
  await w.call('POST', '/api/mockup/finish', { json: { sid, vibe: 'dark & moody', reel_links: 'https://vimeo.com/1', email: 'v@x.com' } });
  const [m] = w.sent;
  assert.equal(m.subject, 'Mockup material: @vittorinotucci (6 photos, reel, resume)');
  assert.deepEqual(m.to, ['o@x']);
  assert.equal(m.reply_to, 'v@x.com');
  assert.match(m.text, /https:\/\/www\.instagram\.com\/vittorinotucci\//);
  assert.match(m.text, /comment on R024/);
  assert.match(m.text, /dark & moody/);
  assert.match(m.text, /https:\/\/vimeo\.com\/1/);
  const link = m.text.match(/https:\/\/harrisonkeen\.tech\/mockup\/files\/\S+/)[0];
  const u = new URL(link);
  assert.equal(u.pathname, `/mockup/files/${sid}`);
  assert.equal(u.searchParams.get('k'), await signKey(SECRET, `files:${sid}`));
  assert.ok(!/\$|price/i.test(m.text));
});

test('files page: right k → lists files; wrong k → 404; 91 days old → 404', async () => {
  const w = world();
  const { sid } = await w.start({ handle: 'jane' });
  await w.put(sid, 'photo', '<b>evil</b>.jpg', BYTES.jpeg);
  await w.put(sid, 'resume', 'cv.pdf', BYTES.pdf);
  const k = await signKey(SECRET, `files:${sid}`);
  const res = await w.call('GET', `/mockup/files/${sid}?k=${k}`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('cache-control'), /private, no-store/);
  assert.match(res.headers.get('x-robots-tag'), /noindex/);
  const html = await res.text();
  assert.match(html, /cv\.pdf/);
  assert.ok(!html.includes('<b>evil'));
  assert.match(html, new RegExp(`/mockup/files/${sid}/2\\?k=`));
  assert.equal((await w.call('GET', `/mockup/files/${sid}?k=${k}x`)).status, 404);
  assert.equal((await w.call('GET', `/mockup/files/${sid}`)).status, 404);
  w.now = T0 + 91 * 86400e3;
  assert.equal((await w.call('GET', `/mockup/files/${sid}?k=${k}`)).status, 404);
});

test('download sets attachment + no-store', async () => {
  const w = world();
  const { sid } = await w.start({ handle: 'jane' });
  await w.put(sid, 'resume', 'my cv.pdf', BYTES.pdf);
  const k = await signKey(SECRET, `files:${sid}`);
  const res = await w.call('GET', `/mockup/files/${sid}/1?k=${k}`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition'), /^attachment; filename="1-my-cv\.pdf"/);
  assert.match(res.headers.get('cache-control'), /private, no-store/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await res.arrayBuffer()).byteLength, 64);
  assert.equal((await w.call('GET', `/mockup/files/${sid}/1?k=bad`)).status, 404);
  assert.equal((await w.call('GET', `/mockup/files/${sid}/9?k=${k}`)).status, 404);
});

test('cron: stale open with files → emailed with "didn\'t press send"; empty stale → deleted', async () => {
  const w = world();
  const a = (await w.start({ t: await token() })).sid;
  await w.put(a, 'photo', 'a.jpg', BYTES.jpeg);
  const b = (await w.start({ handle: 'b' })).sid;
  const c = (await w.start({ handle: 'c' })).sid; // fresh: left alone
  w.now = T0 + 25 * H;
  await w.env.DB.prepare('UPDATE mockup_submissions SET created_at = ? WHERE id = ?').bind(new Date(T0 + 24.5 * H).toISOString(), c).run();
  await sweepMockups(w.env, { fetchFn: async (u, i) => { w.sent.push(JSON.parse(i.body)); return new Response('{}'); }, now: w.now });
  assert.equal(w.sent.length, 1);
  assert.match(w.sent[0].subject, /didn't press send/);
  assert.equal((await w.row(a)).status, 'sent');
  assert.equal(await w.row(b), null);
  assert.equal((await w.row(c)).status, 'open');
  await sweepMockups(w.env, { fetchFn: async () => { throw new Error('x'); }, now: w.now });
  assert.equal(w.sent.length, 1);
});

test('cron retries an unsent email; rows past 90 days are deleted', async () => {
  const w = world();
  const a = (await w.start({ handle: 'a' })).sid;
  await w.put(a, 'photo', 'a.jpg', BYTES.jpeg);
  const failing = async () => new Response('no', { status: 500 });
  assert.equal((await handleMockup(new Request(ORIGIN + '/api/mockup/finish', { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' },
    body: JSON.stringify({ sid: a }) }), w.env, { fetchFn: failing, now: w.now })).status, 200);
  assert.equal((await w.row(a)).emailed, 0);
  await sweepMockups(w.env, { fetchFn: async (u, i) => { w.sent.push(JSON.parse(i.body)); return new Response('{}'); }, now: w.now + H });
  assert.equal(w.sent.length, 1);
  assert.equal((await w.row(a)).emailed, 1);
  await sweepMockups(w.env, { fetchFn: async () => new Response('{}'), now: w.now + 91 * 86400e3 });
  assert.equal(await w.row(a), null);
});

test('unrelated paths are not handled', async () => {
  const w = world();
  assert.equal(await w.call('GET', '/websites/'), null);
  assert.equal(await w.call('GET', '/mockup/'), null);
});

test('the Worker routes /api/mockup/* and /mockup/files/* to the mockup handler, and its cron sweeps', async () => {
  const { default: worker } = await import('../worker/index.js');
  const w = world();
  let assets = 0;
  const env = { ...w.env, ASSETS: { fetch: async () => { assets++; return new Response('asset'); } } };
  const res = await worker.fetch(new Request(ORIGIN + '/api/mockup/start', { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' },
    body: JSON.stringify({ handle: 'jane' }) }), env);
  assert.equal(res.status, 200);
  assert.ok((await res.json()).sid);
  assert.equal((await worker.fetch(new Request(ORIGIN + '/mockup/files/abcdefghij?k=x'), env)).status, 404);
  assert.equal(assets, 0);
  await worker.fetch(new Request(ORIGIN + '/mockup/'), env);
  assert.equal(assets, 1);
  const waits = [];
  worker.scheduled({ scheduledTime: Date.now() + 2 * 86400e3 }, env, { waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM mockup_submissions').first()).n, 0); // empty + stale → swept
});

test('site-wide cap: uploads stop once 20 GB arrived across all submissions in 24 h', async () => {
  const w = world();
  const { sid } = await w.start({ handle: 'a' });
  await w.env.DB.prepare("INSERT INTO mockup_submissions (id, created_at, ip, username, bytes) VALUES ('x1', ?, '9.9.9.9', 'x', ?)")
    .bind(new Date(T0 - H).toISOString(), 20480 * MB - 10).run();
  const res = await w.put(sid, 'photo', 'a.jpg', BYTES.jpeg);
  assert.equal(res.status, 409);
  assert.match((await res.json()).error, /paused/);
  assert.equal((await w.row(sid)).photos, 0);
  await w.env.DB.prepare("UPDATE mockup_submissions SET created_at = ? WHERE id = 'x1'").bind(new Date(T0 - 25 * H).toISOString()).run();
  assert.equal((await w.put(sid, 'photo', 'a.jpg', BYTES.jpeg)).status, 200);
});
