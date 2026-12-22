'use strict';
const { chromium, devices } = require('playwright');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { setPlan, weekPlan } = require('./week-plan');

const desktopUrl = pathToFileURL(path.resolve(__dirname, '../Meridian.html')).href;
const mobileUrl = pathToFileURL(path.resolve(__dirname, '../ios/Zhaomu/Web/index.html')).href;
const outDir = process.env.SHIYU_TEST || os.tmpdir();

async function checkDesktop(browser) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 }, locale: 'zh-CN' });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  try {
    await page.addInitScript(() => {
      window.__SHIYU_DESKTOP__ = true;
      window.chrome.webview = { hostObjects: { sync: {} }, addEventListener() {}, postMessage() {} };
    });
    // 2026-12-22 (冬至) & 2026-12-24 (平安夜) & 2026-12-25 (圣诞节) week
    await page.clock.setFixedTime(new Date(2026, 11, 22, 10, 0));
    await page.goto(desktopUrl);
    await setPlan(page, weekPlan());
    await page.evaluate(() => document.fonts.ready);

    // Assert 冬至 (term), 平安夜 & 圣诞节 (festival) rendered with distinct classes & visual styles
    const dec22 = page.locator('.date-head[data-jump="2026-12-22"]');
    const dec24 = page.locator('.date-head[data-jump="2026-12-24"]');
    const dec25 = page.locator('.date-head[data-jump="2026-12-25"]');

    assert.equal(await dec22.locator('.cal-mark.is-term').count(), 1);
    assert.equal(await dec22.locator('.cal-mark.is-term').textContent(), '冬至');
    assert.equal(await dec22.locator('.cal-mark.is-festival').count(), 0);
    assert.match(await dec22.getAttribute('title'), /节气：冬至/);

    assert.equal(await dec24.locator('.cal-mark.is-festival').textContent(), '平安夜');
    assert.equal(await dec25.locator('.cal-mark.is-festival').count(), 1);
    assert.equal(await dec25.locator('.cal-mark.is-festival').textContent(), '圣诞节');
    assert.equal(await dec25.locator('.cal-mark.is-term').count(), 0);
    assert.match(await dec25.getAttribute('title'), /圣诞节/);

    // Verify visually distinct computed styles between festival and solar term
    const styles = await page.evaluate(() => {
      const term = document.querySelector('[data-jump="2026-12-22"] .cal-mark.is-term');
      const fest = document.querySelector('[data-jump="2026-12-25"] .cal-mark.is-festival');
      const ts = getComputedStyle(term), fs = getComputedStyle(fest);
      const tBefore = getComputedStyle(term, '::before');
      return {
        termColor: ts.color, festColor: fs.color,
        termBg: ts.backgroundColor, festBg: fs.backgroundColor,
        termRadius: ts.borderRadius, festRadius: fs.borderRadius,
        termDotContent: tBefore.content
      };
    });
    assert.notEqual(styles.termColor, styles.festColor, '节气与节日文字颜色应有区分');
    assert.notEqual(styles.termBg, styles.festBg, '节气与节日背景色应有区分');
    assert.notEqual(styles.termRadius, styles.festRadius, '节气与节日胶囊/描边圆角应有区分');
    assert.equal(styles.termDotContent, '""', '节气应有独立圆点装饰');

    // Verify header alignment and zero overflow across themes & widths
    for (const theme of ['paper', 'clear', 'focus', 'blue']) {
      await page.evaluate(t => {
        const p = JSON.parse(localStorage.getItem('shiyu.planner.v1'));
        p.theme = t;
        localStorage.setItem('shiyu.planner.v1', JSON.stringify(p));
      }, theme);
      await page.reload();
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(100);

      for (const width of [1440, 1024, 830]) {
        await page.setViewportSize({ width, height: 920 });
        await page.waitForTimeout(60);
        const check = await page.evaluate(() => {
          const head = document.querySelector('#weekhead');
          const heads = [...document.querySelectorAll('.date-head')];
          const cols = [...document.querySelectorAll('.column')];
          const hr = head.getBoundingClientRect();
          const bTops = heads.map(h => h.querySelector('b').getBoundingClientRect().top);
          const maxTopDiff = Math.max(...bTops) - Math.min(...bTops);
          const colAligned = heads.every((h, i) => Math.abs(h.getBoundingClientRect().left - cols[i].getBoundingClientRect().left) < 1.5);
          const marksFit = [...document.querySelectorAll('.cal-mark')].every(m => {
            const s = getComputedStyle(m);
            if (s.display === 'none') return true;
            const mr = m.getBoundingClientRect();
            const br = m.closest('.date-head').getBoundingClientRect();
            return mr.left >= br.left - 1 && mr.right <= br.right + 1 && mr.top >= hr.top - 1 && mr.bottom <= hr.bottom + 1;
          });
          return { maxTopDiff, colAligned, marksFit, scrollOverflow: head.scrollWidth > head.clientWidth + 1 };
        });
        assert.ok(check.colAligned, `${theme}@${width} 表头与时间列应对齐`);
        assert.ok(check.marksFit, `${theme}@${width} 节气/节日标签不应溢出表头单元`);
        assert.equal(check.scrollOverflow, false, `${theme}@${width} 表头不应横向溢出`);
        assert.ok(check.maxTopDiff <= 2, `${theme}@${width} 日期数字基线应保持齐平 (diff=${check.maxTopDiff})`);
      }

      await page.setViewportSize({ width: 1440, height: 920 });
      await page.waitForTimeout(80);
      await page.screenshot({ path: path.join(outDir, `festivals-desktop-${theme}.png`) });
    }

    // Switch back to paper and verify 国庆节 week (2026-10-01) and co-occurrence week (2026-06-21 父亲节 + 夏至)
    await page.evaluate(() => {
      const p = JSON.parse(localStorage.getItem('shiyu.planner.v1'));
      p.theme = 'paper';
      localStorage.setItem('shiyu.planner.v1', JSON.stringify(p));
    });
    await page.reload();
    await page.evaluate(() => jump('2026-10-01', 7));
    const oct1 = page.locator('.date-head[data-jump="2026-10-01"]');
    assert.equal(await oct1.locator('.cal-mark.is-festival').textContent(), '国庆节');
    assert.match(await oct1.getAttribute('title'), /国庆节/);
    await page.screenshot({ path: path.join(outDir, 'festivals-desktop-oct1.png') });

    await page.evaluate(() => jump('2026-06-21', 7));
    const jun19 = page.locator('.date-head[data-jump="2026-06-19"]');
    const jun21 = page.locator('.date-head[data-jump="2026-06-21"]');
    assert.equal(await jun19.locator('.cal-mark.is-festival').textContent(), '端午节');
    assert.equal(await jun21.locator('.cal-mark.is-festival').textContent(), '父亲节');
    assert.equal(await jun21.locator('.cal-mark.is-term').textContent(), '夏至');
    assert.match(await jun21.getAttribute('title'), /父亲节 · 节气：夏至/);
    await page.screenshot({ path: path.join(outDir, 'festivals-desktop-cooccur.png') });

    // Also screenshot narrow 1024px & 830px in paper theme on winter solstice/Christmas week
    await page.evaluate(() => jump('2026-12-22', 7));
    await page.setViewportSize({ width: 1024, height: 800 });
    await page.waitForTimeout(80);
    await page.screenshot({ path: path.join(outDir, 'festivals-desktop-1024.png') });
    await page.setViewportSize({ width: 830, height: 800 });
    await page.waitForTimeout(80);
    await page.screenshot({ path: path.join(outDir, 'festivals-desktop-830.png') });

    assert.deepEqual(errors, []);
    console.log('PASS 桌面端节日与二十四节气表头渲染、区分样式、对齐及多主题/多宽度校验');
  } finally {
    await page.close();
  }
}

