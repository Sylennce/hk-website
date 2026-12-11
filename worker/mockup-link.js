// Signed upload links for the free-mockup flow. BYTE-IDENTICAL COPY in hk-website/worker/mockup-link.js:
// Reel Autopilot signs the link it sends; harrisonkeen.tech verifies it. They share only MOCKUP_LINK_SECRET.
// Token = b64url(JSON payload) + '.' + b64url(HMAC-SHA256(payload part)). Payload keys, in order: id, u?, src, reel?, iat.
export const MOCKUP_URL = 'https://harrisonkeen.tech/mockup/';
const enc = new TextEncoder();

export function b64url(input) {
  const bytes = typeof input === 'string' ? enc.encode(input) : new Uint8Array(input);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function unb64url(s) {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error('bad b64url');
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
const key = (secret) => crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
const mac = async (secret, msg) => new Uint8Array(await crypto.subtle.sign('HMAC', await key(secret), enc.encode(msg)));

export async function signLink(secret, { id, u, src, reel, iat }) {
  const p = { id: String(id) };
  if (u) p.u = String(u);
  p.src = src;
  if (reel) p.reel = String(reel);
  p.iat = Number(iat);
  const body = b64url(JSON.stringify(p));
  return `${body}.${b64url(await mac(secret, body))}`;
}

// The payload, or null for anything tampered, expired, from another secret or malformed. Never throws.
export async function verifyLink(secret, token, nowSec, maxAgeDays = 30) {
  try {
    if (!secret || typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
    const ok = await crypto.subtle.verify('HMAC', await key(secret), unb64url(parts[1]), enc.encode(parts[0]));
    if (!ok) return null;
    const p = JSON.parse(new TextDecoder().decode(unb64url(parts[0])));
    if (!p || typeof p.id !== 'string' || !['comment', 'dm'].includes(p.src) || !Number.isFinite(p.iat)) return null;
    if (nowSec - p.iat > maxAgeDays * 86400 || p.iat - nowSec > 300) return null;
    return p;
  } catch {
    return null;
  }
}

// A per-purpose key (e.g. 'files:<sid>') for private links that aren't tokens.
export const signKey = async (secret, purpose) => b64url(await mac(secret, purpose));
