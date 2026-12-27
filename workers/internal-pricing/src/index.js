// workers/internal-pricing/src/index.js
//
// Внутрішній застосунок LUCAS для рекомендованого ціноутворення аудиторських
// послуг. Доступ лише для двох адрес — вхід через Google Sign-In, без паролів.
// X-Robots-Tag: noindex на всіх відповідях — сторінка не має індексуватись.

import { verifyGoogleIdToken, createSessionCookie, clearSessionCookie, getSessionEmail } from './auth.js';
import { estimate } from './pricing.js';

const ALLOWED_EMAILS = ['katchyk@lucasua.com', 'solokha@lucasua.com'];

function noindexHeaders(extra = {}) {
  return { 'X-Robots-Tag': 'noindex, nofollow, noarchive', ...extra };
}

function json(data, init = {}) {
  return new Response(JSON.stringify(data), {
    ...init,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...noindexHeaders(), ...(init.headers || {}) },
  });
}

async function handleAuthGoogle(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: 'Невалідне тіло запиту' }, { status: 400 });
  }
  const credential = body && body.credential;
  if (!credential) return json({ ok: false, error: 'Відсутній credential' }, { status: 400 });

  let email;
  try {
    ({ email } = await verifyGoogleIdToken(credential, env.GOOGLE_CLIENT_ID));
  } catch (err) {
    return json({ ok: false, error: 'Не вдалося перевірити вхід Google' }, { status: 401 });
  }

  if (!ALLOWED_EMAILS.includes(email)) {
    return json({ ok: false, error: 'Доступ лише для визначених користувачів LUCAS' }, { status: 403 });
  }

  const cookie = await createSessionCookie(email, env.SESSION_SECRET);
  return json({ ok: true, email }, { headers: { 'Set-Cookie': cookie } });
}

function handleLogout() {
  return json({ ok: true }, { headers: { 'Set-Cookie': clearSessionCookie() } });
}

async function handleEstimate(request) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: 'Невалідне тіло запиту' }, { status: 400 });
  }
  const nUnitsRaw = Number(body.nUnits);
  return json(
    estimate({
      service: body.service,
      nUnits: Number.isFinite(nUnitsRaw) && nUnitsRaw >= 1 ? nUnitsRaw : 1,
      isRepeatClient: body.isRepeatClient,
      isPremiumPriorAuditor: body.isPremiumPriorAuditor,
      isPublicEntity: body.isPublicEntity,
    })
  );
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;

    if (pathname === '/api/auth/google-client-id') {
      return json({ clientId: env.GOOGLE_CLIENT_ID });
    }
    if (pathname === '/api/auth/google' && request.method === 'POST') {
      return handleAuthGoogle(request, env);
    }
    if (pathname === '/api/auth/logout' && request.method === 'POST') {
      return handleLogout();
    }
    if (pathname === '/login') {
      const res = await env.ASSETS.fetch(new Request(new URL('/login.html', request.url), request));
      return new Response(res.body, { ...res, headers: { ...Object.fromEntries(res.headers), ...noindexHeaders() } });
    }

    // Лише ці два маршрути містять дані/функціональність застосунку й
    // потребують сесії. Статичні файли (css/js) не чутливі — хай вантажаться
    // без гейту, інакше неавторизований /login лишається без стилів.
    const needsSession = pathname === '/' || pathname === '/api/estimate';
    if (needsSession) {
      const email = await getSessionEmail(request, env.SESSION_SECRET);
      if (!email || !ALLOWED_EMAILS.includes(email)) {
        if (pathname === '/api/estimate') return json({ ok: false, error: 'Сесія недійсна' }, { status: 401 });
        return Response.redirect(new URL('/login', request.url).toString(), 302);
      }
    }

    if (pathname === '/api/estimate' && request.method === 'POST') {
      return handleEstimate(request);
    }

    let assetPath = pathname;
    if (assetPath === '/') assetPath = '/app.html';
    const assetRes = await env.ASSETS.fetch(new Request(new URL(assetPath, request.url), request));
    return new Response(assetRes.body, {
      ...assetRes,
      headers: { ...Object.fromEntries(assetRes.headers), ...noindexHeaders() },
    });
  },
};
