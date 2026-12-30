# Налаштування внутрішнього застосунку ціноутворення: Cloudflare Worker `internal-pricing`

Воркер `workers/internal-pricing` — внутрішній інструмент для рекомендованої
вартості аудиторських послуг. Доступ лише для `katchyk@lucasua.com` і
`solokha@lucasua.com` через вхід Google (без паролів). Щоб запрацював,
власнику акаунтів потрібно виконати кроки нижче.

## Статус

- [x] Каркас застосунку (Worker + статичні сторінки, вхід Google, сесійна cookie)
- [x] Аналіз історичних даних CRM (виграші/відмови, фактори ціноутворення)
- [x] Збір фінансової звітності клієнтів із Clarity (273 опрацьовано, 114 з повними даними)
- [x] Методологія ціноутворення v1 (базова ціна по послузі + мультиплікатори +
      логістична модель ймовірності виграшу) — `/api/estimate` рахує реально,
      `is_demo: false`. Деталі й обмеження — [internal-pricing-methodology.md](internal-pricing-methodology.md)
- [x] Деплой — https://internal-pricing.ared8840.workers.dev, Google OAuth Client ID
      створено (проєкт "LUCAS Internal Tools", External/Testing), `SESSION_SECRET`
      встановлено. **katchyk@lucasua.com** доданий як test user, вхід перевірено
      наживо власником — працює, форма застосунку відкривається після Google
      Sign-In. **solokha@lucasua.com** Google відхиляє як test user ("must be
      associated with an active Google Account, Google Workspace account, or
      Cloud Identity account") — немає активного Google-акаунта на цю адресу;
      потрібно це виправити (створити акаунт на lucasua.com через Workspace
      Admin console, або дати інший email), після чого додати в Audience →
      Test users на https://console.cloud.google.com/auth/audience?project=gleaming-plate-519314-r1
- [ ] Власний домен `internal.lucasua.com` — опційно, розділ 4 нижче

## 1. Створити Google OAuth Client ID

1. Зайти в [Google Cloud Console → APIs & Services → Credentials](https://console.cloud.google.com/apis/credentials)
   (в акаунті Google Workspace, що адмініструє lucasua.com).
2. Якщо ще немає проєкту — створити новий (назва довільна, напр. "LUCAS Internal Tools").
3. **Create Credentials → OAuth client ID**.
4. Якщо попросить — спочатку налаштувати **OAuth consent screen**:
   - User type: **Internal** (якщо Google Workspace-організація lucasua.com — це
     обмежить вхід лише користувачами домену lucasua.com автоматично, додатковий
     захист понад перевірку email у коді).
   - Назва застосунку: "LUCAS Internal — Pricing".
5. Application type: **Web application**.
6. Authorized JavaScript origins — додати:
   - `https://internal.lucasua.com` (або тимчасовий `*.workers.dev` URL, якщо
     ще без власного домену — див. розділ 4).
7. Authorized redirect URIs — можна лишити порожнім (цей флоу не використовує
   redirect, лише ID-токен у браузері).
8. Скопіювати **Client ID** (виглядає як `XXXXXXXXXX-xxxxxxxxxxxx.apps.googleusercontent.com`).
   Це публічне значення, безпечно вставляти в код/чат. **Client Secret не потрібен**
   і не використовується.

## 2. Вписати Client ID і секрет сесії

1. У `workers/internal-pricing/wrangler.jsonc` замінити
   `"GOOGLE_CLIENT_ID": "REPLACE_WITH_GOOGLE_OAUTH_CLIENT_ID"` на реальний Client ID.
2. Згенерувати й додати секрет підпису сесійної cookie:
   ```bash
   cd workers/internal-pricing
   npx wrangler login   # якщо токен протермінований
   openssl rand -base64 32 | npx wrangler secret put SESSION_SECRET
   ```

## 3. Деплой

```bash
cd workers/internal-pricing
npx wrangler deploy
```

Після деплою застосунок доступний на `https://internal-pricing.<account>.workers.dev`
(підакаунт видно у виводі команди).

## 4. Власний домен `internal.lucasua.com` (опційно)

Домен `lucasua.com` зараз НЕ на Cloudflare (DNS — Gandi, A-записи на GitHub Pages
для основного сайту). Щоб Cloudflare міг обслуговувати `internal.lucasua.com`
як власний домен Worker'а, одного CNAME-запису в Gandi недостатньо — Cloudflare
маршрутизує кастомні домени лише для хостів, які сам контролює. Є два варіанти:

- **Делегування лише піддомену** (рекомендовано, нуль ризику для основного сайту):
  у Gandi додати NS-записи, що делегують `internal.lucasua.com` на nameserver'и
  Cloudflare; у Cloudflare додати `internal.lucasua.com` як окрему зону й прив'язати
  Worker Custom Domain. Записи `lucasua.com`, `www`, пошта — не чіпаються.
- **Без власного домену** — просто користуватись `*.workers.dev` URL-ом.
  Функціонально ідентично, лише менш охайна адреса.

## 5. Дані

Історичні дані CRM і фінансова звітність клієнтів (Clarity) зберігаються лише
локально в `~/Documents/LUCAS/internal-pricing-data/` — **поза цим репозиторієм**,
репозиторій публічний на GitHub. Жодні клієнтські дані, прізвища, суми угод чи
фінансові показники не повинні потрапляти в git.
