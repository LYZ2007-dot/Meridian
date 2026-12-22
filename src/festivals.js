'use strict';
// Offline Chinese festivals (Gregorian + Lunar via GB/T 33661-2017) and 24 solar terms (UTC+8).
const Festivals = (() => {
  const RAD = Math.PI / 180;
  const pad = n => String(n).padStart(2, '0');
  const norm360 = x => ((x % 360) + 360) % 360;

  // Espenak & Meeus polynomial approximation of Delta T (TT - UT) in seconds.
  function deltaT(y) {
    if (y >= 2005 && y < 2050) {
      const u = y - 2000;
      return 62.92 + 0.32217 * u + 0.005589 * u * u;
    }
    if (y >= 1986 && y < 2005) {
      const u = y - 2000;
      return 63.86 + 0.3345 * u - 0.060374 * u * u + 0.0017275 * u ** 3
        + 0.000651814 * u ** 4 + 0.00002373599 * u ** 5;
    }
    if (y >= 2050 && y <= 2150) {
      return -20 + 32 * ((y - 1820) / 100) ** 2 - 0.5628 * (2150 - y);
    }
    return 64 + 60 * ((y - 2000) / 100);
  }

  // Main VSOP87D Earth heliocentric longitude terms (Meeus Appendix III), precision < 1 min.
  const L0 = [
    [175347046, 0, 0], [3341656, 4.6692568, 6283.07585], [34894, 4.6261, 12566.1517],
    [3497, 2.7441, 5753.3849], [3418, 2.8289, 3.5231], [3136, 3.6277, 77713.7715],
    [2676, 4.4181, 7860.4194], [2343, 6.1352, 3930.2097], [1324, 0.7425, 11506.7698],
    [1273, 2.0371, 529.691], [1199, 1.1096, 1577.3435], [990, 5.233, 5884.927],
    [902, 2.045, 26.298], [857, 3.508, 398.149], [780, 1.179, 5223.694],
    [753, 2.533, 5507.553], [505, 4.583, 18849.228], [492, 4.205, 775.523],
    [357, 2.92, 0.067], [317, 5.849, 11790.629], [284, 1.899, 796.298],
    [271, 0.315, 10977.079], [243, 0.345, 5486.778], [206, 4.806, 2544.314],
    [205, 1.869, 5573.143], [202, 2.458, 6069.777], [156, 0.833, 213.299],
    [132, 3.411, 2942.463], [126, 1.083, 20.775], [115, 0.645, 0.98]
  ];
  const L1 = [
    [628331966747, 0, 0], [206059, 2.678235, 6283.07585], [4303, 2.6351, 12566.1517],
    [425, 1.59, 3.523], [119, 5.796, 26.298], [109, 2.966, 1577.344],
    [93, 2.59, 18849.23], [72, 1.14, 529.69], [68, 1.87, 398.15],
    [67, 4.41, 5507.55], [59, 2.89, 5223.69], [56, 2.17, 155.42], [45, 0.4, 796.3]
  ];
  const L2 = [
    [52919, 0, 0], [8720, 1.0721, 6283.0758], [309, 0.867, 12566.152],
    [27, 0.05, 3.52], [16, 5.19, 26.3], [16, 3.68, 155.42]
  ];
  const L3 = [[289, 5.844, 6283.076], [35, 0, 0], [17, 5.49, 12566.15]];
  const L4 = [[114, 3.142, 0], [8, 4.13, 6283.08]];
  const L5 = [[1, 3.14, 0]];

  const PLANET_ARGS = [
    [299.77, 0.107408, -0.009173, 0.000325], [251.88, 0.016321, 0, 0.000165],
    [251.83, 26.651886, 0, 0.000164], [349.42, 36.412478, 0, 0.000126],
    [84.66, 18.206239, 0, 0.000110], [141.74, 53.303771, 0, 0.000062],
    [207.14, 2.453732, 0, 0.000060], [154.84, 7.306860, 0, 0.000056],
    [34.52, 27.261239, 0, 0.000047], [207.19, 0.121824, 0, 0.000042],
    [291.34, 1.844379, 0, 0.000040], [161.72, 24.198154, 0, 0.000037],
    [239.56, 25.513099, 0, 0.000035], [331.55, 3.592518, 0, 0.000023]
  ];

  // Ordered from 小寒 (285 deg, Jan) through 冬至 (270 deg, Dec) within a Gregorian year.
  const TERM_NAMES = [
    '小寒', '大寒', '立春', '雨水', '惊蛰', '春分',
    '清明', '谷雨', '立夏', '小满', '芒种', '夏至',
    '小暑', '大暑', '立秋', '处暑', '白露', '秋分',
    '寒露', '霜降', '立冬', '小雪', '大雪', '冬至'
  ];

  const SOLAR_FIXED = {
    '01-01': '元旦',
    '02-14': '情人节',
    '03-08': '妇女节',
    '03-12': '植树节',
    '04-01': '愚人节',
    '05-01': '劳动节',
    '05-04': '青年节',
    '06-01': '儿童节',
    '07-01': '建党节',
    '08-01': '建军节',
    '09-10': '教师节',
    '10-01': '国庆节',
    '10-31': '万圣夜',
    '11-01': '万圣节',
    '12-24': '平安夜',
    '12-25': '圣诞节'
  };

  const LUNAR_FIXED = {
    '1-1': '春节',
    '1-15': '元宵节',
    '2-2': '龙抬头',
    '5-5': '端午节',
    '7-7': '七夕',
    '7-15': '中元节',
    '8-15': '中秋节',
    '9-9': '重阳节',
    '12-8': '腊八节',
    '12-23': '小年'
  };

  function series(terms, tau) {
    let sum = 0;
    for (const [a, b, c] of terms) sum += a * Math.cos(b + c * tau);
    return sum;
  }

  // Apparent geocentric ecliptic longitude of the Sun (degrees).
  function sunApparentLon(jde) {
    const tau = (jde - 2451545.0) / 365250.0;
    const T = tau * 10;
    const L = (series(L0, tau) + series(L1, tau) * tau + series(L2, tau) * tau ** 2
      + series(L3, tau) * tau ** 3 + series(L4, tau) * tau ** 4 + series(L5, tau) * tau ** 5) / 1e8;
    const theta = norm360(L / RAD + 180) - 0.09033 / 3600;
    const Om = norm360(125.04452 - 1934.136261 * T) * RAD;
    const Ls = norm360(280.4665 + 36000.7698 * T) * RAD;
    const Lm = norm360(218.3165 + 481267.8813 * T) * RAD;
    const dPsi = (-17.20 * Math.sin(Om) - 1.32 * Math.sin(2 * Ls)
      - 0.23 * Math.sin(2 * Lm) + 0.21 * Math.sin(2 * Om)) / 3600;
    const M = norm360(357.52911 + 35999.05029 * T) * RAD;
    const R = 1.00014 - 0.01671 * Math.cos(M) - 0.00014 * Math.cos(2 * M);
    return norm360(theta + dPsi - 20.4898 / (3600 * R));
  }

  // Julian Day Number (integer) for a Gregorian date.
  function gregorianToJdn(y, m, d) {
    if (m <= 2) { y--; m += 12; }
    const A = Math.floor(y / 100);
    const B = 2 - A + Math.floor(A / 4);
    return Math.floor(365.25 * (y + 4716)) + Math.floor(30.6001 * (m + 1)) + d + B - 1524;
  }

  function jdnToIso(jdn) {
    let A = jdn;
    if (jdn >= 2299161) {
      const a = Math.floor((jdn - 1867216.25) / 36524.25);
      A = jdn + 1 + a - Math.floor(a / 4);
    }
    const B = A + 1524;
    const C = Math.floor((B - 122.1) / 365.25);
    const D = Math.floor(365.25 * C);
    const E = Math.floor((B - D) / 30.6001);
    const day = B - D - Math.floor(30.6001 * E);
    const month = E < 14 ? E - 1 : E - 13;
    const year = month > 2 ? C - 4716 : C - 4715;
    return `${year}-${pad(month)}-${pad(day)}`;
  }

  // Exact CST (UTC+8) Julian Day Number for a solar term of a Gregorian year.
  function solarTermCstJdn(year, deg) {
    const idx = norm360(deg - 285) / 15;
    let jde = 2451545.0 + (year - 2000) * 365.2422 + 5.0 + idx * 15.2184;
    for (let i = 0; i < 8; i++) {
      let diff = deg - sunApparentLon(jde);
      if (diff > 180) diff -= 360;
      if (diff < -180) diff += 360;
      jde += diff * 365.2422 / 360;
      if (Math.abs(diff) < 1e-7) break;
    }
    const jdUT = jde - deltaT(year + (idx + 0.5) / 24) / 86400;
    return Math.floor(jdUT + 8 / 24 + 0.5);
  }

  // Meeus Ch. 49 New Moon (朔) converted to CST (UTC+8) Julian Day Number.
  function newMoonCstJdn(k) {
    const T = k / 1236.85, T2 = T * T, T3 = T2 * T, T4 = T3 * T;
    let jde = 2451550.09766 + 29.530588861 * k + 0.00015437 * T2 - 0.000000150 * T3 + 0.00000000073 * T4;
    const E = 1 - 0.002516 * T - 0.0000074 * T2;
    const M = norm360(2.5534 + 29.10535670 * k - 0.0000014 * T2 - 0.00000011 * T3) * RAD;
    const Mp = norm360(201.5643 + 385.81693528 * k + 0.0107582 * T2 + 0.00001238 * T3 - 0.000000058 * T4) * RAD;
    const F = norm360(160.7108 + 390.67050284 * k - 0.0016118 * T2 - 0.00000227 * T3 + 0.000000011 * T4) * RAD;
    const Om = norm360(124.7746 - 1.56375588 * k + 0.0020672 * T2 + 0.00000215 * T3) * RAD;
    jde += -0.40720 * Math.sin(Mp) + 0.17241 * E * Math.sin(M) + 0.01608 * Math.sin(2 * Mp)
      + 0.01039 * Math.sin(2 * F) + 0.00739 * E * Math.sin(Mp - M) - 0.00514 * E * Math.sin(Mp + M)
      + 0.00208 * E * E * Math.sin(2 * M) - 0.00111 * Math.sin(Mp - 2 * F) - 0.00057 * Math.sin(Mp + 2 * F)
      + 0.00056 * E * Math.sin(2 * Mp + M) - 0.00042 * Math.sin(3 * Mp) + 0.00042 * E * Math.sin(M + 2 * F)
      + 0.00038 * E * Math.sin(M - 2 * F) - 0.00024 * E * Math.sin(2 * Mp - M) - 0.00017 * Math.sin(Om)
      - 0.00007 * Math.sin(Mp + 2 * M) + 0.00004 * Math.sin(2 * Mp - 2 * F) + 0.00004 * Math.sin(3 * M)
      + 0.00003 * Math.sin(Mp + M - 2 * F) + 0.00003 * Math.sin(2 * Mp + 2 * F)
      - 0.00003 * Math.sin(Mp + M + 2 * F) + 0.00003 * Math.sin(Mp - M + 2 * F)
      - 0.00002 * Math.sin(Mp - M - 2 * F) - 0.00002 * Math.sin(3 * Mp + M) + 0.00002 * Math.sin(4 * Mp);
    for (const [a, b, c, amp] of PLANET_ARGS) {
      jde += amp * Math.sin(norm360(a + b * k + c * T2) * RAD);
    }
    const jdUT = jde - deltaT(2000 + k / 12.3685) / 86400;
    return Math.floor(jdUT + 8 / 24 + 0.5);
  }

  const termCache = new Map();
  function solarTermsOfYear(year) {
    if (termCache.has(year)) return termCache.get(year);
    const map = new Map();
    for (let i = 0; i < 24; i++) {
      const deg = (285 + i * 15) % 360;
      map.set(jdnToIso(solarTermCstJdn(year, deg)), TERM_NAMES[i]);
    }
    termCache.set(year, map);
    return map;
  }

  // GB/T 33661-2017 lunar months for one Sui (Winter Solstice of wsYear to next Winter Solstice).
  const suiCache = new Map();
  function suiMonths(wsYear) {
    if (suiCache.has(wsYear)) return suiCache.get(wsYear);
    const ws0 = solarTermCstJdn(wsYear, 270);
    const ws1 = solarTermCstJdn(wsYear + 1, 270);
    let k = Math.floor((ws0 - 2451550) / 29.530588861);
    while (newMoonCstJdn(k + 1) <= ws0) k++;
    while (newMoonCstJdn(k) > ws0) k--;
    const nms = [newMoonCstJdn(k)];
    while (nms[nms.length - 1] <= ws1) {
      k++;
      nms.push(newMoonCstJdn(k));
    }
    const count = nms.length - 2;
    let leapIdx = -1;
    if (count === 13) {
      const majorTerms = [];
      for (let i = 0; i < 11; i++) {
        majorTerms.push(solarTermCstJdn(wsYear + 1, (300 + i * 30) % 360));
      }
      for (let i = 1; i < 13; i++) {
        const start = nms[i], end = nms[i + 1];
        if (!majorTerms.some(z => z >= start && z < end)) {
          leapIdx = i;
          break;
        }
      }
    }
    const months = [];
    let monthNum = 11;
    let lunarYear = wsYear;
    for (let i = 0; i < count; i++) {
      const isLeap = i === leapIdx;
      if (i > 0 && !isLeap) {
        monthNum = monthNum === 12 ? 1 : monthNum + 1;
        if (monthNum === 1) lunarYear = wsYear + 1;
      }
      months.push({ start: nms[i], end: nms[i + 1], year: lunarYear, month: monthNum, isLeap });
    }
    suiCache.set(wsYear, months);
    return months;
  }

  function jdnToLunar(jdn, approxYear) {
    for (const sy of [approxYear - 1, approxYear, approxYear + 1]) {
      const months = suiMonths(sy);
      if (jdn >= months[0].start && jdn < months[months.length - 1].end) {
        for (const mo of months) {
          if (jdn >= mo.start && jdn < mo.end) {
            return { year: mo.year, month: mo.month, day: jdn - mo.start + 1, isLeap: mo.isLeap };
          }
        }
      }
    }
    return null;
  }

  function parseIso(iso) {
    if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
    const y = Number(iso.slice(0, 4)), m = Number(iso.slice(5, 7)), d = Number(iso.slice(8, 10));
    if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
    const jdn = gregorianToJdn(y, m, d);
    if (jdnToIso(jdn) !== iso) return null;
    return { y, m, d, jdn };
  }

  function toLunar(iso) {
    const parsed = parseIso(iso);
    return parsed ? jdnToLunar(parsed.jdn, parsed.y) : null;
  }

  const dayCache = new Map();
  const EMPTY = Object.freeze({ festivals: [], solarTerm: null, items: [], title: '' });

  function forDate(iso) {
    if (dayCache.has(iso)) return dayCache.get(iso);
    const parsed = parseIso(iso);
    if (!parsed) return EMPTY;
    const { y, m, d, jdn } = parsed;
    const lunar = jdnToLunar(jdn, y);
    const nextLunar = jdnToLunar(jdn + 1, y);
    const solarTerm = solarTermsOfYear(y).get(iso) || null;
    const festivals = [];

    // Traditional lunar festivals (non-leap months only; 除夕 is always the eve of 正月初一).
    if (nextLunar && !nextLunar.isLeap && nextLunar.month === 1 && nextLunar.day === 1) {
      festivals.push('除夕');
    } else if (lunar && !lunar.isLeap) {
      const lunarName = LUNAR_FIXED[`${lunar.month}-${lunar.day}`];
      if (lunarName) festivals.push(lunarName);
    }

    // Fixed Gregorian festivals.
    const solarName = SOLAR_FIXED[iso.slice(5)];
    if (solarName) festivals.push(solarName);

    // Floating Gregorian festivals (0 = Sun .. 6 = Sat).
    const dow = (jdn + 1) % 7;
    if (m === 5 && dow === 0 && d >= 8 && d <= 14) festivals.push('母亲节');
    if (m === 6 && dow === 0 && d >= 15 && d <= 21) festivals.push('父亲节');
    if (m === 11 && dow === 4 && d >= 22 && d <= 28) festivals.push('感恩节');

    // Note: 清明 and 冬至 are solar terms and are never duplicated in festivals.
    const items = festivals.map(name => ({ name, kind: 'festival' }));
    if (solarTerm) items.push({ name: solarTerm, kind: 'term' });

    const parts = [...festivals];
    if (solarTerm) parts.push('节气：' + solarTerm);
    const result = { festivals, solarTerm, items, title: parts.join(' · ') };
    if (dayCache.size > 2000) dayCache.clear();
    dayCache.set(iso, result);
    return result;
  }

  return { forDate, solarTermsOfYear, toLunar, TERM_NAMES };
})();
if (typeof module === 'object') module.exports = Festivals;
