// workers/internal-pricing/src/pricing.js
//
// Методологія ціноутворення v1 — статистична модель на історичних КП LUCAS
// (CRM, 2021–2026) + фінзвітність клієнтів із Clarity. Повний опис і цифри —
// docs/ops/internal-pricing-methodology.md. Тут лише розрахунок.
//
// Оцінка складається з двох незалежних частин:
//  1. Ціновий діапазон: медіана/квартилі ціни по послузі (норм. на кількість
//     юросіб × років в угоді) × мультиплікатори (попередній Big4/мережевий
//     аудитор, публічна/регульована компанія, знижка за пакетну угоду).
//  2. Ймовірність виграшу на кожному ціновому рівні: логістична регресія
//     (n=808 закритих угод) від log(ціна/медіана послуги), повторного
//     клієнта, попереднього аудитора, публічного статусу.
// Виручка/активи клієнта (Clarity) НЕ входять у формулу ціни: кореляція з
// історичною ціною в межах одного типу послуги слабка (R²≈0.05–0.06) —
// див. методологію, розділ "Чому розмір компанії не в формулі".

export const AUDIT_SERVICES = [
  'Аудит МСФЗ',
  'Аудит за ПсБО',
  'Аудит Дія Сіті',
  'Внутрішній аудит',
  'Консультаційні послуги (аудит)',
];

// Квартилі norm_price (Amount / (кількість юросіб × років)) по одноосібних
// угодах (n_units=1), без "unsized group" угод. Джерело: CRM "Анализ продаж".
const SERVICE_BASE = {
  'Аудит МСФЗ': { p25: 349000, p50: 399000, p75: 590000, n: 399 },
  'Аудит за ПсБО': { p25: 229000, p50: 249000, p75: 290000, n: 316 },
  'Аудит Дія Сіті': { p25: 149000, p50: 179000, p75: 199000, n: 36 },
  'Внутрішній аудит': { p25: 221500, p50: 289500, p75: 421750, n: 8 },
  'Консультаційні послуги (аудит)': { p25: 199000, p50: 250000, p75: 490000, n: 90 },
};
const FALLBACK_BASE = { p25: 249000, p50: 299000, p75: 490000, n: 1011 };

// Цінові мультиплікатори — ПОПЕРЕДНІ БІЗНЕС-ЕВРИСТИКИ, не коефіцієнти
// регресії: прямі медіанні співвідношення norm_price з CRM для угод
// із/без ознаки, без контролю за типом послуги, роком і складністю. Точні
// виміряні значення (без додаткового округлення): premiumPriorAuditor =
// 345000/299000 ≈ 1.154, publicEntity = 399000/299000 ≈ 1.334, bundle =
// 325667/399000 (МСФЗ) та 199250/249000 (ПсБО) ≈ 0.80–0.82. Множення двох
// факторів разом не перевірялось на сумісний ефект (ризик подвійного
// обліку, якщо вони корелюють) — див. docs/ops/internal-pricing-methodology.md.
const PRICE_FACTORS = {
  premiumPriorAuditor: 1.15,
  publicEntity: 1.33,
  bundleDiscountPerUnit: 0.82,
};

// Логістична регресія (statsmodels Logit, n=808, LLR p<1e-14, Pseudo R²=0.144):
//   logit(P(виграш)) = const + b_price*log(ціна_за_одиницю/медіана_послуги)
//                       + b_repeat*повторний + b_premium*преміум_аудитор
//                       + b_public*публічна
// Коефіцієнти premiumPrior/publicEntity статистично не значущі окремо
// (p=0.165 і p=0.35 — замала підвибірка), але напрям узгоджений із рештою
// аналізу CRM, тож лишені в моделі з позначкою невизначеності у факторах.
const WIN_MODEL = {
  const: -3.218228,
  logPriceRatio: -1.402144,
  repeatClient: 1.695625,
  premiumPriorAuditor: 0.987077,
  publicEntity: 0.340776,
};

function sigmoid(z) {
  return 1 / (1 + Math.exp(-z));
}

function round(n, step) {
  return Math.round(n / step) * step;
}

