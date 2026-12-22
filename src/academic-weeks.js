'use strict';
// Academic calendar week calculation shared by desktop, mobile and MCP.
const AcademicWeeks = (() => {
  const pad = n => String(n).padStart(2, '0');
  const dateKey = (d = new Date()) => [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join('-');
  const dateObj = s => new Date(s + 'T12:00:00');
  const validDate = d => typeof d === 'string' && /^(19|20|21)\d\d-\d\d-\d\d$/.test(d) && dateKey(dateObj(d)) === d;
  function shift(s, n) {
    const d = dateObj(s);
    d.setDate(d.getDate() + n);
    return dateKey(d);
  }
  const daysBetween = (a, b) => Math.round((dateObj(b) - dateObj(a)) / 86400000);
  const monday = s => shift(s, -((dateObj(s).getDay() + 6) % 7));

  // ShanghaiTech University 2025-2027 academic calendar (weeks run Monday-Sunday).
  const SHANGHAITECH_2025_2027 = Object.freeze([
    { name: '2025 秋学期', startDate: '2025-09-15', weeks: 18, type: 'term' },
    { name: '2026 寒假',   startDate: '2026-01-19', weeks: 6,  type: 'break' },
    { name: '2026 春学期', startDate: '2026-03-02', weeks: 18, type: 'term' },
    { name: '2026 暑学期', startDate: '2026-07-06', weeks: 4,  type: 'term' },
    { name: '2026 暑假',   startDate: '2026-08-03', weeks: 6,  type: 'break' },
    { name: '2026 秋学期', startDate: '2026-09-14', weeks: 18, type: 'term' },
    { name: '2027 寒假',   startDate: '2027-01-18', weeks: 4,  type: 'break' },
    { name: '2027 春学期', startDate: '2027-02-15', weeks: 18, type: 'term' },
    { name: '2027 暑学期', startDate: '2027-06-21', weeks: 4,  type: 'term' },
    { name: '2027 暑假',   startDate: '2027-07-19', weeks: 4,  type: 'break' }
  ].map(t => Object.freeze(t)));

  const presetShanghaitech = () => SHANGHAITECH_2025_2027.map(t => ({ ...t }));
  const defaultTerms = presetShanghaitech;
  const defaultCalendar = () => ({ enabled: true, terms: defaultTerms() });

  function sameTerms(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      const x = a[i], y = b[i];
      if (!x || !y || x.name !== y.name || x.startDate !== y.startDate || x.weeks !== y.weeks || x.type !== y.type) return false;
    }
    return true;
  }
  const isDefault = cal => !!cal && cal.enabled === true && sameTerms(cal.terms, SHANGHAITECH_2025_2027);

  function validateTerm(t) {
    if (!t || typeof t !== 'object' || Array.isArray(t)
      || typeof t.name !== 'string' || !t.name.trim() || t.name.trim().length > 40
      || !validDate(t.startDate)
      || !Number.isInteger(t.weeks) || t.weeks < 1 || t.weeks > 60
      || (t.type !== 'term' && t.type !== 'break')) {
      throw Error('校历学期或假期格式有误。');
    }
    return { name: t.name.trim(), startDate: monday(t.startDate), weeks: t.weeks, type: t.type };
  }

  function validateCalendar(input) {
    if (input === undefined) return undefined;
    if (!input || typeof input !== 'object' || Array.isArray(input)
      || typeof input.enabled !== 'boolean'
      || !Array.isArray(input.terms) || input.terms.length > 200) {
      throw Error('校历设置格式有误。');
    }
    const terms = input.terms.map(validateTerm);
    const normalized = { enabled: input.enabled, terms };
    return isDefault(normalized) ? undefined : normalized;
  }

  function resolveCalendar(source) {
    if (!source) return defaultCalendar();
    if (Array.isArray(source)) return { enabled: true, terms: source.map(t => ({ ...t })) };
    if (Object.hasOwn(source, 'academicCalendar') || Array.isArray(source.tasks)) {
      if (source.academicCalendar === undefined) return defaultCalendar();
      return {
        enabled: source.academicCalendar.enabled !== false,
        terms: Array.isArray(source.academicCalendar.terms) ? source.academicCalendar.terms.map(t => ({ ...t })) : []
      };
    }
    return {
      enabled: source.enabled !== false,
      terms: Array.isArray(source.terms) ? source.terms.map(t => ({ ...t })) : []
    };
  }

  function shortTermName(name) {
    const trimmed = String(name || '').trim();
    const stripped = trimmed.replace(/^\d{4}\s+/, '');
    return stripped || trimmed;
  }

  function termEndDate(startDate, weeks) {
    if (!validDate(startDate) || !Number.isInteger(weeks) || weeks < 1) return '';
    return shift(monday(startDate), weeks * 7 - 1);
  }

  function nextTermStartDate(terms, fallbackDate = dateKey()) {
    let latestEnd = '';
    for (const t of terms || []) {
      const end = termEndDate(t?.startDate, t?.weeks);
      if (end && end > latestEnd) latestEnd = end;
    }
    if (latestEnd) return shift(latestEnd, 1);
    return validDate(fallbackDate) ? monday(fallbackDate) : monday(dateKey());
  }

  function getAcademicWeek(dateInput, calendarOrPlan) {
    const raw = typeof dateInput === 'string' ? dateInput.slice(0, 10) : '';
    if (!validDate(raw)) return null;
    const cal = resolveCalendar(calendarOrPlan);
    if (!cal.enabled || !cal.terms.length) return null;
    const targetMonday = monday(raw);
    let match = null;
    for (const term of cal.terms) {
      if (!term || typeof term.name !== 'string' || !term.name.trim()
        || !validDate(term.startDate) || !Number.isInteger(term.weeks) || term.weeks < 1) continue;
      const start = monday(term.startDate);
      const diff = daysBetween(start, targetMonday);
      const week = Math.floor(diff / 7) + 1;
      if (week < 1 || week > term.weeks) continue;
      if (!match || start >= match.startDate) {
        const end = shift(start, term.weeks * 7 - 1);
        const type = term.type === 'break' ? 'break' : 'term';
        const name = term.name.trim();
        const shortName = shortTermName(name);
        const isLastTwoWeeks = type === 'term' && term.weeks >= 2 && week > term.weeks - 2;
        match = {
          name,
          shortName,
          type,
          week,
          totalWeeks: term.weeks,
          startDate: start,
          endDate: end,
          weekStart: targetMonday,
          weekEnd: shift(targetMonday, 6),
          isLastTwoWeeks,
          label: `${shortName} · 第${week}周`,
          tooltip: `${name} · 第${week}/${term.weeks}周（${start} 至 ${end}）`
        };
      }
    }
    return match;
  }

  return {
    SHANGHAITECH_2025_2027,
    presetShanghaitech,
    defaultTerms,
    defaultCalendar,
    sameTerms,
    isDefault,
    validateTerm,
    validateCalendar,
    resolveCalendar,
    shortTermName,
    termEndDate,
    nextTermStartDate,
    getAcademicWeek,
    monday,
    validDate,
    shift,
    daysBetween
  };
})();
if (typeof module === 'object') module.exports = AcademicWeeks;
