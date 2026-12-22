'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const AW = require('../src/academic-weeks.js');

test('内置上海科技大学 2025-2027 学年校历 10 个区间边界与周数完全精确', () => {
  const preset = AW.presetShanghaitech();
  assert.equal(preset.length, 10);

  // Every preset term starts on Monday and is contiguous with the next term.
  for (let i = 0; i < preset.length; i++) {
    const t = preset[i];
    assert.equal(AW.monday(t.startDate), t.startDate, `${t.name} 起始日应为周一`);
    if (i > 0) {
      const prevEnd = AW.termEndDate(preset[i - 1].startDate, preset[i - 1].weeks);
      assert.equal(AW.shift(prevEnd, 1), t.startDate, `${preset[i - 1].name} 与 ${t.name} 应无缝衔接`);
    }
  }

  // Outside configured range returns null gracefully.
  assert.equal(AW.getAcademicWeek('2025-09-14'), null);
  assert.equal(AW.getAcademicWeek('2027-08-16'), null);
  assert.equal(AW.getAcademicWeek('invalid-date'), null);

  const cases = [
    // 2025-2026 学年
    ['2025-09-15', '2025 秋学期', 'term', 1, 18, false, '秋学期 · 第1周'],
    ['2025-09-21', '2025 秋学期', 'term', 1, 18, false, '秋学期 · 第1周'],
    ['2026-01-05', '2025 秋学期', 'term', 17, 18, true, '秋学期 · 第17周'],
    ['2026-01-18', '2025 秋学期', 'term', 18, 18, true, '秋学期 · 第18周'],
    ['2026-01-19', '2026 寒假', 'break', 1, 6, false, '寒假 · 第1周'],
    ['2026-03-01', '2026 寒假', 'break', 6, 6, false, '寒假 · 第6周'],
    ['2026-03-02', '2026 春学期', 'term', 1, 18, false, '春学期 · 第1周'],
    ['2026-06-22', '2026 春学期', 'term', 17, 18, true, '春学期 · 第17周'],
    ['2026-07-05', '2026 春学期', 'term', 18, 18, true, '春学期 · 第18周'],
    ['2026-07-06', '2026 暑学期', 'term', 1, 4, false, '暑学期 · 第1周'],
    ['2026-08-02', '2026 暑学期', 'term', 4, 4, true, '暑学期 · 第4周'],
    ['2026-08-03', '2026 暑假', 'break', 1, 6, false, '暑假 · 第1周'],
    ['2026-09-13', '2026 暑假', 'break', 6, 6, false, '暑假 · 第6周'],
    // 2026-2027 学年
    ['2026-09-14', '2026 秋学期', 'term', 1, 18, false, '秋学期 · 第1周'],
    ['2026-12-21', '2026 秋学期', 'term', 15, 18, false, '秋学期 · 第15周'],
    ['2026-12-23', '2026 秋学期', 'term', 15, 18, false, '秋学期 · 第15周'],
    ['2026-12-27', '2026 秋学期', 'term', 15, 18, false, '秋学期 · 第15周'],
    ['2027-01-04', '2026 秋学期', 'term', 17, 18, true, '秋学期 · 第17周'],
    ['2027-01-17', '2026 秋学期', 'term', 18, 18, true, '秋学期 · 第18周'],
    ['2027-01-18', '2027 寒假', 'break', 1, 4, false, '寒假 · 第1周'],
    ['2027-02-14', '2027 寒假', 'break', 4, 4, false, '寒假 · 第4周'],
    ['2027-02-15', '2027 春学期', 'term', 1, 18, false, '春学期 · 第1周'],
    ['2027-06-07', '2027 春学期', 'term', 17, 18, true, '春学期 · 第17周'],
    ['2027-06-20', '2027 春学期', 'term', 18, 18, true, '春学期 · 第18周'],
    ['2027-06-21', '2027 暑学期', 'term', 1, 4, false, '暑学期 · 第1周'],
    ['2027-07-18', '2027 暑学期', 'term', 4, 4, true, '暑学期 · 第4周'],
    ['2027-07-19', '2027 暑假', 'break', 1, 4, false, '暑假 · 第1周'],
    ['2027-08-15', '2027 暑假', 'break', 4, 4, false, '暑假 · 第4周']
  ];

  for (const [date, name, type, week, totalWeeks, isLastTwoWeeks, label] of cases) {
    const info = AW.getAcademicWeek(date);
    assert.ok(info, `${date} 应命中 ${name}`);
    assert.equal(info.name, name, date);
    assert.equal(info.type, type, date);
    assert.equal(info.week, week, date);
    assert.equal(info.totalWeeks, totalWeeks, date);
    assert.equal(info.isLastTwoWeeks, isLastTwoWeeks, date);
    assert.equal(info.label, label, date);
    assert.ok(info.tooltip.includes(name) && info.tooltip.includes(`${week}/${totalWeeks}`), date);
  }
});