export function estimate(input) {
  const service = AUDIT_SERVICES.includes(input.service) ? input.service : null;
  const base = service ? SERVICE_BASE[service] : FALLBACK_BASE;
  // Ціле число ≥1 перевіряється й на рівні index.js (400 при порушенні); тут —
  // другий захист, щоб дробове значення (напр. 1.01) не вмикало знижку за
  // пакетну угоду як побічний ефект округлення.
  const nUnits = Number.isInteger(input.nUnits) && input.nUnits >= 1 ? input.nUnits : 1;
  const repeatClient = !!input.isRepeatClient;
  const premiumPrior = !!input.isPremiumPriorAuditor;
  const publicEntity = !!input.isPublicEntity;

  const priceMultiplier =
    (premiumPrior ? PRICE_FACTORS.premiumPriorAuditor : 1) *
    (publicEntity ? PRICE_FACTORS.publicEntity : 1);
  const bundleFactor = nUnits > 1 ? PRICE_FACTORS.bundleDiscountPerUnit : 1;

  const perUnitLow = base.p25 * priceMultiplier;
  const perUnitMid = base.p50 * priceMultiplier;
  const perUnitHigh = base.p75 * priceMultiplier;

  const low = round(perUnitLow * bundleFactor * nUnits, 1000);
  const mid = round(perUnitMid * bundleFactor * nUnits, 1000);
  const high = round(perUnitHigh * bundleFactor * nUnits, 1000);

  function winProbability(totalPrice) {
    const perUnitPrice = totalPrice / nUnits;
    const logRatio = Math.log(perUnitPrice / base.p50);
    const z =
      WIN_MODEL.const +
      WIN_MODEL.logPriceRatio * logRatio +
      WIN_MODEL.repeatClient * (repeatClient ? 1 : 0) +
      WIN_MODEL.premiumPriorAuditor * (premiumPrior ? 1 : 0) +
      WIN_MODEL.publicEntity * (publicEntity ? 1 : 0);
    return sigmoid(z);
  }

  // Це НЕ ймовірність потрапляння ціни в діапазон (сума рядків навмисно не
  // дорівнює 100%) — для кожної ціни показана оцінка ймовірності виграшу
  // САМЕ НА ЦІЙ ціні. Точки відносні до орієнтиру (mid), щоб мали сенс для
  // будь-якої послуги/масштабу угоди.
  const ratios = [0.6, 0.8, 1.0, 1.25, 1.5, 2.0];
  const probability_distribution = ratios.map((r) => {
    const price = round(mid * r, 1000);
    return {
      bucket: `≈ ${formatUAH(price)}`,
      price,
      probability: Math.round(winProbability(price) * 1000) / 1000,
    };
  });

  const factors = [
    {
      label: 'Базовий рівень ціни послуги',
      impact: service
        ? `медіана історичних КП (n=${base.n}): ${formatUAH(base.p50)}`
        : `послугу не розпізнано — використано загальну медіану (n=${base.n})`,
    },
    {
      label: 'Повторне замовлення в LUCAS',
      impact: repeatClient
        ? 'враховано: найсильніший і статистично значущий фактор моделі виграшу (β=+1.70, p<0.001) — конкретний приріст у в.п. залежить від ціни, див. криву нижче'
        : 'не позначено — за даними CRM найсильніший фактор виграшу, варто уточнити',
    },
    {
      label: 'Попередній аудитор — мережева компанія (Big4/BDO/Crowe тощо)',
      impact: premiumPrior
        ? `враховано: ціна ×${PRICE_FACTORS.premiumPriorAuditor} (бізнес-евристика, не регресія); у моделі виграшу напрям позитивний, але статистично не значущий (p=0.165, мала підвибірка)`
        : 'не позначено',
    },
    {
      label: 'Публічна/регульована компанія (ПрАТ/ПАТ/банк/страхова)',
      impact: publicEntity
        ? `враховано: ціна ×${PRICE_FACTORS.publicEntity} (бізнес-евристика, не регресія); у моделі виграшу не значуще (p=0.35, мала підвибірка)`
        : 'не позначено',
    },
  ];
  if (nUnits > 1) {
    factors.push({
      label: 'Пакетна угода (кілька юросіб/років)',
      impact: `${nUnits} од., знижка за одиницю ×${PRICE_FACTORS.bundleDiscountPerUnit} (історична медіана по пакетних угодах)`,
    });
  }

  return {
    ok: true,
    is_demo: false,
    methodology_version: 'v1-rule-based',
    notice:
      'Методологія v1 — ЕКСПЕРИМЕНТАЛЬНИЙ орієнтир на історичних КП LUCAS (CRM), не перевірений поза навчальною ' +
      'вибіркою: не остаточне рішення про ціну, а довідка для партнера. Виручка/активи клієнта з фінзвітності ' +
      'поки НЕ входять у формулу ціни — кореляція з ціною в межах одного типу послуги слабка (детальніше — ' +
      'docs/ops/internal-pricing-methodology.md).',
    price_range: { low, mid, high, currency: 'UAH' },
    probability_distribution,
    factors,
  };
}

function formatUAH(n) {
  return new Intl.NumberFormat('uk-UA').format(Math.round(n)) + ' грн';
}
