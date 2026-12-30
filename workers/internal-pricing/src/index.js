// workers/internal-pricing/src/index.js
//
// Внутрішній застосунок LUCAS для рекомендованого ціноутворення аудиторських
// послуг. Доступ лише для двох адрес — вхід через Google Sign-In, без паролів.
// X-Robots-Tag: noindex на всіх відповідях — сторінка не має індексуватись.
//
// Гейтування за замовчуванням "закрите": лише явно перелічені PUBLIC_PATHS
// і два POST-маршрути входу/виходу не потребують сесії. Усе інше (включно з
// будь-якими псевдонімами HTML-шляхів) — лише з дійсною сесією. wrangler.jsonc
// додатково форсує run_worker_first і html_handling:"none", щоб Cloudflare не
// обслуговував/не переписував статичні файли в обхід цієї перевірки.

import { verifyGoogleIdToken, createSessionCookie, clearSessionCookie, getSessionEmail } from './auth.js';
import { estimate } from './pricing.js';

const ALLOWED_EMAILS = ['katchyk@lucasua.com', 'solokha@lucasua.com'];
const PUBLIC_PATHS = new Set(['/login', '/login.html', '/style.css', '/api/auth/google-client-id']);

function noindexHeaders(extra = {}) {
  return { 'X-Robots-Tag': 'noindex, nofollow, noarchive', ...extra };
}

function json(data, init = {}) {
  return new Response(JSON.stringify(data), {
    ...init,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...noindexHeaders(), ...(init.headers || {}) },
  });
}

// new Response(body, res) копіює status/statusText/headers із res (читаються
// через гетери, а не object-spread, який їх губить — тут була помилка: 307
// редірект Assets перетворювався на 200 з порожнім тілом).
function withNoindex(res) {
  const copy = new Response(res.body, res);
  copy.headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
  copy.headers.set('X-Content-Type-Options', 'nosniff');
  return copy;
}

function checkOrigin(request) {
  const origin = request.headers.get('Origin');
  if (!origin) return true; // не всі клієнти шлють Origin на same-origin POST
  return origin === new URL(request.url).origin;
}

async function handleAuthGoogle(request, env) {
  if (!checkOrigin(request)) return json({ ok: false, error: 'Невірний Origin' }, { status: 403 });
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

function handleLogout(request) {
  if (!checkOrigin(request)) return json({ ok: false, error: 'Невірний Origin' }, { status: 403 });
  return json({ ok: true }, { headers: { 'Set-Cookie': clearSessionCookie() } });
}

const MAX_UNITS = 500; // запобіжник від абсурдних значень, не бізнес-ліміт

async function handleEstimate(request) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: 'Невалідне тіло запиту' }, { status: 400 });
  }
  let nUnits = 1;
  if (body.nUnits !== undefined && body.nUnits !== null && body.nUnits !== '') {
    const raw = Number(body.nUnits);
    if (!Number.isInteger(raw) || raw < 1 || raw > MAX_UNITS) {
      return json(
        { ok: false, error: `Кількість юросіб×років має бути цілим числом від 1 до ${MAX_UNITS}` },
        { status: 400 }
      );
    }
    nUnits = raw;
  }
  return json(
    estimate({
      service: body.service,
      nUnits,
      isRepeatClient: body.isRepeatClient,
      isPremiumPriorAuditor: body.isPremiumPriorAuditor,
      isPublicEntity: body.isPublicEntity,
      industry: body.industry,
      itEnvironment: body.itEnvironment,
      isMigrationYear: body.isMigrationYear,
      deadline: body.deadline,
      biologicalAssets: body.biologicalAssets,
      intangiblesGoodwill: body.intangiblesGoodwill,
      investmentProperty: body.investmentProperty,
      significantProvisions: body.significantProvisions,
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
      return handleLogout(request);
    }
    if (pathname === '/login') {
      const res = await env.ASSETS.fetch(new Request(new URL('/login.html', request.url), request));
      return withNoindex(res);
    }

    if (!PUBLIC_PATHS.has(pathname)) {
      const email = await getSessionEmail(request, env.SESSION_SECRET);
      if (!email || !ALLOWED_EMAILS.includes(email)) {
        if (pathname.startsWith('/api/')) return json({ ok: false, error: 'Сесія недійсна' }, { status: 401 });
        return Response.redirect(new URL('/login', request.url).toString(), 302);
      }
    }

    if (pathname === '/api/estimate' && request.method === 'POST') {
      return handleEstimate(request);
    }

    let assetPath = pathname;
    if (assetPath === '/') assetPath = '/app.html';
    const assetRes = await env.ASSETS.fetch(new Request(new URL(assetPath, request.url), request));
    return withNoindex(assetRes);
  },
};
