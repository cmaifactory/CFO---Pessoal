import crypto from 'node:crypto';

// Token HMAC curto para a API disparar a Background Function sem expor o endpoint publicamente.
export function signJob(key, payload) {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + 5 * 60e3 })).toString('base64url');
  const sig = crypto.createHmac('sha256', key).update(body).digest('base64url');
  return `${body}.${sig}`;
}
export function verifyJob(key, token) {
  const [body, sig] = String(token || '').split('.');
  if (!body || !sig) return null;
  const exp = crypto.createHmac('sha256', key).update(body).digest('base64url');
  const a = Buffer.from(sig), b = Buffer.from(exp);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const p = JSON.parse(Buffer.from(body, 'base64url').toString());
  return p.exp > Date.now() ? p : null;
}
