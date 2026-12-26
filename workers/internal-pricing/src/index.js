// workers/internal-pricing/src/index.js
//
// Внутрішній застосунок LUCAS для рекомендованого ціноутворення аудиторських
// послуг. Доступ лише для двох адрес — вхід через Google Sign-In, без паролів.
// X-Robots-Tag: noindex на всіх відповідях — сторінка не має індексуватись.

import { verifyGoogleIdToken, createSessionCookie, clearSessionCookie, getSessionEmail } from './auth.js';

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

// Тимчасова заглушка розрахунку — методологія ціноутворення ще в розробці
// (аналіз CRM + фінзвітності Clarity триває). Повертає чітко позначені
// демо-дані, щоб фронтенд можна було спроєктувати і погодити заздалегідь.
async function handleEstimate(request) {
  return json({
    ok: true,
    is_demo: true,
    notice: 'Демо-дані — модель ціноутворення ще навчається на історичних даних CRM.',
    price_range: { low: 250000, mid: 390000, high: 620000, currency: 'UAH' },
    probability_distribution: [
      { bucket: '< 250 000', probability: 0.12 },
      { bucket: '250 000 – 400 000', probability: 0.38 },
      { bucket: '400 000 – 600 000', probability: 0.3 },
      { bucket: '600 000 – 900 000', probability: 0.14 },
      { bucket: '> 900 000', probability: 0.06 },
    ],
    factors: [
      { label: 'Орієнтовний дохід клієнта', impact: 'демо' },
      { label: 'Попередній аудитор (Big4/мережевий)', impact: 'демо' },
      { label: 'Повторне замовлення в LUCAS', impact: 'демо' },
      { label: 'Складність / публічний статус компанії', impact: 'демо' },
    ],
  });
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