test('非周一的 startDate 自动对齐至该周周一，自定义学校与关闭开关均正确生效', () => {
  // 2026-09-16 is Wednesday -> aligns to Monday 2026-09-14.
  const custom = {
    enabled: true,
    terms: [{ name: '第一学期', startDate: '2026-09-16', weeks: 16, type: 'term' }]
  };
  const mon = AW.getAcademicWeek('2026-09-14', custom);
  assert.equal(mon.week, 1);
  assert.equal(mon.startDate, '2026-09-14');
  assert.equal(mon.endDate, '2027-01-03');
  assert.equal(mon.label, '第一学期 · 第1周');

  const dec23 = AW.getAcademicWeek('2026-12-23', custom);
  assert.equal(dec23.week, 15);
  assert.equal(dec23.isLastTwoWeeks, true);

  // Disabled returns null even when date is inside a configured term.
  assert.equal(AW.getAcademicWeek('2026-12-23', { ...custom, enabled: false }), null);
  // Empty term list returns null.
  assert.equal(AW.getAcademicWeek('2026-12-23', { enabled: true, terms: [] }), null);
  // nextTermStartDate picks the Monday after the latest configured term.
  assert.equal(AW.nextTermStartDate(AW.presetShanghaitech()), '2027-08-16');
  assert.equal(AW.nextTermStartDate([], '2026-12-23'), '2026-12-21');
});

test('校历校验与规范化对齐周一、省略默认配置并拒绝非法值', () => {
  assert.equal(AW.validateCalendar(undefined), undefined);
  assert.equal(AW.validateCalendar(AW.defaultCalendar()), undefined);

  const normalized = AW.validateCalendar({
    enabled: true,
    terms: [{ name: '  春季学期  ', startDate: '2026-03-04', weeks: 16, type: 'term' }]
  });
  assert.deepEqual(normalized, {
    enabled: true,
    terms: [{ name: '春季学期', startDate: '2026-03-02', weeks: 16, type: 'term' }]
  });

  const disabledDefault = AW.validateCalendar({ enabled: false, terms: AW.presetShanghaitech() });
  assert.equal(disabledDefault.enabled, false);
  assert.equal(disabledDefault.terms.length, 10);

  for (const bad of [
    null,
    [],
    { enabled: 'yes', terms: [] },
    { enabled: true, terms: 'bad' },
    { enabled: true, terms: [{ name: '   ', startDate: '2026-09-14', weeks: 18, type: 'term' }] },
    { enabled: true, terms: [{ name: '坏日期', startDate: '2026-02-29', weeks: 18, type: 'term' }] },
    { enabled: true, terms: [{ name: '零周', startDate: '2026-09-14', weeks: 0, type: 'term' }] },
    { enabled: true, terms: [{ name: '超长', startDate: '2026-09-14', weeks: 61, type: 'term' }] },
    { enabled: true, terms: [{ name: '未知类型', startDate: '2026-09-14', weeks: 18, type: 'exam' }] }
  ]) {
    assert.throws(() => AW.validateCalendar(bad));
  }
});
