// workers/internal-pricing/src/auth.js
//
// Вхід лише через Google Sign-In (Google Identity Services), без паролів.
// Перевіряємо ID-токен від Google (підпис за JWKS, aud/iss/exp/email_verified),
// звіряємо email зі списком дозволених адрес і видаємо власну підписану
// сесійну cookie (HMAC-SHA256, секрет — SESSION_SECRET з wrangler secret).
// Client ID Google OAuth — публічний, секрету для цього флоу не потрібно.

const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const SESSION_COOKIE = 'lucas_internal_session';
const SESSION_TTL_SECONDS = 60 * 60 * 12; // 12 годин

function b64urlToBytes(b64url) {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(b64url.length / 4) * 4, '=');
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function bytesToB64url(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function textToB64url(str) {
  return bytesToB64url(new TextEncoder().encode(str));
}

function b64urlToText(b64url) {
  return new TextDecoder().decode(b64urlToBytes(b64url));
}

async function fetchGoogleJwks() {
  const res = await fetch(GOOGLE_JWKS_URL, { cf: { cacheTtl: 3600, cacheEverything: true } });
  if (!res.ok) throw new Error('Не вдалося отримати JWKS Google');
  const { keys } = await res.json();
  return keys;
}

/** Перевіряє Google ID-токен. Повертає { email } або кидає помилку. */
export async function verifyGoogleIdToken(idToken, expectedClientId) {
  const parts = idToken.split('.');
  if (parts.length !== 3) throw new Error('Невалідний формат токена');
  const [headerB64, payloadB64, sigB64] = parts;

  const header = JSON.parse(b64urlToText(headerB64));
  if (header.alg !== 'RS256') throw new Error('Непідтримуваний алгоритм токена');

  const keys = await fetchGoogleJwks();
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) throw new Error('Ключ підпису не знайдено в JWKS Google');

  const cryptoKey = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify']
  );

  const signedData = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
  const signature = b64urlToBytes(sigB64);
  const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', cryptoKey, signature, signedData);
  if (!valid) throw new Error('Підпис токена не пройшов перевірку');

  const payload = JSON.parse(b64urlToText(payloadB64));
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(payload.exp) || payload.exp <= now) throw new Error('Токен прострочений або без exp');
  if (payload.iss !== 'https://accounts.google.com' && payload.iss !== 'accounts.google.com') {
    throw new Error('Невірний видавець токена');
  }
  if (payload.aud !== expectedClientId) throw new Error('Токен видано для іншого застосунку');
  if (payload.email_verified !== true && payload.email_verified !== 'true') {
    throw new Error('Email не підтверджено в Google');
  }

  return { email: String(payload.email || '').toLowerCase() };
}

async function hmacKey(secret) {
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

export async function createSessionCookie(email, secret) {
  const payload = JSON.stringify({ email, exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS });
  const payloadB64 = textToB64url(payload);
  const key = await hmacKey(secret);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payloadB64));
  const value = `${payloadB64}.${bytesToB64url(new Uint8Array(sig))}`;
  const attrs = [
    `${SESSION_COOKIE}=${value}`,
    'Path=/',
    'HttpOnly',
    'Secure',
    'SameSite=Lax',
    `Max-Age=${SESSION_TTL_SECONDS}`,
  ];
  return attrs.join('; ');
}

export function clearSessionCookie() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

function getCookie(request, name) {
  const header = request.headers.get('Cookie') || '';
  const match = header.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  return match ? match[1] : null;
}

/** Повертає email із валідної сесійної cookie запиту, або null. Ніколи не
 * кидає виняток — будь-яка пошкоджена/чужа cookie трактується як відсутня
 * сесія, а не як помилка сервера. */
export async function getSessionEmail(request, secret) {
  try {
    const value = getCookie(request, SESSION_COOKIE);
    if (!value) return null;
    const parts = value.split('.');
    if (parts.length !== 2) return null;
    const [payloadB64, sigB64] = parts;
    if (!payloadB64 || !sigB64) return null;

    const key = await hmacKey(secret);
    const valid = await crypto.subtle.verify(
      'HMAC',
      key,
      b64urlToBytes(sigB64),
      new TextEncoder().encode(payloadB64)
    );
    if (!valid) return null;

    const payload = JSON.parse(b64urlToText(payloadB64));
    if (!Number.isFinite(payload.exp) || payload.exp <= Math.floor(Date.now() / 1000)) return null;
    if (typeof payload.email !== 'string' || !payload.email) return null;
    return payload.email;
  } catch {
    return null;
  }
}
