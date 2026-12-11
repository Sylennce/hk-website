import test from 'node:test';
import assert from 'node:assert/strict';
import { signLink, verifyLink, signKey, b64url, MOCKUP_URL } from '../worker/mockup-link.js';

// Same literal in ReelAutopilot/worker/test/mockup-link.test.js, so the two copies can't drift.
const VECTOR = 'eyJpZCI6IjE4OTIxNTM4NzE2NjgwNjgiLCJ1Ijoidml0dG9yaW5vdHVjY2kiLCJzcmMiOiJjb21tZW50IiwicmVlbCI6IlIwMjQiLCJpYXQiOjE3NjUzOTgyNjh9.8fsN2aI8q19ehKGCwo4-8xTebcJ60wTW17ojK-vN9zk';

test('round trip', async () => {
  const t = await signLink('s', { id: '189', u: 'v', src: 'comment', reel: 'R024', iat: 1000 });
  assert.deepEqual(await verifyLink('s', t, 1000 + 86400), { id: '189', u: 'v', src: 'comment', reel: 'R024', iat: 1000 });
});
test('expired after 30 days', async () => {
  const t = await signLink('s', { id: '1', src: 'dm', iat: 0 });
  assert.equal(await verifyLink('s', t, 30 * 86400 + 1), null);
});
test('tampered payload, wrong secret, junk → null', async () => {
  const t = await signLink('s', { id: '1', src: 'dm', iat: 0 });
  const [, sig] = t.split('.');
  assert.equal(await verifyLink('s', b64url(JSON.stringify({ id: '2', src: 'dm', iat: 0 })) + '.' + sig, 1), null);
  assert.equal(await verifyLink('x', t, 1), null);
  for (const junk of ['', 'a', 'a.b', '..', '%%%.%%%', null, undefined]) assert.equal(await verifyLink('s', junk, 1), null);
});
test('signKey is stable per purpose and secret', async () => {
  assert.equal(await signKey('s', 'files:a'), await signKey('s', 'files:a'));
  assert.notEqual(await signKey('s', 'files:a'), await signKey('s', 'files:b'));
  assert.notEqual(await signKey('s', 'files:a'), await signKey('x', 'files:a'));
  assert.match(await signKey('s', 'files:a'), /^[A-Za-z0-9_-]+$/);
});
test('URL', () => assert.equal(MOCKUP_URL, 'https://harrisonkeen.tech/mockup/'));
test('cross-repo vector', async () => assert.equal(await signLink('vector-secret',
  { id: '1892153871668068', u: 'vittorinotucci', src: 'comment', reel: 'R024', iat: 1765398268 }), VECTOR));
