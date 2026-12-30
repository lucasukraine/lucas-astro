// workers/internal-pricing/public/report-parser.js
//
// Автоматичне зчитування факторів об'єктивної складності (розділ 10
// методології) із завантаженого xlsx-файлу звітності (Баланс/Форма 1,
// НП(С)БО або МСФЗ). Усе зчитування відбувається в браузері — сирий файл
// звітності ніколи не покидає пристрій продавця, на сервер ідуть лише
// похідні булеві прапорці й код галузі (так само, як при ручному вводі).
//
// PDF свідомо НЕ підтримується: надійно витягти суми з довільного layout
// PDF без OCR неможливо, а хибне значення тут гірше за його відсутність.
// Для PDF лишається повністю ручний ввід.
//
// Це евристика на стандартних кодах рядків форми "Баланс (Звіт про
// фінансовий стан)" — не офіційний XBRL-парсер і не заміна судження
// продавця: усі визначені автоматично поля лишаються редагованими.

(function (global) {
  // Коди рядків Балансу (НП(С)БО 1, Додаток 1), на які спираємось.
  const CODE_TOTAL_ASSETS = '1300';
  const CODE_INVESTMENT_PROPERTY = '1015';
  const CODE_BIO_NONCURRENT = '1020';
  const CODE_BIO_CURRENT = '1110';
  const CODE_GOODWILL = '1050';
  const CODE_INTANGIBLE_ASSETS = '1000';
  const CODE_PROVISIONS_NONCURRENT = '1520';
  const CODE_PROVISIONS_CURRENT = '1660';

  // Поріг суттєвості: частка від підсумку балансу (код 1300). Спрощена
  // евристика на рівні всього балансу — не повноцінний розрахунок
  // матеріальності аудиторського завдання.
  const MATERIALITY_THRESHOLD = 0.05;

  // Перші дві цифри класу КВЕД -> ключ INDUSTRY_COMPLEXITY у pricing.js.
  // Спрощене зведення секцій КВЕД (аналог NACE Rev.2) до бакетів застосунку;
  // коди поза цими діапазонами (освіта, охорона здоров'я, державне
  // управління тощо) свідомо не мапляться — лишаються на ручний вибір.
  const KVED_RANGES = [
    { min: 1, max: 3, key: 'agro' },
    { min: 5, max: 39, key: 'manufacturing' },
    { min: 41, max: 43, key: 'construction' },
    { min: 45, max: 47, key: 'trade_services' },
    { min: 49, max: 56, key: 'trade_services' },
    { min: 58, max: 61, key: 'trade_services' },
    { min: 62, max: 63, key: 'it' },
    { min: 64, max: 66, key: 'financial' },
    { min: 68, max: 68, key: 'real_estate' },
    { min: 69, max: 82, key: 'trade_services' },
  ];

  function kvedToIndustry(code) {
    const n = parseInt(code, 10);
    if (!Number.isFinite(n)) return null;
    const hit = KVED_RANGES.find((r) => n >= r.min && n <= r.max);
    return hit ? hit.key : null;
  }

  function toNumber(v) {
    if (typeof v === 'number') return v;
    if (typeof v === 'string') {
      const cleaned = v.replace(/[\s ]/g, '').replace(',', '.');
      const n = parseFloat(cleaned);
      return Number.isFinite(n) ? n : NaN;
    }
    return NaN;
  }

  // Шукає рядок балансу з заданим кодом у перших 4 стовпцях і повертає
  // останнє числове значення в рядку (типово — "на кінець звітного
  // періоду", правий стовпець стандартного layout форми).
  function findLineValue(rows, code) {
    for (const row of rows) {
      if (!Array.isArray(row)) continue;
      const codeColIdx = row.slice(0, 4).findIndex((cell) => cell !== null && cell !== undefined && String(cell).trim() === code);
      if (codeColIdx === -1) continue;
      for (let i = row.length - 1; i > codeColIdx; i--) {
        const n = toNumber(row[i]);
        if (Number.isFinite(n)) return n;
      }
    }
    return null;
  }

  // Шукає код КВЕД у шапці файлу (таблиця "Коди" на початку форми).
  function findKvedCode(rows) {
    for (let r = 0; r < Math.min(rows.length, 25); r++) {
      const row = rows[r];
      if (!Array.isArray(row)) continue;
      const hasKvedLabel = row.some((cell) => typeof cell === 'string' && /КВЕД/i.test(cell));
      if (!hasKvedLabel) continue;
      const candidates = [...row, ...(rows[r + 1] || [])];
      for (const cell of candidates) {
        if (cell === null || cell === undefined) continue;
        const s = String(cell).trim();
        const m = s.match(/^(\d{2})(?:[.,]\d{1,2})?$/);
        if (m) return m[1];
      }
    }
    return null;
  }

  async function parseWorkbook(file) {
    const buf = await file.arrayBuffer();
    const wb = global.XLSX.read(buf, { type: 'array' });

    let allRows = [];
    for (const sheetName of wb.SheetNames) {
      const sheet = wb.Sheets[sheetName];
      const rows = global.XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: null });
      allRows = allRows.concat(rows);
    }

    const totalAssets = findLineValue(allRows, CODE_TOTAL_ASSETS);
    const investmentProperty = findLineValue(allRows, CODE_INVESTMENT_PROPERTY);
    const bioNonCurrent = findLineValue(allRows, CODE_BIO_NONCURRENT);
    const bioCurrent = findLineValue(allRows, CODE_BIO_CURRENT);
    const goodwill = findLineValue(allRows, CODE_GOODWILL);
    const intangibleAssets = findLineValue(allRows, CODE_INTANGIBLE_ASSETS);
    const provisionsNonCurrent = findLineValue(allRows, CODE_PROVISIONS_NONCURRENT);
    const provisionsCurrent = findLineValue(allRows, CODE_PROVISIONS_CURRENT);
    const kvedCode = findKvedCode(allRows);

    const details = [];
    const sharOf = (v) => (Number.isFinite(totalAssets) && totalAssets > 0 && Number.isFinite(v) ? v / totalAssets : null);

    function isSignificant(v) {
      const share = sharOf(v);
      return share !== null && share >= MATERIALITY_THRESHOLD;
    }

    const bioTotal = (Number.isFinite(bioNonCurrent) ? bioNonCurrent : 0) + (Number.isFinite(bioCurrent) ? bioCurrent : 0);
    const biologicalAssets = bioTotal > 0 && isSignificant(bioTotal);
    if (Number.isFinite(bioNonCurrent) || Number.isFinite(bioCurrent)) {
      details.push(`Біологічні активи (ряд. 1020+1110): ${bioTotal.toLocaleString('uk-UA')} — ${biologicalAssets ? 'суттєві' : 'несуттєві/відсутні'}`);
    }

    // Гудвіл — завжди вимагає щорічного тесту на знецінення (IAS 36)
    // незалежно від розміру; НМА — лише якщо суттєві відносно балансу.
    const intangiblesGoodwill = (Number.isFinite(goodwill) && goodwill > 0) || isSignificant(intangibleAssets);
    if (Number.isFinite(goodwill) || Number.isFinite(intangibleAssets)) {
      details.push(
        `Гудвіл (ряд. 1050): ${Number.isFinite(goodwill) ? goodwill.toLocaleString('uk-UA') : '—'}; НМА (ряд. 1000): ${Number.isFinite(intangibleAssets) ? intangibleAssets.toLocaleString('uk-UA') : '—'} — ${intangiblesGoodwill ? 'суттєві/є гудвіл' : 'несуттєві/відсутні'}`
      );
    }

    const investmentPropertyFlag = Number.isFinite(investmentProperty) && investmentProperty > 0 && isSignificant(investmentProperty);
    if (Number.isFinite(investmentProperty)) {
      details.push(`Інвестиційна нерухомість (ряд. 1015): ${investmentProperty.toLocaleString('uk-UA')} — ${investmentPropertyFlag ? 'суттєва' : 'несуттєва/відсутня'}`);
    }

    const provisionsTotal = (Number.isFinite(provisionsNonCurrent) ? provisionsNonCurrent : 0) + (Number.isFinite(provisionsCurrent) ? provisionsCurrent : 0);
    const significantProvisions = provisionsTotal > 0 && isSignificant(provisionsTotal);
    if (Number.isFinite(provisionsNonCurrent) || Number.isFinite(provisionsCurrent)) {
      details.push(`Забезпечення (ряд. 1520+1660): ${provisionsTotal.toLocaleString('uk-UA')} — ${significantProvisions ? 'суттєві' : 'несуттєві/відсутні'}`);
    }

    const industry = kvedCode ? kvedToIndustry(kvedCode) : null;
    if (kvedCode) {
      details.push(`КВЕД: ${kvedCode}.. — ${industry ? 'розпізнано галузь' : 'код є, але не зіставлено з жодним бакетом — оберіть галузь вручну'}`);
    }

    const warnings = [];
    if (!Number.isFinite(totalAssets)) {
      warnings.push('Не знайдено підсумок балансу (ряд. 1300) — суттєвість не оцінено, прапорці не виставлено автоматично.');
    }
    if (!kvedCode) {
      warnings.push('Код КВЕД у файлі не знайдено — галузь потрібно обрати вручну.');
    }

    return {
      supported: true,
      industry,
      flags: Number.isFinite(totalAssets)
        ? { biologicalAssets, intangiblesGoodwill, investmentProperty: investmentPropertyFlag, significantProvisions }
        : {},
      details,
      warnings,
    };
  }

  async function parseFile(file) {
    const name = (file.name || '').toLowerCase();
    if (!/\.(xlsx|xls)$/.test(name)) {
      return {
        supported: false,
        industry: null,
        flags: {},
        details: [],
        warnings: ['Автоматичне зчитування підтримується лише для .xlsx/.xls — для PDF заповніть фактори складності вручну.'],
      };
    }
    try {
      return await parseWorkbook(file);
    } catch (err) {
      return {
        supported: false,
        industry: null,
        flags: {},
        details: [],
        warnings: ['Не вдалося розпізнати файл звітності (' + (err && err.message ? err.message : 'невідома помилка') + ') — заповніть фактори складності вручну.'],
      };
    }
  }

  global.LucasReportParser = { parseFile };
})(window);
