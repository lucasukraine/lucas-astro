// workers/internal-pricing/public/report-parser.js
//
// Автоматичне зчитування факторів об'єктивної складності (розділ 10/10.1
// методології) із завантаженого файлу звітності — Баланс/Форма 1
// (НП(С)БО або МСФЗ), xlsx АБО PDF. Усе зчитування відбувається в
// браузері — сирий файл звітності ніколи не покидає пристрій продавця,
// на сервер ідуть лише похідні булеві прапорці й код галузі (так само,
// як при ручному вводі).
//
// xlsx читається за структурою клітинок (надійно, код рядка — окрема
// клітинка). PDF читається евристично з тексту сторінки: рядки
// реконструюються групуванням текстових фрагментів за Y-координатою, а
// колонки в рядку — за розривом по X (великий горизонтальний проміжок
// між фрагментами позначається табуляцією, щоб сусідні числа в різних
// колонках, напр. "900000" і "1 000 000", не зливались в одне число).
// Це все одно значно менш надійно, ніж xlsx — немає гарантії, що це
// саме потрібна колонка (на кінець, а не на початок періоду). Для
// сканованих/фото-PDF (без текстового шару) автозчитування неможливе
// й чесно повідомляється як таке.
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

  // ── xlsx: код рядка — окрема клітинка, тому зіставлення точне ──────────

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

    const values = {
      totalAssets: findLineValue(allRows, CODE_TOTAL_ASSETS),
      investmentProperty: findLineValue(allRows, CODE_INVESTMENT_PROPERTY),
      bioNonCurrent: findLineValue(allRows, CODE_BIO_NONCURRENT),
      bioCurrent: findLineValue(allRows, CODE_BIO_CURRENT),
      goodwill: findLineValue(allRows, CODE_GOODWILL),
      intangibleAssets: findLineValue(allRows, CODE_INTANGIBLE_ASSETS),
      provisionsNonCurrent: findLineValue(allRows, CODE_PROVISIONS_NONCURRENT),
      provisionsCurrent: findLineValue(allRows, CODE_PROVISIONS_CURRENT),
    };
    return computeFromValues(values, findKvedCode(allRows));
  }

  // ── PDF: код рядка і сума — сусідні числа в реконструйованому текстовому
  // рядку (без гарантії стовпця) ───────────────────────────────────────

  async function extractPdfLines(file) {
    const pdfjsLib = await import('/vendor/pdf.min.js');
    pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.min.js';
    const buf = await file.arrayBuffer();
    const doc = await pdfjsLib.getDocument({ data: buf }).promise;

    const lines = [];
    for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
      const page = await doc.getPage(pageNum);
      const content = await page.getTextContent();
      // Групуємо текстові фрагменти за Y-координатою базової лінії —
      // реконструкція візуального рядка таблиці з окремих text runs.
      const buckets = new Map();
      for (const item of content.items) {
        if (!item.str || !item.str.trim()) continue;
        const y = Math.round(item.transform[5] / 2) * 2;
        const x = item.transform[4];
        const fontSize = Math.hypot(item.transform[0], item.transform[1]) || 10;
        const width = typeof item.width === 'number' && item.width > 0 ? item.width : item.str.length * fontSize * 0.5;
        if (!buckets.has(y)) buckets.set(y, []);
        buckets.get(y).push({ x, width, fontSize, str: item.str });
      }
      const ys = [...buckets.keys()].sort((a, b) => b - a); // зверху вниз
      for (const y of ys) {
        const items = buckets.get(y).sort((a, b) => a.x - b.x);
        // Склеюємо фрагменти в рядок; великий горизонтальний розрив (ширший
        // за межу колонки таблиці, не звичайний пробіл/роздільник тисяч)
        // позначаємо табуляцією — інакше два сусідні числа в різних
        // колонках ("900000" і "1 000 000") зливаються в одне число.
        let line = '';
        let prevEnd = null;
        for (const it of items) {
          if (prevEnd !== null) {
            const gap = it.x - prevEnd.x;
            line += gap > prevEnd.fontSize * 0.75 ? '\t' : ' ';
          }
          line += it.str;
          prevEnd = { x: it.x + it.width, fontSize: it.fontSize };
        }
        line = line.trim();
        if (line) lines.push(line);
      }
    }
    return lines;
  }

  // Код як самостійна колонка (між табуляціями) — не частина довшого числа.
  function findLineValueFromText(lines, code) {
    for (const line of lines) {
      const cols = line.split('\t').map((c) => c.trim());
      const codeIdx = cols.findIndex((c) => c === code || new RegExp('(?:^|\\D)' + code + '(?:\\D|$)').test(c));
      if (codeIdx === -1) continue;
      for (let i = cols.length - 1; i > codeIdx; i--) {
        if (/^[-–—]$/.test(cols[i])) return 0; // нуль часто показують як прочерк
        const n = toNumber(cols[i]);
        if (Number.isFinite(n)) return n;
      }
    }
    return null;
  }

  function findKvedFromText(lines) {
    for (let i = 0; i < lines.length; i++) {
      const idx = lines[i].search(/КВЕД/i);
      if (idx === -1) continue;
      const windowText = lines[i].slice(idx) + ' ' + (lines[i + 1] || '');
      const m = windowText.match(/\d{2}(?:[.,]\d{1,2})?/);
      if (m) return m[0].split(/[.,]/)[0];
    }
    return null;
  }

  async function parsePdf(file) {
    let lines;
    try {
      lines = await extractPdfLines(file);
    } catch (err) {
      return unsupportedResult('Не вдалося прочитати PDF (' + (err && err.message ? err.message : 'невідома помилка') + ') — заповніть фактори складності вручну.');
    }

    const totalTextLen = lines.join('').length;
    if (totalTextLen < 40) {
      return unsupportedResult('У PDF не знайдено текстового шару (ймовірно, скан/фото) — автозчитування неможливе, заповніть фактори складності вручну.');
    }

    const values = {
      totalAssets: findLineValueFromText(lines, CODE_TOTAL_ASSETS),
      investmentProperty: findLineValueFromText(lines, CODE_INVESTMENT_PROPERTY),
      bioNonCurrent: findLineValueFromText(lines, CODE_BIO_NONCURRENT),
      bioCurrent: findLineValueFromText(lines, CODE_BIO_CURRENT),
      goodwill: findLineValueFromText(lines, CODE_GOODWILL),
      intangibleAssets: findLineValueFromText(lines, CODE_INTANGIBLE_ASSETS),
      provisionsNonCurrent: findLineValueFromText(lines, CODE_PROVISIONS_NONCURRENT),
      provisionsCurrent: findLineValueFromText(lines, CODE_PROVISIONS_CURRENT),
    };
    const result = computeFromValues(values, findKvedFromText(lines));
    result.warnings.push('Джерело — PDF: суми зчитано евристично з тексту (без табличної структури), точність нижча за xlsx — обов\'язково перевірте визначене.');
    return result;
  }

  // ── Спільний розрахунок прапорців/галузі з уже зчитаних значень ───────

  function unsupportedResult(warning) {
    return { supported: false, industry: null, flags: {}, details: [], warnings: [warning] };
  }

  function computeFromValues(v, kvedCode) {
    const { totalAssets, investmentProperty, bioNonCurrent, bioCurrent, goodwill, intangibleAssets, provisionsNonCurrent, provisionsCurrent } = v;
    const details = [];
    const shareOf = (x) => (Number.isFinite(totalAssets) && totalAssets > 0 && Number.isFinite(x) ? x / totalAssets : null);
    const isSignificant = (x) => {
      const share = shareOf(x);
      return share !== null && share >= MATERIALITY_THRESHOLD;
    };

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
    if (/\.(xlsx|xls)$/.test(name)) {
      try {
        return await parseWorkbook(file);
      } catch (err) {
        return unsupportedResult('Не вдалося розпізнати xlsx-файл (' + (err && err.message ? err.message : 'невідома помилка') + ') — заповніть фактори складності вручну.');
      }
    }
    if (/\.pdf$/.test(name)) {
      return await parsePdf(file);
    }
    return unsupportedResult('Автоматичне зчитування підтримується лише для .xlsx/.xls/.pdf — заповніть фактори складності вручну.');
  }

  global.LucasReportParser = { parseFile };
})(window);