async function checkMobile(browser) {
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
    await page.clock.setFixedTime(new Date('2026-12-22T10:00:00+08:00'));
    await page.goto(mobileUrl);
    await page.evaluate(() => document.fonts.ready);

    // Weekbar shows 冬至 (term), 平安夜 & 圣诞节 (festival)
    const d22 = page.locator('[data-day="2026-12-22"]');
    const d25 = page.locator('[data-day="2026-12-25"]');
    assert.equal(await d22.locator('.cal-tag.is-term').textContent(), '冬至');
    assert.equal(await d25.locator('.cal-tag.is-festival').textContent(), '圣诞节');
    assert.equal(await page.locator('.day-cal-marks .cal-mark.is-term').textContent(), '冬至');

    // Distinct colors & styles on mobile
    const styles = await page.evaluate(() => {
      const term = document.querySelector('[data-day="2026-12-22"] .cal-tag.is-term');
      const fest = document.querySelector('[data-day="2026-12-25"] .cal-tag.is-festival');
      const ts = getComputedStyle(term), fs = getComputedStyle(fest);
      return { termColor: ts.color, festColor: fs.color, termRadius: ts.borderRadius, festRadius: fs.borderRadius };
    });
    assert.notEqual(styles.termColor, styles.festColor);
    assert.notEqual(styles.termRadius, styles.festRadius);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), '390px 不应横向溢出');
    await page.screenshot({ path: path.join(outDir, 'festivals-mobile-dec22.png') });

    // Tap 圣诞节 (12-25) and verify day heading badge
    await d25.tap();
    assert.equal(await page.locator('.day-cal-marks .cal-mark.is-festival').textContent(), '圣诞节');

    // Navigate to 2026-06-21 (父亲节 + 夏至) and verify both badges show in day-cal-marks
    await page.evaluate(() => Mobile.goDay('2026-06-21'));
    assert.equal(await page.locator('.day-cal-marks .cal-mark.is-festival').textContent(), '父亲节');
    assert.equal(await page.locator('.day-cal-marks .cal-mark.is-term').textContent(), '夏至');
    await page.screenshot({ path: path.join(outDir, 'festivals-mobile-cooccur.png') });

    // Small screen 320x568 check
    await page.setViewportSize({ width: 320, height: 568 });
    await page.waitForTimeout(60);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), '320px 不应横向溢出');
    await page.screenshot({ path: path.join(outDir, 'festivals-mobile-320.png') });

    assert.deepEqual(errors, []);
    console.log('PASS 手机端周栏与当日表头节日/节气渲染、区分样式、同日重合及小屏无溢出校验');
  } finally {
    await page.close();
  }
}

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    await checkDesktop(browser);
    await checkMobile(browser);
  } finally {
    await browser.close();
  }
})().catch(e => {
  console.error(e);
  process.exit(1);
});
