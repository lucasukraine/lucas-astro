// workers/internal-pricing/public/app.js
document.getElementById('logout-btn').addEventListener('click', async () => {
  await fetch('/api/auth/logout', { method: 'POST' });
  window.location.href = '/login';
});

function formatUAH(n) {
  return new Intl.NumberFormat('uk-UA').format(Math.round(n)) + ' грн';
}

function renderResult(data) {
  const card = document.getElementById('result-card');
  card.hidden = false;

  const noticeBanner = document.getElementById('notice-banner');
  if (data.notice) {
    noticeBanner.hidden = false;
    noticeBanner.textContent = (data.is_demo ? '⚠ ' : 'ℹ ') + data.notice;
  } else {
    noticeBanner.hidden = true;
  }

  const pr = data.price_range;
  document.getElementById('price-range').innerHTML = `
    <div class="price-box"><span>Нижній орієнтир</span><strong>${formatUAH(pr.low)}</strong></div>
    <div class="price-box price-box-mid"><span>Орієнтир</span><strong>${formatUAH(pr.mid)}</strong></div>
    <div class="price-box"><span>Верхній орієнтир</span><strong>${formatUAH(pr.high)}</strong></div>
  `;

  const maxP = Math.max(...data.probability_distribution.map((d) => d.probability));
  document.getElementById('dist-chart').innerHTML = data.probability_distribution
    .map(
      (d) => `
      <div class="dist-row">
        <span class="dist-label">${d.bucket}</span>
        <div class="dist-bar-track"><div class="dist-bar" style="width:${(d.probability / maxP) * 100}%"></div></div>
        <span class="dist-pct">${Math.round(d.probability * 100)}%</span>
      </div>`
    )
    .join('');

  document.getElementById('factors-list').innerHTML = data.factors
    .map(
      (f) =>
        `<li><strong>${f.label}</strong>${f.adjustment ? ` <span class="factor-adj">${f.adjustment}</span>` : ''}: ${f.impact}</li>`
    )
    .join('');
}

document.getElementById('estimate-btn').addEventListener('click', async () => {
  const btn = document.getElementById('estimate-btn');
  const errorEl = document.getElementById('estimate-error');
  errorEl.hidden = true;
  btn.disabled = true;
  btn.textContent = 'Рахуємо…';
  try {
    const res = await fetch('/api/estimate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientName: document.getElementById('client-name').value,
        service: document.getElementById('service-select').value,
        nUnits: Number(document.getElementById('n-units').value) || 1,
        isRepeatClient: document.getElementById('is-repeat-client').checked,
        isPremiumPriorAuditor: document.getElementById('is-premium-prior').checked,
        isPublicEntity: document.getElementById('is-public-entity').checked,
        industry: document.getElementById('industry-select').value,
        biologicalAssets: document.getElementById('flag-biological-assets').checked,
        intangiblesGoodwill: document.getElementById('flag-intangibles-goodwill').checked,
        investmentProperty: document.getElementById('flag-investment-property').checked,
        significantProvisions: document.getElementById('flag-significant-provisions').checked,
        itEnvironment: document.getElementById('it-environment-select').value,
        isMigrationYear: document.getElementById('is-migration-year').checked,
        deadline: document.getElementById('deadline-select').value,
        extraInfo: document.getElementById('extra-info').value,
      }),
    });
    const data = await res.json();
    if (data.ok) {
      renderResult(data);
    } else if (res.status === 401) {
      errorEl.textContent = 'Сесію завершено — увійдіть повторно.';
      errorEl.hidden = false;
      window.location.href = '/login';
    } else {
      errorEl.textContent = data.error || 'Не вдалося порахувати оцінку.';
      errorEl.hidden = false;
    }
  } catch (e) {
    errorEl.textContent = 'Помилка мережі під час розрахунку.';
    errorEl.hidden = false;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Отримати рекомендацію';
  }
});
