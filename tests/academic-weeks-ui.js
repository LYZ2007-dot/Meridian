'use strict';
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium, devices } = require('playwright');
const { setPlan, weekPlan } = require('./week-plan');

const desktopUrl = pathToFileURL(path.resolve(__dirname, '../Meridian.html')).href;
const mobileUrl = pathToFileURL(path.resolve(__dirname, '../ios/Zhaomu/Web/index.html')).href;
const dest = process.env.SHIYU_TEST || os.tmpdir();
const key = 'shiyu.planner.v1';
const dec23 = new Date('2026-12-23T10:00:00+08:00');

async function testDesktop(browser) {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 920 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai'
  });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  try {
    await page.addInitScript(() => {
      window.__SHIYU_DESKTOP__ = true;
      window.chrome.webview = { hostObjects: { sync: {} }, addEventListener() {}, postMessage() {} };
    });
    await page.clock.setFixedTime(dec23);
    await page.goto(desktopUrl);
    await setPlan(page, weekPlan('2026-12-21'));

    // Default shows ShanghaiTech 2026 秋学期 第15周 on 2026-12-23.
    const badge = page.locator('#academicWeek');
    await badge.waitFor({ state: 'visible' });
    assert.equal((await badge.textContent()).trim(), '秋学期 · 第15周');
    assert.equal(await badge.getAttribute('data-kind'), 'term');
    assert.match(await badge.getAttribute('title'), /2026 秋学期.*15\/18.*2026-09-14 至 2027-01-17/);
    await page.screenshot({ path: path.join(dest, 'academic-desktop-w15.png') });

    // Jump forward 4 weeks to 2027-01-18 -> 2027 寒假 第1周 (break styling).
    for (let i = 0; i < 4; i++) await page.click('#next');
    assert.equal((await badge.textContent()).trim(), '寒假 · 第1周');
    assert.equal(await badge.getAttribute('data-kind'), 'break');
    await page.screenshot({ path: path.join(dest, 'academic-desktop-break.png') });

    // Back to today (2026-12-23) and click badge to open settings with academic editor expanded.
    await page.click('#today');
    assert.equal((await badge.textContent()).trim(), '秋学期 · 第15周');
    await badge.click();
    await page.locator('#academicPanel').waitFor({ state: 'visible' });
    assert.equal(await page.locator('.academic-row').count(), 10);
    await page.screenshot({ path: path.join(dest, 'academic-desktop-settings.png') });

    // Toggle off -> immediately hides badge and persists after reload.
    await page.locator('#academicEnabled').uncheck();
    assert.equal(await badge.isVisible(), false);
    await page.click('#settings .primary');
    await page.reload();
    assert.equal(await badge.isVisible(), false);
    assert.equal((await page.evaluate(k => JSON.parse(localStorage.getItem(k)).academicCalendar.enabled, key)), false);

    // Re-enable, clear preset, and add a custom school term with non-Monday start date (2026-12-09 Wed -> 2026-12-07 Mon).
    await page.click('#settingsBtn');
    await page.locator('#academicEnabled').check();
    await page.click('#toggleAcademicEditor');
    await page.click('#clearAcademic');
    assert.equal(await page.locator('.academic-row').count(), 0);
    assert.equal(await badge.isVisible(), false);

    await page.click('#addTerm');
    const row = page.locator('.academic-row').first();
    await row.locator('[data-field="name"]').fill('自定义秋学期');
    await row.locator('[data-field="name"]').dispatchEvent('change');
    await row.locator('[data-field="startDate"]').fill('2026-12-09');
    await row.locator('[data-field="startDate"]').dispatchEvent('change');
    await row.locator('[data-field="weeks"]').fill('12');
    await row.locator('[data-field="weeks"]').dispatchEvent('change');

    // Non-Monday 2026-12-09 aligned to Monday 2026-12-07 -> 2026-12-23 is week 3.
    assert.equal(await row.locator('[data-field="startDate"]').inputValue(), '2026-12-07');
    assert.equal((await badge.textContent()).trim(), '自定义秋学期 · 第3周');
    await page.click('#settings .primary');

    // Reload and verify persistence.
    await page.reload();
    await badge.waitFor({ state: 'visible' });
    assert.equal((await badge.textContent()).trim(), '自定义秋学期 · 第3周');
    const persisted = await page.evaluate(k => JSON.parse(localStorage.getItem(k)).academicCalendar, key);
    assert.deepEqual(persisted, {
      enabled: true,
      terms: [{ name: '自定义秋学期', startDate: '2026-12-07', weeks: 12, type: 'term' }]
    });

    // Restore ShanghaiTech preset -> canonical omission in plan.json and immediate 第15周 display.
    await badge.click();
    await page.click('#loadShtech');
    assert.equal((await badge.textContent()).trim(), '秋学期 · 第15周');
    assert.equal(await page.locator('.academic-row').count(), 10);
    assert.equal(await page.evaluate(k => Object.hasOwn(JSON.parse(localStorage.getItem(k)), 'academicCalendar'), key), false);

    assert.deepEqual(errors, []);
    console.log('PASS 桌面端校历周数默认显示、寒假样式、开关隐藏、自定义编辑自动对齐周一、持久化与预设还原');
  } finally {
    await page.close();
  }
}

async function testMobile(browser) {
  const phone = {
    ...devices['iPhone 13'],
    viewport: { width: 390, height: 844 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    deviceScaleFactor: 1
  };
  const page = await browser.newPage(phone);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  try {
    await page.clock.setFixedTime(dec23);
    await page.goto(mobileUrl);
    await setPlan(page, weekPlan('2026-12-21'));

    const badge = page.locator('#academicWeek');
    await badge.waitFor({ state: 'visible' });
    assert.equal((await badge.textContent()).trim(), '秋学期 · 第15周');
    assert.equal(await badge.getAttribute('data-kind'), 'term');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), '手机端横向溢出');
    await page.screenshot({ path: path.join(dest, 'academic-mobile-w15.png') });

    // Disable in settings -> immediately hidden and persisted.
    await page.locator('#settings').tap();
    await page.locator('#academicEnabled').uncheck();
    await page.locator('#sheetCancel').tap();
    assert.equal(await badge.count(), 0);
    await page.reload();
    assert.equal(await badge.count(), 0);

    // Re-enable and configure custom school term on mobile.
    await page.locator('#settings').tap();
    await page.locator('#academicEnabled').check();
    await page.locator('[data-action="academic"]').tap();
    await page.locator('[data-action="clearAcademic"]').tap();
    await page.locator('[data-action="addTerm"]').tap();
    await page.locator('#termName').fill('演示校历');
    await page.locator('#termStart').fill('2026-12-09');
    await page.locator('#termWeeks').fill('10');
    await page.locator('#sheetSave').tap();
    await page.locator('#sheetCancel').tap();

    await badge.waitFor({ state: 'visible' });
    assert.equal((await badge.textContent()).trim(), '演示校历 · 第3周');
    await page.reload();
    await badge.waitFor({ state: 'visible' });
    assert.equal((await badge.textContent()).trim(), '演示校历 · 第3周');

    // Tap badge to restore ShanghaiTech preset.
    await badge.tap();
    await page.locator('[data-action="loadShtech"]').tap();
    await page.locator('#sheetCancel').tap();
    assert.equal((await badge.textContent()).trim(), '秋学期 · 第15周');
    assert.equal(await page.evaluate(k => Object.hasOwn(JSON.parse(localStorage.getItem(k)), 'academicCalendar'), key), false);

    assert.deepEqual(errors, []);
    console.log('PASS 手机端校历周数默认显示、无溢出、开关隐藏、自定义编辑与持久化、预设还原');
  } finally {
    await page.close();
  }
}

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    await testDesktop(browser);
    await testMobile(browser);
  } finally {
    await browser.close();
  }
})().catch(e => {
  console.error(e);
  process.exit(1);
});
