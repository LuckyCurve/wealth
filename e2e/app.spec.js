const {
  test, expect, LS_KEY, INDEX_URL,
  stubExternal, seed, waitReady, disableMotion, readAppState, sampleState, gotoAssets, openExpenseTable,
} = require('./fixtures');
// 长按守卫窗阈值：E2E 等它过期时轮询真实常量，不复制一个数字（复制必然漂移）
const { ui, date } = require('../logic.js');
const { AUTO_OPEN_GUARD_MS, TAG_PRESS_MS } = ui;

const holdPastTagPress = async (page) => {
  await page.evaluate(() => { window.__holdStart = performance.now(); });
  return expect
    .poll(() => page.evaluate(() => performance.now() - window.__holdStart), { message: `应已按住 ${TAG_PRESS_MS}ms` })
    .toBeGreaterThan(TAG_PRESS_MS);
};

const readStored = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key) || '{}'), LS_KEY);

const readState = readAppState;

const expectToast = (page, msg) =>
  expect(page.locator('#toast-area .toast', { hasText: msg })).toBeVisible();

/**
 * 以自定义存档起页。seed 只在首次导航生效（见 fixtures.seed 的 once 标记），
 * 所以必须在 goto 之前播种：先 goto 再改 localStorage 是无效的。
 * @param {object} opts.rates     覆盖汇率 { hkd, usd }
 * @param {boolean} opts.abortRates 让汇率请求失败（验证 fallback 分支）
 */
async function openWith(page, state, opts = {}) {
  await disableMotion(page);
  await stubExternal(page, opts.rates);
  await seed(page, state);
  // 必须在 goto 之前注册：汇率请求发生在首屏 DOMContentLoaded 里，
  // goto 之后才注册就赶不上，页面会拿到 stubExternal 的成功响应（于是永远走不到 fallback 分支）。
  if (opts.abortRates) await page.route('**/currency-api@latest/**', (route) => route.abort());
  await page.goto(INDEX_URL);
  await waitReady(page);
}

// 当月由真实日期决定：断言用的「当月 / 非当月」必须在运行时算，写死日期会在跨月后悄悄换成另一种场景
const curMonth = () => {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
};

const minimalState = (over = {}) => ({
  categories: [{ id: 'currency', name: '货币类型', builtin: true, tags: ['CNY', 'HKD', 'USD'] }],
  assets: [],
  snapshots: [],
  expenseCategories: [],
  expenses: [],
  rates: { CNY: 1, HKD: 1, USD: 1, fetchedAt: null },
  expenseExpectation: 0,
  netWorthTarget: 0,
  incomeSafetyFactor: 100,
  backup: { autoFreq: 'off', lastBackup: null, lastAutoDownload: null },
  ...over,
});

const openSettings = async (page) => {
  await page.getByRole('button', { name: '设置' }).click();
  await expect(page.locator('#settings-modal')).toBeVisible();
};

const gotoAssetsTab = (page, tab) => gotoAssets(page, tab === 'assets' ? undefined : tab);

test.describe('首屏渲染', () => {
  test('全新用户：默认消费模式 + 空态引导', async ({ blankPage: page }) => {
    await expect(page.locator('#mode-expenses')).toHaveClass(/active/);
    await expect(page.locator('#tab-expenses')).toBeVisible();
    await expect(page.locator('#tabs-assets')).toBeHidden();
    await expect(page.locator('#expenses-empty-title')).toHaveText('还没有消费记录');
    // 没有资产 → 净资产为 0，且目标进度不出现（避免误报达成）
    await expect(page.locator('#masthead-whole')).toHaveText('0');
    await expect(page.locator('#net-worth-target')).toBeHidden();
  });

  test('有数据用户：masthead 按当前汇率折算净资产', async ({ appPage: page }) => {
    await expect(page.locator('#masthead-whole')).toHaveText('184,347');
    await expect(page.locator('#masthead-cents')).toHaveText('.83');
    await expect(page.locator('#masthead-date')).not.toHaveText('—');
  });

  test('启动流程无 JS 报错', async ({ appPage: page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    await page.reload();
    await expect(page.locator('#masthead-whole')).toHaveText('184,347');
    expect(errors).toEqual([]);
  });
});

test.describe('模式与 Tab 导航', () => {
  test('切换顶端模式：资产 ↔ 消费，面板互斥', async ({ appPage: page }) => {
    await gotoAssets(page);
    await expect(page.locator('#content-assets')).toBeVisible();
    await expect(page.locator('#tabs-expenses')).toBeHidden();
    await expect(page.locator('#content-expenses')).toBeHidden();

    await page.locator('#mode-expenses').click();
    await expect(page.locator('#tabs-expenses')).toBeVisible();
    await expect(page.locator('#tabs-assets')).toBeHidden();
  });

  test('已在资产页时入口失效：不再抬闸（键盘通直也被挡）', async ({ appPage: page }) => {
    await gotoAssets(page);
    const box = await page.locator('#mode-assets').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.up();
    await page.locator('#mode-assets').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#asset-gate-modal')).toBeHidden();
    await expect(page.locator('#content-assets')).toBeVisible();
  });

  test('共用确认框的按钮文案/色调每次都重置（金调不粘到删除确认上）', async ({ appPage: page }) => {
    await page.evaluate(() => showConfirm('测试用', () => {}, '备份', { okLabel: '备份', tone: 'gold' }));
    await expect(page.locator('#confirm-ok-btn')).toHaveText('备份');
    await expect(page.locator('#confirm-ok-btn')).toHaveClass(/btn-gold/);
    await page.keyboard.press('Escape');
    await expect(page.locator('#confirm-modal')).toBeHidden();

    await gotoAssets(page);
    await page.locator('#assets-rows .asset-row').first().getByRole('button', { name: '删除' }).click();
    await expect(page.locator('#confirm-ok-btn')).toHaveText('确认');
    await expect(page.locator('#confirm-ok-btn')).toHaveClass(/btn-danger/);
  });

  test('触摸轻点不进门（手机上顺手一摸不该放行；detail 的取值靠真实触摸钉住）', async ({ browser }) => {
    // 新建一个带触摸的上下文：默认 fixture 是桌面设备，触摸路径得亲自跑一遍。
    // 新上下文里的 page 不经 fixture 的 stubExternal——stub 只挂在 fixture 自己那个 page 上，
    // 必须自己补一份，否则这个用例会静默连真实外网（本机联网才绿，断网/弱网会卡在 CDN 请求上）。
    const ctx = await browser.newContext({ hasTouch: true, viewport: { width: 420, height: 800 }, isMobile: true });
    const touch = await ctx.newPage();
    await stubExternal(touch);
    await seed(touch, { lang: 'zh' });
    await touch.goto(INDEX_URL);
    await waitReady(touch);
    expect(await touch.evaluate(() => !!window.tailwind), '触摸上下文也必须走 CDN 替身').toBe(true);
    await touch.locator('#mode-assets').tap();
    await expect(touch.locator('#content-assets')).toBeHidden();
    await expect(touch.locator('#asset-gate-modal')).toBeHidden();
    await expect(touch.locator('#toast-area .toast', { hasText: '长按' })).toBeVisible();
    await touch.locator('#mode-assets').focus();
    await touch.keyboard.press('Enter');
    await expect(touch.locator('#asset-gate-modal')).toBeVisible();
    await expect(touch.locator('#content-assets')).toBeHidden();
    await ctx.close();
  });

  test('资产模式五个子 Tab 互斥可见且按钮回显 active', async ({ appPage: page }) => {
    await gotoAssetsTab(page);
    for (const [tab, panel] of [
      ['assets', '#tab-assets'],
      ['categories', '#tab-categories'],
      ['chart', '#tab-chart'],
      ['history', '#tab-history'],
      ['income', '#tab-income'],
    ]) {
      await page.locator(`#tabs-assets .tab-btn[data-tab="${tab}"]`).click();
      await expect(page.locator(panel)).toBeVisible();
      await expect(page.locator(`#tabs-assets .tab-btn[data-tab="${tab}"]`)).toHaveClass(/active/);
    }
  });

  test('消费模式四个子 Tab 互斥可见', async ({ appPage: page }) => {
    for (const [tab, panel] of [
      ['expenses', '#tab-expenses'],
      ['expense-categories', '#tab-expense-categories'],
      ['expense-chart', '#tab-expense-chart'],
      ['expense-trend', '#tab-expense-trend'],
    ]) {
      await page.locator(`#tabs-expenses .tab-btn[data-tab="${tab}"]`).click();
      await expect(page.locator(panel)).toBeVisible();
    }
  });

  test('资产入口是两段闸：短按只提示，按满抬闸，抄错不放行，抄对才进', async ({ appPage: page }) => {
    const assets = page.locator('#mode-assets');
    const gate = page.locator('#asset-gate-modal');
    await assets.click();
    await expect(page.locator('#content-assets')).toBeHidden();
    await expect(page.locator('#toast-area .toast', { hasText: '长按' })).toBeVisible();

    const box = await assets.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await expect(assets).toHaveClass(/pressing/);
    await expect
      .poll(() => assets.evaluate((el) => parseFloat(el.style.getPropertyValue('--mode-press'))))
      .toBeGreaterThan(0.2);

    await expect(gate).toBeVisible({ timeout: 5000 });
    await expect(page.locator('#content-assets')).toBeHidden();
    const phrase = ((await page.locator('#asset-gate-phrase').textContent()) || '').trim();
    expect(phrase.length, '抄写框里必须有可抄的原句').toBeGreaterThan(0);

    // 抬起的手指紧跟一次 mouse.up —— 守卫窗内不得把抄写框点掉
    await page.mouse.up();
    await expect(gate).toBeVisible();

    await expect
      .poll(() => page.evaluate(() => (__autoOpenedAt === null ? -1 : performance.now() - __autoOpenedAt)),
        { message: '等长按守卫窗过期' })
      .toBeGreaterThan(AUTO_OPEN_GUARD_MS);

    // 抄错：原地重试 —— 原句不换、输入清空、人还在消费页
    await page.locator('#asset-gate-input').fill(phrase + '错');
    await page.locator('#asset-gate-ok').click();
    await expect(page.locator('#asset-gate-error')).toBeVisible();
    await expect(page.locator('#asset-gate-phrase')).toHaveText(phrase);
    await expect(page.locator('#asset-gate-input')).toHaveValue('');
    await expect(page.locator('#content-assets')).toBeHidden();

    await page.locator('#asset-gate-input').fill(phrase);
    await page.keyboard.press('Enter');
    await expect(page.locator('#content-assets')).toBeVisible();
    await expect(gate).toBeHidden();
    await expect(assets).toHaveClass(/active/);
    await expect(assets).not.toHaveClass(/pressing|armed/);
  });

  test('键盘激活只抬闸、不进门（合成 click 也得抄一句）', async ({ appPage: page }) => {
    await page.locator('#mode-assets').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#asset-gate-modal')).toBeVisible();
    await expect(page.locator('#content-assets')).toBeHidden();
    await page.keyboard.press('Enter');
    await expect(page.locator('#asset-gate-error')).toBeVisible();
    await expect(page.locator('#content-assets')).toBeHidden();
    const phrase = ((await page.locator('#asset-gate-phrase').textContent()) || '').trim();
    await page.locator('#asset-gate-input').fill(phrase);
    await page.keyboard.press('Enter');
    await expect(page.locator('#content-assets')).toBeVisible();
  });

  test('抄写句可以换成英文：不用输入法也能进门，选择记住', async ({ appPage: page }) => {
    await page.locator('#mode-assets').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#asset-gate-modal')).toBeVisible();
    const toggle = page.locator('#asset-gate-lang');
    const bubble = page.locator('#asset-gate-lang-tip');
    await expect(toggle).toHaveAttribute('aria-label', '换英文');

    // 换句入口是图标：文案只在悬停/聚焦时露出来，先验它真的露出来且说的是「换成什么」
    await toggle.hover();
    await expect(bubble).toBeVisible();
    await expect(bubble).toHaveText('换英文');

    await page.locator('#asset-gate-input').fill('抄了一半');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-label', '换中文');
    await expect(bubble).toHaveText('换中文');
    const phrase = ((await page.locator('#asset-gate-phrase').textContent()) || '').trim();
    expect(phrase, '换成英文后必须是不用输入法的纯 ASCII').toMatch(/^[ -~]+$/);
    await expect(page.locator('#asset-gate-input'), '换句要把已抄的那半清掉').toHaveValue('');
    expect(await page.evaluate(() => state.gateLang), '选择要存下来').toBe('en');

    await page.locator('#asset-gate-input').fill(phrase);
    await page.keyboard.press('Enter');
    await expect(page.locator('#content-assets')).toBeVisible();

    await page.locator('#mode-expenses').click();
    await expect(page.locator('#content-expenses')).toBeVisible();
    await page.locator('#mode-assets').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#asset-gate-modal')).toBeVisible();
    const again = ((await page.locator('#asset-gate-phrase').textContent()) || '').trim();
    expect(again, '下次进来不必再换一遍').toMatch(/^[ -~]+$/);
    await page.locator('#asset-gate-modal button:has-text("不看")').click();
    await expect(page.locator('#asset-gate-modal')).toBeHidden();
  });

  test('气泡亮着时换语言：文案变宽后位置跟着重挂，不会钉在旧宽度上', async ({ appPage: page }) => {
    await page.locator('#mode-assets').focus();
    await page.keyboard.press('Enter');
    const toggle = page.locator('#asset-gate-lang');
    await toggle.hover();
    const bubble = page.locator('#asset-gate-lang-tip');
    await expect(bubble).toBeVisible();
    // 展开中气泡已搬家（不在 .tip 里）：这是「重挂」这条路径的前提。
    // 落点是**当前那层 dialog**——原生弹窗把其余一切挡在它下面（挂 body 下会整块看不见）。
    expect(await page.evaluate(() => document.getElementById('asset-gate-lang-tip').parentElement.id)).toBe('asset-gate-modal');
    const measure = () => bubble.evaluate(el => ({
      w: el.getBoundingClientRect().width,
      x: parseFloat(getComputedStyle(el).getPropertyValue('--tip-x')),
    }));
    const before = await measure();
    // 中文四字 → 英文长句，宽度必变；applyI18nDom 刷文案后应当按新宽度重算位置
    await page.evaluate(() => setLang('en'));
    await expect(bubble).toHaveText('Type English instead');
    const after = await measure();
    expect(after.w, '两种文案宽度不同，才有「要不要重挂」这件事').not.toBe(before.w);
    expect(after.x, '文案变宽后 --tip-x 必须重算，否则气泡钉在旧位置').not.toBe(before.x);
  });

  test('长按中途取消：指针移开即放弃，不留满格墨线', async ({ appPage: page }) => {
    const assets = page.locator('#mode-assets');
    const box = await assets.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await expect(assets).toHaveClass(/pressing/);
    await page.mouse.move(box.x + box.width / 2, box.y + 200); // 拖出按钮
    await page.mouse.up();
    await expect(assets).not.toHaveClass(/pressing/);
    await expect(page.locator('#content-assets')).toBeHidden();
    await expect(page.locator('#asset-gate-modal')).toBeHidden();
  });

  test('放弃抄写：留在消费页', async ({ appPage: page }) => {
    await page.locator('#mode-assets').click(); // 短按只提示，不抬闸
    await expect(page.locator('#content-assets')).toBeHidden();
    await page.locator('#mode-assets').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#asset-gate-modal')).toBeVisible();
    await page.locator('#asset-gate-modal button:has-text("不看")').click();
    await expect(page.locator('#asset-gate-modal')).toBeHidden();
    await expect(page.locator('#content-expenses')).toBeVisible();
    await expect(page.locator('#content-assets')).toBeHidden();
  });

  test('键盘 Tab 不再在资产/消费间切换（交还浏览器默认焦点顺序）', async ({ appPage: page }) => {
    await expect(page.locator('#mode-expenses')).toHaveClass(/active/);
    await page.keyboard.press('Tab');
    const focused = await page.evaluate(() => document.activeElement && document.activeElement.id);
    expect(['mode-expenses', 'mode-assets']).toContain(focused);
    await expect(page.locator('#content-expenses')).toBeVisible();
    await expect(page.locator('#content-assets')).toBeHidden();
    await expect(page.locator('#mode-expenses')).toHaveClass(/active/, { timeout: 1000 });
  });
});

test.describe('已经在某一页上时再点它：空点击', () => {
  // 用户实测：「已经在消费分布这个标签下，再次点击它应该不生效，现在还会重新刷新页面」。
  // 重绘 + 重播入场只是把同样的东西再画一遍，用户看到的是一次没有理由的闪动。
  const paneX = (page, sel) =>
    page.evaluate((s) => (document.querySelector(s).style.getPropertyValue('--pane-x') || '').trim(), sel);
  const renders = (page, id) =>
    page.evaluate((i) => (window.__echartsCalls ? window.__echartsCalls.setOption.filter((c) => c.id === i).length : 0), id);

  test('点当前已激活的 Tab：图不重画、入场方向不被改写', async ({ appPage: page }) => {
    const tab = page.locator('#tabs-expenses .tab-btn[data-tab="expense-chart"]');
    await tab.click();
    await expect(page.locator('#expense-sunburst-chart')).toBeVisible();
    await expect
      .poll(() => renders(page, 'expense-sunburst-chart'), { message: '进入消费分布应完成一次图表渲染' })
      .toBeGreaterThan(0);
    const before = await renders(page, 'expense-sunburst-chart');
    const x1 = await paneX(page, '#tab-expense-chart');

    await tab.click(); // 再点一次「当前」这个 Tab

    await page.locator('#tabs-expenses .tab-btn[data-tab="expense-trend"]').click();
    await expect
      .poll(() => renders(page, 'expense-trend-chart'), { message: '消费趋势应完成一次图表渲染' })
      .toBeGreaterThan(0);

    expect(await renders(page, 'expense-sunburst-chart'), '再点当前 Tab 不该重绘消费分布的图').toBe(before);
    expect(await paneX(page, '#tab-expense-chart'), '再点当前 Tab 不该重写它的入场方向').toBe(x1);
  });

  test('点当前模式的按钮：子 Tab 不被拽回第一个（空点击）', async ({ appPage: page }) => {
    await page.locator('#tabs-expenses .tab-btn[data-tab="expense-chart"]').click();
    await expect(page.locator('#tab-expense-chart')).toBeVisible();
    await expect.poll(() => paneX(page, '#tab-expense-chart')).toBe('1');

    await page.locator('#mode-expenses').click(); // 已经在消费模式里，再点一次「消费」

    await expect(page.locator('#tab-expense-chart'), '再点当前模式不该把子 Tab 拽回「消费记录」').toBeVisible();
    await expect(page.locator('#tab-expenses')).toBeHidden();
    expect(await paneX(page, '#tab-expense-chart'), '再点当前模式不该重播内层入场').toBe('1');
  });
});

test.describe('图表 Tab：每次进入都重播入场动画', () => {
  // 用户实测：「第一次进来的时候 ECharts 绘制图表会有动画，其余时候进来都没有」
  // （先说消费分布，随即指出消费趋势也有，要求全站一起看）。
  // 根因是共性的：ECharts 对**相同数据**的 setOption 只做差值更新，节点原地不动；
  // 只有首次 init 绘制才有动画。要让每次进入都重播，进入 Tab 时必须先 clear()。
  // 所以这里一次覆盖五个图表 Tab，而不是只补用户点名的两个。
  const clears = (page, id) =>
    page.evaluate((i) => {
      const calls = window.__echartsCalls; // 按需加载：尚未注入时为 undefined
      if (!calls) return 0;
      return calls.clear.filter((c) => c === i).length;
    }, id);

  const cases = [
    ['#tabs-assets', 'chart', 'sunburst-chart', true, 'assets'],
    ['#tabs-assets', 'history', 'history-chart', true, 'assets'],
    ['#tabs-assets', 'income', 'income-chart', true, 'assets'],
    ['#tabs-expenses', 'expense-chart', 'expense-sunburst-chart', false, 'expenses'],
    ['#tabs-expenses', 'expense-trend', 'expense-trend-chart', false, 'expenses'],
  ];

  for (const [bar, tab, chartId, needAssets, away] of cases) {
    test(`${tab}：离开再进来先 clear 再画（相同数据的 setOption 不会重播动画）`, async ({ page }) => {
      const base = sampleState();
      const snap = (month, updatedAt) => ({
        month,
        note: '初始',
        currencyRates: { CNY: 1, HKD: 0.92, USD: 7.24 },
        assets: base.assets.map((a) => ({ ...a, tags: { ...a.tags } })),
        updatedAt,
      });
      await openWith(page, {
        ...base,
        snapshots: [snap('2026-01', '2026-01-31T00:00:00.000Z'), snap('2026-02', '2026-02-28T00:00:00.000Z')],
      });
      if (needAssets) await gotoAssets(page);

      const btn = page.locator(`${bar} .tab-btn[data-tab="${tab}"]`);
      await btn.click();
      await expect
        .poll(() => page.evaluate((i) => {
          const calls = window.__echartsCalls;
          if (!calls) return false;
          return calls.setOption.some((c) => c.id === i);
        }, chartId), { message: `进入 ${tab} 应完成一次图表渲染` })
        .toBe(true);
      expect(await clears(page, chartId), `首次进入 ${tab} 靠 init 首绘，不该 clear`).toBe(0);

      await page.locator(`${bar} .tab-btn[data-tab="${away}"]`).click();
      await btn.click();

      await expect
        .poll(() => clears(page, chartId), { message: `重进 ${tab} 应先 clear 以重播入场动画` })
        .toBeGreaterThan(0);
    });
  }
});

test.describe('资产增删改', () => {
  test('登记资产：填表 → 列表出现 → 落 localStorage', async ({ appPage: page }) => {
    await gotoAssetsTab(page);
    await expect(page.locator('#assets-rows .asset-row')).toHaveCount(3);
    await page.locator('#tab-assets button:has-text("登记资产")').click();
    await expect(page.locator('#asset-modal')).toBeVisible();

    await page.fill('#asset-name', '测试年金');
    await page.fill('#asset-amount', '12,345.67');
    await page.selectOption('#asset-currency', 'USD');
    await page.fill('#asset-rate-min', '2');
    await page.fill('#asset-rate-max', '4');
    await page.locator('#asset-tags-section .tag-picker').first().locator('.tag-choice', { hasText: '权益基金' }).click();
    await page.locator('#asset-tags-section .tag-picker').nth(1).locator('.tag-choice', { hasText: '低风险' }).click();
    await page.locator('#asset-form button:has-text("保存")').click();

    await expect(page.locator('#asset-modal')).toBeHidden();
    await expect(page.locator('#assets-rows .asset-row')).toHaveCount(4);
    await expect(page.locator('#assets-rows .asset-row', { hasText: '测试年金' })).toContainText('USD');

    const created = (await readStored(page)).assets.find((a) => a.name === '测试年金');
    expect(created.amount).toBe(12345.67);
    expect(created.currency).toBe('USD');
    expect(created.expectedRateMin).toBe(2);
    expect(created.expectedRateMax).toBe(4);
    expect(created.tags).toMatchObject({ currency: 'USD', 'cat-type': '权益基金', 'cat-risk': '低风险' });
  });

  test('必选标签缺选：拒绝保存 + 唯一出口的错误便条', async ({ appPage: page }) => {
    await gotoAssetsTab(page);
    await page.locator('#tab-assets button:has-text("登记资产")').click();
    await page.fill('#asset-name', '没选标签');
    await page.fill('#asset-amount', '100');
    await page.locator('#asset-form button:has-text("保存")').click();

    await expect(page.locator('#asset-modal')).toBeVisible();
    await expectToast(page, '请为每个分类选择标签');
    expect((await readState(page)).assets).toHaveLength(3);
  });

  test('利率下限高于上限：拒绝保存（0 是合法下限，不被当空值吞掉）', async ({ appPage: page }) => {
    await gotoAssetsTab(page);
    await page.locator('#tab-assets button:has-text("登记资产")').click();
    await page.fill('#asset-name', '利率倒挂');
    await page.fill('#asset-amount', '100');
    await page.fill('#asset-rate-min', '5');
    await page.fill('#asset-rate-max', '2');
    await page.locator('#asset-tags-section .tag-picker').first().locator('.tag-choice').first().click();
    await page.locator('#asset-tags-section .tag-picker').nth(1).locator('.tag-choice').first().click();
    await page.locator('#asset-form button:has-text("保存")').click();

    await expectToast(page, '最低利率不能高于最高利率');
    expect((await readState(page)).assets).toHaveLength(3);
  });

  test('编辑资产：改金额后列表与 masthead 同步', async ({ appPage: page }) => {
    await gotoAssetsTab(page);
    await page.locator('#assets-rows .asset-row', { hasText: '招商银行活期' }).getByRole('button', { name: '编辑' }).click();
    await expect(page.locator('#asset-modal-title')).toHaveText('编辑资产');
    await page.fill('#asset-amount', '100000');
    await page.locator('#asset-form button:has-text("保存")').click();

    await expect(page.locator('#asset-modal')).toBeHidden();
    await expect(page.locator('#assets-rows .asset-row', { hasText: '招商银行活期' })).toContainText('100,000.00');
    await expect(page.locator('#masthead-whole')).toHaveText('234,347'); // +50000
    expect((await readStored(page)).assets.find((a) => a.id === 'a-cash').amount).toBe(100000);
  });

  test('编辑两位小数利率的资产能正常保存（step 校验不得静默拦截）', async ({ appPage: page }) => {
    // 回归：利率输入框曾用 step="0.1"，0.25% 这类值命中原生 stepMismatch，
    // 浏览器直接拦下 submit —— 点保存毫无反应且无提示。演示数据就是 0.25%/0.35%。
    await gotoAssetsTab(page);
    await page.locator('#assets-rows .asset-row', { hasText: '招商银行活期' }).getByRole('button', { name: '编辑' }).click();
    await expect(page.locator('#asset-rate-min')).toHaveValue('0.25');
    await expect(page.locator('#asset-rate-max')).toHaveValue('0.35');

    await page.fill('#asset-amount', '60000');
    await page.locator('#asset-form button:has-text("保存")').click();

    await expect(page.locator('#asset-modal')).toBeHidden();
    await expectToast(page, '资产已更新');
    expect((await readStored(page)).assets.find((a) => a.id === 'a-cash').amount).toBe(60000);
  });

  test('行内金额编辑：Enter 提交，Esc 不落值', async ({ appPage: page }) => {
    await gotoAssetsTab(page);
    const row = page.locator('#assets-rows .asset-row', { hasText: '沪深300指数' });
    await row.locator('.amount-cell').click();
    const input = row.locator('.inline-edit-input');
    await expect(input).toBeVisible();

    await input.fill('90000');
    await input.press('Enter');
    await expect(row.locator('.amount-cell')).toContainText('90,000.00');
    expect((await readStored(page)).assets.find((a) => a.id === 'a-fund').amount).toBe(90000);

    await row.locator('.amount-cell').click();
    await row.locator('.inline-edit-input').fill('1');
    await row.locator('.inline-edit-input').press('Escape');
    await expect(row.locator('.amount-cell')).toContainText('90,000.00');
    expect((await readStored(page)).assets.find((a) => a.id === 'a-fund').amount).toBe(90000);
  });

  test('删除资产：二次确认后消失并落盘', async ({ appPage: page }) => {
    await gotoAssetsTab(page);
    await page.locator('#assets-rows .asset-row', { hasText: '汇丰香港储蓄' }).getByRole('button', { name: '删除' }).click();
    await expect(page.locator('#confirm-modal')).toBeVisible();
    await expect(page.locator('#confirm-msg')).toContainText('确认删除该资产？');
    await page.locator('#confirm-ok-btn').click();

    await expect(page.locator('#assets-rows .asset-row')).toHaveCount(2);
    expect((await readStored(page)).assets.map((a) => a.id)).not.toContain('a-hk');
  });

  test('取消确认框：数据不变', async ({ appPage: page }) => {
    await gotoAssetsTab(page);
    await page.locator('#assets-rows .asset-row', { hasText: '汇丰香港储蓄' }).getByRole('button', { name: '删除' }).click();
    await page.locator('#confirm-modal').getByRole('button', { name: '取消' }).click();
    await expect(page.locator('#confirm-modal')).toBeHidden();
    await expect(page.locator('#assets-rows .asset-row')).toHaveCount(3);
  });
});

test.describe('改账本：所有派生读数立刻重算（实时联动）', () => {
  test('切收益口径（最低↔最高）：报头副行的月收益跟着换（不在收益页也要同步）', async ({ appPage: page }) => {
    await gotoAssets(page, 'income');
    await expect(page.locator('#income-monthly')).toHaveText('¥348.28');
    const minReading = await page.locator('#income-monthly').textContent();

    await page.locator('#income-mode-max').click();
    await expect(page.locator('#income-monthly')).not.toHaveText(minReading);
    // 收益口径是全局读数（报头副行、覆盖标尺、收益表用同一档）：换了档，报头必须同一拍跟上。
    // 旧接线只重绘了收益页，于是同一屏上「收益摘要 ¥555.58」配着报头「预估月收益 ¥347.58」。
    const maxReading = await page.locator('#income-monthly').textContent();
    await expect(page.locator('#masthead-sub')).toContainText(maxReading);
  });

  test('导入数据：正开着的收益页也重算（不只报头变）', async ({ appPage: page }) => {
    await gotoAssets(page, 'income');
    // 先等收益页渲染到位（afterTabPaint 排下一帧），否则读到的是占位的 ¥0
    await expect(page.locator('#income-monthly')).toHaveText('¥348.28');
    const before = await page.locator('#income-monthly').textContent();
    expect(before).not.toBe('¥0');

    const payload = {
      ...sampleState(),
      stress: null,
      assets: [
        { id: 'x', name: '唯一资产', amount: 1000000, currency: 'CNY', tags: { currency: 'CNY' }, expectedRateMin: 12, expectedRateMax: 12, cashRatio: 100 },
      ],
    };
    await page.locator('#import-file').setInputFiles({
      name: 'backup.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(payload)),
    });
    await page.locator('#confirm-ok-btn').click();
    await expect(page.locator('#confirm-modal')).toBeHidden();

    await expect(page.locator('#masthead-whole')).toHaveText('1,000,000');
    await expect(page.locator('#income-monthly')).toHaveText('¥10,000.00');
    await expect(page.locator('#income-summary-footer')).toContainText('总资产 ¥1,000,000.00');
  });

  test('改资产金额：报头副行的收益与总资产同一拍跟上（不需切页）', async ({ appPage: page }) => {
    await gotoAssets(page);
    await expect(page.locator('#masthead-sub')).toContainText('预估月收益');

    const cell = page.locator('#assets-rows .asset-row[data-id="a-fund"] .amount-cell');
    await cell.click();
    await cell.locator('input').fill('160000');
    await cell.locator('input').press('Enter');

    // 改完后立即在资产页上核：报头副行必须已是新值（净资产 50k + 160k + 54,347.83 = 264,347.83）
    await expect(page.locator('#masthead-whole')).toHaveText('264,347');
    await expect(page.locator('#masthead-sub')).toContainText('¥681.61');
  });
  test('整页重绘只把可见图表画一遍（批量收尾一次，不重复 setOption）', async ({ appPage: page }) => {
    await gotoAssets(page, 'income');
    await expect(page.locator('#income-monthly')).toHaveText('¥348.28');
    // 计数桩是在首次 setOption 时才挂上去的：不等到它存在就取 length 会读到 undefined
    await page.waitForFunction(() => window.__echartsCalls);

    const before = await page.evaluate(() => window.__echartsCalls.setOption.length);
    await page.evaluate(() => renderAll());
    const after = await page.evaluate(() => window.__echartsCalls.setOption.length);
    expect(after - before).toBe(1);
  });
});

test.describe('净资产目标', () => {
  test('未设目标：报头里是一行「名称 + 动作」的设置行，不是一个不知道填什么的空框', async ({ appPage: page }) => {
    await gotoAssets(page);
    const panel = page.locator('#net-worth-target .target-panel');
    await expect(panel).toBeVisible();
    await expect(panel).toContainText('目标净资产');
    await expect(panel.getByRole('button', { name: '设定目标' })).toBeVisible();
    const box = await panel.boundingBox();
    expect(box.height, '空态应当是一行（不是被撑起来的空框）').toBeLessThan(64);
  });

  test('窄屏：目标名称与数值分两行，标题不被数值挤成多行', async ({ appPage: page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoAssets(page);
    await page.evaluate(() => {
      state.netWorthTarget = 500000;
      saveState();
      renderAssets();
    });
    const geo = await page.evaluate(() => {
      const head = document.querySelector('#net-worth-target .target-head');
      const label = head.querySelector(':scope > span:first-child');
      const values = head.querySelector('.row-start');
      const labelBox = label.getBoundingClientRect();
      const valuesBox = values.getBoundingClientRect();
      const lineTops = new Set([...label.getClientRects()].map((r) => Math.round(r.top)));
      return {
        stacked: valuesBox.top >= labelBox.bottom - 1,
        labelLines: lineTops.size,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    expect(geo.stacked, '目标名称与数值必须分行，不能在同一行互相挤').toBe(true);
    expect(geo.labelLines, '「目标净资产 · 百分比」应保持一行').toBe(1);
    expect(geo.overflow, '窄屏不得横向溢出').toBeLessThanOrEqual(0);
  });
});

test.describe('消费记录', () => {
  test('列表默认日期降序（最新在前），笔数与合计挂在明细那一行（页头不报数）', async ({ appPage: page }) => {
    const rows = page.locator('#expenses-rows .asset-row');
    await expect(rows).toHaveCount(3);
    await expect(rows.first()).toContainText('2026-02-03');
    await expect(page.locator('#expense-total-line')).toHaveCount(0);
    await expect(page.locator('#expense-table-summary')).toContainText('3 笔');
    await expect(page.locator('#expense-table-summary')).toContainText('¥3,330.50');
  });

  test('搜索命中备注并高亮；无结果与无数据是两种空态', async ({ appPage: page }) => {
    await openExpenseTable(page);
    await page.fill('#expense-search', '房租');
    await expect(page.locator('#expenses-rows .asset-row')).toHaveCount(1);
    await expect(page.locator('#expenses-rows mark.search-hit')).toHaveCount(1);

    await page.fill('#expense-search', '不存在这个词');
    await expect(page.locator('#expenses-list')).toBeHidden();
    await expect(page.locator('#expenses-empty-title')).toContainText('暂无消费记录');
    await expect(page.locator('#expenses-empty-clear')).toBeVisible();
  });

  test('月份筛选与搜索可叠加，无结果时「清除筛选」回到全量', async ({ appPage: page }) => {
    await openExpenseTable(page);
    await page.selectOption('#expense-month-filter', '2026-01');
    await expect(page.locator('#expense-month-filter')).toHaveValue('2026-01');
    await expect(page.locator('#expenses-rows .asset-row')).toHaveCount(2);

    await page.fill('#expense-search', '房租');
    await expect(page.locator('#expenses-rows .asset-row')).toHaveCount(1);
    await expect(page.locator('#expense-table-summary')).toContainText('2026年1月 匹配');

    await page.fill('#expense-search', '咖啡');
    await expect(page.locator('#expenses-empty-clear')).toBeVisible();
    await page.locator('#expenses-empty-clear').click();
    await expect(page.locator('#expenses-rows .asset-row')).toHaveCount(3);
    await expect(page.locator('#expense-search')).toHaveValue('');
    await expect(page.locator('#expense-month-filter')).toHaveValue('');
  });

  test('时间筛选默认选中当月：打开就只看当月的账', async ({ page }) => {
    const month = curMonth();
    await openWith(page, {
      ...sampleState(),
      expenses: [
        { id: 'e-cur', date: month + '-02', amount: 10, note: '当月咖啡', tags: { 'ec-pay': '微信', 'ec-type': '餐饮' } },
        { id: 'e-old', date: '2020-01-05', amount: 20, note: '旧账', tags: { 'ec-pay': '微信', 'ec-type': '餐饮' } },
      ],
    });
    await expect(page.locator('#expense-month-filter')).toHaveValue(month);
    await expect(page.locator('#expenses-rows .asset-row')).toHaveCount(1);
    await expect(page.locator('#expenses-rows')).toContainText('当月咖啡');
    await openExpenseTable(page);
    await expect(page.locator('#expense-table-summary')).toContainText('¥10.00');

    // 历史仍在一项之外：切到「全部时间」就能看到，默认值不是收窄成唯一视野
    await page.selectOption('#expense-month-filter', '');
    await expect(page.locator('#expenses-rows .asset-row')).toHaveCount(2);
  });

  test('当月还没有记录时回落到全部时间，不摆一个空列表', async ({ page }) => {
    await openWith(page, {
      ...sampleState(),
      expenses: [{ id: 'e-old', date: '2020-01-05', amount: 20, note: '旧账', tags: { 'ec-pay': '微信', 'ec-type': '餐饮' } }],
    });
    await expect(page.locator('#expense-month-filter')).toHaveValue('');
    await expect(page.locator('#expenses-rows .asset-row')).toHaveCount(1);
  });

  test('页头不报消费合计：范围与笔数/合计都写在明细那一行（不与月份图打架）', async ({ page }) => {
    await openWith(page, {
      ...sampleState(),
      expenses: [{ id: 'e-old', date: '2020-01-05', amount: 20, note: '旧账', tags: { 'ec-pay': '微信', 'ec-type': '餐饮' } }],
    });
    // 当月一笔都没有（月份图报 0 笔）：页头再挂一个「合计 · 1 笔」就是两个读数互相打脸
    await expect(page.locator('#month-grid-summary')).toContainText('0 笔');
    await expect(page.locator('#tab-expenses .section-head')).not.toContainText('笔');
    await expect(page.locator('#tab-expenses .eyebrow')).toHaveCount(0);
    await expect(page.locator('#expense-table-summary')).toContainText('1 笔');
    await expect(page.locator('#expense-table-summary')).toContainText('¥20.00');
  });

  test('记到筛选之外的月份：筛选跟过去，新记录不会当场消失', async ({ page }) => {
    const month = curMonth();
    await openWith(page, {
      ...sampleState(),
      expenses: [{ id: 'e-cur', date: month + '-02', amount: 10, note: '当月咖啡', tags: { 'ec-pay': '微信', 'ec-type': '餐饮' } }],
    });
    await expect(page.locator('#expense-month-filter')).toHaveValue(month);

    await page.locator('#tab-expenses button:has-text("记录消费")').click();
    await page.fill('#expense-date', '2020-01-06');
    await page.fill('#expense-amount', '33');
    await page.fill('#expense-note', '补记上月');
    await page.locator('#expense-tags-section .tag-picker').first().locator('.tag-choice', { hasText: '微信' }).click();
    await page.locator('#expense-tags-section .tag-picker').nth(1).locator('.tag-choice', { hasText: '餐饮' }).click();
    await page.locator('#expense-form button:has-text("保存")').click();

    await expect(page.locator('#expense-month-filter')).toHaveValue('2020-01');
    await openExpenseTable(page);
    await expect(page.locator('#expenses-rows .asset-row')).toHaveCount(1);
    await expect(page.locator('#expenses-rows')).toContainText('补记上月');
  });

  test('搜索每按一个键不重建月份/标签下拉（无关控件被换掉会打断展开中的选择）', async ({ appPage: page }) => {
    await openExpenseTable(page);
    await page.selectOption('#expense-month-filter', '2026-01');
    const optsBefore = await page.evaluate(() => {
      const s = document.getElementById('expense-month-filter');
      window.__optBefore = [...s.children];
      window.__tagOptBefore = [...document.getElementById('expense-tag-filter').children];
      return s.value;
    });
    expect(optsBefore).toBe('2026-01');

    await page.fill('#expense-search', '房'); // 一次按键触发一次 renderExpenses
    const same = await page.evaluate(() => {
      const s = document.getElementById('expense-month-filter');
      const t = document.getElementById('expense-tag-filter');
      return {
        month: [...s.children].every((c, i) => c === window.__optBefore[i]) && s.children.length === window.__optBefore.length,
        tag: [...t.children].every((c, i) => c === window.__tagOptBefore[i]) && t.children.length === window.__tagOptBefore.length,
        monthValue: s.value,
        focus: document.activeElement.id,
      };
    });
    expect(same.month, '搜索不该把月份下拉的 option 元素全部换新').toBe(true);
    expect(same.tag, '搜索不该把标签下拉的 option 元素全部换新').toBe(true);
    expect(same.monthValue, '筛选状态要保留').toBe('2026-01');
    expect(same.focus, '焦点应仍在搜索框').toBe('expense-search');

    // 内容真变了仍要重建（守卫不能把刷新一起挡掉）
    await page.evaluate(() => { state.expenseCategories.push({ id: 'ec-new', name: '新分类', builtin: false, tags: ['新标签'] }); renderExpenses(); });
    await expect(page.locator('#expense-tag-filter optgroup[label="新分类"]')).toHaveCount(1);
  });

  test('新增 → 编辑 → 删除完整链路', async ({ appPage: page }) => {
    await openExpenseTable(page);
    await page.locator('#tab-expenses button:has-text("记录消费")').click();
    await expect(page.locator('#expense-modal')).toBeVisible();
    await page.fill('#expense-amount', '66.6');
    await page.fill('#expense-note', '打车');
    await page.locator('#expense-tags-section .tag-picker').first().locator('.tag-choice', { hasText: '微信' }).click();
    await page.locator('#expense-tags-section .tag-picker').nth(1).locator('.tag-choice', { hasText: '餐饮' }).click();
    await page.locator('#expense-form button:has-text("保存")').click();

    await expect(page.locator('#expense-modal')).toBeHidden();
    await expect(page.locator('#expenses-rows .asset-row')).toHaveCount(4);
    const row = page.locator('#expenses-rows .asset-row', { hasText: '打车' });
    await expect(row).toContainText('66.60');

    await row.getByRole('button', { name: '编辑' }).click();
    await expect(page.locator('#expense-modal-title')).toHaveText('编辑消费');
    await page.fill('#expense-note', '打车（改）');
    await page.locator('#expense-form button:has-text("保存")').click();
    await expect(page.locator('#expenses-rows')).toContainText('打车（改）');

    await page.locator('#expenses-rows .asset-row', { hasText: '打车（改）' }).getByRole('button', { name: '删除' }).click();
    await page.locator('#confirm-ok-btn').click();
    await expect(page.locator('#expenses-rows .asset-row')).toHaveCount(3);
    expect((await readStored(page)).expenses).toHaveLength(3);
  });

  test('复制消费：预填金额/备注/标签，日期落到今天，新增而非覆盖', async ({ appPage: page }) => {
    await openExpenseTable(page);
    await page.locator('#expenses-rows .asset-row', { hasText: '房租' }).getByRole('button', { name: '复制' }).click();
    await expect(page.locator('#expense-modal-title')).toHaveText('复制消费');
    await expect(page.locator('#expense-amount')).toHaveValue('3,200');
    await expect(page.locator('#expense-note')).toHaveValue('房租');
    const today = await page.evaluate(() => document.getElementById('expense-date').value);
    expect(today).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    await page.locator('#expense-form button:has-text("保存")').click();
    await expect(page.locator('#expenses-rows .asset-row')).toHaveCount(4);
    expect((await readStored(page)).expenses.filter((e) => e.note === '房租')).toHaveLength(2);
  });

  test('金额为 0：拒绝保存且停留在弹窗', async ({ appPage: page }) => {
    await page.locator('#tab-expenses button:has-text("记录消费")').click();
    await page.fill('#expense-amount', '0');
    await page.locator('#expense-form button:has-text("保存")').click();
    await expect(page.locator('#expense-modal')).toBeVisible();
    await expectToast(page, '金额必须大于 0');
    expect((await readState(page)).expenses).toHaveLength(3);
  });

  test('三态排序：粘性翻转 → 循环 → 取消', async ({ appPage: page }) => {
    await openExpenseTable(page);
    const dates = () => page.locator('#expenses-rows .asset-row > div:first-child').allInnerTexts();
    await expect(await dates()).toEqual(['2026-02-03', '2026-01-20', '2026-01-05']);

    await page.locator('[onclick="toggleExpenseSort(\'date\')"]').click(); // 首次点击：粘性翻转
    await expect(await dates()).toEqual(['2026-01-05', '2026-01-20', '2026-02-03']);
    await expect(page.locator('#expense-sort-date')).toContainText('▲');

    await page.locator('[onclick="toggleExpenseSort(\'date\')"]').click(); // 进入三态循环
    await expect(page.locator('#expense-sort-date')).toContainText('▼');
    await expect(await dates()).toEqual(['2026-02-03', '2026-01-20', '2026-01-05']);

    await page.locator('[onclick="toggleExpenseSort(\'date\')"]').click(); // 第三次：取消排序
    await expect(page.locator('#expense-sort-date')).toBeEmpty();
  });
});

test.describe('消费月份图（日历）', () => {
  const pad = (n) => String(n).padStart(2, '0');
  const now = new Date();
  const today = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
  // 过去的月份：整月都已过去，未来日期的禁用规则不会把要点的格子挡掉
  const pastMonth = (now.getFullYear() - 1) + '-' + pad(now.getMonth() + 1);
  const lastDay = new Date(now.getFullYear() - 1, now.getMonth() + 1, 0).getDate();
  const dayOf = (month, n) => month + '-' + pad(n);

  const pastState = () => ({
    ...sampleState(),
    expenses: Array.from({ length: lastDay - 3 }, (_, i) => ({
      id: 'p-' + (i + 1),
      date: dayOf(pastMonth, i + 1),
      amount: 10,
      note: '补记',
      tags: { 'ec-pay': '微信', 'ec-type': '餐饮' },
    })),
  });

  const twoOnToday = () => {
    const d = (n) => today.slice(0, 8) + String(n).padStart(2, '0');
    const day = (n, k) => Array.from({ length: k }, (_, i) => ({
      id: `d${n}-${i}`, date: d(n), amount: 5 + i, note: `第 ${n} 天`,
      tags: { 'ec-pay': '微信', 'ec-type': '餐饮' },
    }));
    return {
      ...sampleState(),
      expenses: [
        { id: 't-1', date: today, amount: 12, note: '当天午饭', tags: { 'ec-pay': '微信', 'ec-type': '餐饮' } },
        { id: 't-2', date: today, amount: 30, note: '当天晚饭', tags: { 'ec-pay': '微信', 'ec-type': '餐饮' } },
        ...day(1, 1), ...day(2, 2), ...day(3, 3), ...day(4, 5),
      ],
    };
  };

  test('今天 / 有记录 / 选中是三层标记：金环刻章、半透明墨染、金环暖底，深浅都过对比度', async ({ page }) => {
    await openWith(page, twoOnToday());
    const read = () => page.evaluate(() => {
      const rgba = (c) => {
        const m = (c || '').match(/rgba?\(([^)]+)\)/);
        if (!m) return null;
        const p = m[1].split(',').map(Number);
        return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
      };
      const over = (f, b) => ({ r: f.r * f.a + b.r * (1 - f.a), g: f.g * f.a + b.g * (1 - f.a), b: f.b * f.a + b.b * (1 - f.a), a: 1 });
      // 格子是半透明的：只看它自己的 rgba 不够，得把到根之间的每一层依次叠出来
      const bgOf = (el) => {
        let acc = null;
        for (let n = el; n && n !== document.documentElement; n = n.parentElement) {
          const c = rgba(getComputedStyle(n).backgroundColor);
          if (!c || c.a === 0) continue;
          acc = acc ? over(acc, c) : c;
          if (acc.a >= 0.999) return acc;
        }
        return acc || { r: 255, g: 255, b: 255, a: 1 };
      };
      const cs = getComputedStyle(document.documentElement);
      const probe = document.createElement('span');
      document.body.appendChild(probe);
      const resolve = (v) => { probe.style.color = ''; probe.style.color = v; return getComputedStyle(probe).color; };
      const tokens = {
        strong: rgba(resolve(cs.getPropertyValue('--accent-strong'))),
        selected: rgba(cs.getPropertyValue('--mg-selected')),
        card: rgba(resolve(cs.getPropertyValue('--card'))),
        fg: rgba(resolve(cs.getPropertyValue('--fg'))),
        mgInk4: rgba(resolve(cs.getPropertyValue('--mg-ink-4'))),
      };
      const washes = [1, 2, 3, 4].map((i) => rgba(cs.getPropertyValue(`--mg-${i}`)));
      probe.remove();
      const card = document.getElementById('month-grid-card');
      const grid = document.getElementById('month-grid');
      const todayCell = document.querySelector('#month-grid .mg-cell.is-today');
      const day = todayCell && todayCell.querySelector('.mg-day');
      const rec = document.querySelector('#month-grid .mg-cell[data-lv]:not([data-lv="0"]):not(.is-today)');
      const empty = document.querySelector('#month-grid .mg-cell[data-lv="0"]:not(.is-blank)');
      const sel = document.querySelector('#month-grid .mg-cell.is-selected');
      const ds = day && getComputedStyle(day);
      const levels = [...document.querySelectorAll('#month-grid .mg-cell[data-lv]')]
        .filter((el) => el.getAttribute('data-lv') !== '0' && !el.classList.contains('is-today'))
        .map((el) => ({ lv: el.getAttribute('data-lv'), bg: rgba(getComputedStyle(el).backgroundColor), fg: rgba(getComputedStyle(el.querySelector('.mg-day')).color) }));
      return {
        tokens,
        washes,
        cardBg: bgOf(card),
        grid: { bg: rgba(getComputedStyle(grid).backgroundColor), gap: getComputedStyle(grid).gap },
        today: ds ? {
          bg: rgba(ds.backgroundColor),
          fg: rgba(ds.color),
          ring: rgba(ds.borderTopColor),
          radius: ds.borderRadius,
          size: Math.round(parseFloat(ds.width)),
        } : null,
        empty: empty ? {
          bg: rgba(getComputedStyle(empty).backgroundColor),
          real: bgOf(empty),
          fg: rgba(getComputedStyle(empty.querySelector('.mg-day')).color),
        } : null,
        record: rec ? {
          bg: rgba(getComputedStyle(rec).backgroundColor),
          real: bgOf(rec),
          fg: rgba(getComputedStyle(rec.querySelector('.mg-day')).color),
          clip: getComputedStyle(rec).backgroundClip,
          pad: parseFloat(getComputedStyle(rec).paddingLeft),
        } : null,
        levels,
        selected: sel ? {
          bg: rgba(getComputedStyle(sel).backgroundColor),
          ring: rgba(getComputedStyle(sel).boxShadow),
          inset: /inset/.test(getComputedStyle(sel).boxShadow),
          tint: Number(getComputedStyle(sel, '::before').opacity),
          dayFg: rgba(getComputedStyle(sel.querySelector('.mg-day')).color),
          valFg: rgba(getComputedStyle(sel.querySelector('.mg-val')).color),
        } : null,
      };
    });
    const lum = (c) => {
      const v = [c.r, c.g, c.b].map((x) => x / 255).map((x) => (x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4)));
      return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
    };
    const ratio = (a, b) => {
      const [x, y] = [lum(a), lum(b)];
      return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
    };
    const over = (f, b) => ({ r: f.r * f.a + b.r * (1 - f.a), g: f.g * f.a + b.g * (1 - f.a), b: f.b * f.a + b.b * (1 - f.a), a: 1 });
    const same = (a, b) => a && b && ['r', 'g', 'b'].every((k) => Math.abs(a[k] - b[k]) <= 1) && Math.abs(a.a - b.a) <= 0.02;

    const check = (look, theme) => {
      // 格子是纸不是板：一格都不许有不透明底色，格线也不许靠实色底画
      expect(look.grid.bg.a, theme + '：格线不能再靠实色 background 画').toBe(0);
      expect(look.grid.gap === 'normal' || parseFloat(look.grid.gap) === 0, theme + '：不再用 gap + 底色当格线').toBe(true);
      expect(look.empty.bg.a, theme + '：空日就是纸（透明底）').toBe(0);
      const hole = Math.abs(lum(look.empty.real) - lum(look.cardBg));
      expect(hole, theme + `：空日与卡片底色的亮度差 ${hole.toFixed(4)}（>0.02 就是把纸挖了个洞）`).toBeLessThan(0.02);

      // 四档墨：半透明、只变明度；相邻 ≥1.25，最深一档对纸 ≥3.0
      const washes = look.washes.map((c) => over(c, look.cardBg));
      look.washes.forEach((c, i) => {
        expect(c.a, theme + `：第 ${i + 1} 档墨必须是半透明的`).toBeGreaterThan(0);
        expect(c.a, theme + `：第 ${i + 1} 档墨不许把纸盖死`).toBeLessThan(1);
      });
      for (let i = 1; i < washes.length; i++) {
        const r = ratio(washes[i], washes[i - 1]);
        expect(r, theme + `：墨阶 ${i + 1} 应比 ${i} 深（相邻对比 ${r.toFixed(2)}）`).toBeGreaterThanOrEqual(1.25);
      }
      expect(ratio(washes[0], look.cardBg), theme + '：最浅一档也要与空白日分开（≥1.25:1）').toBeGreaterThanOrEqual(1.25);
      // 深色纸能给的台阶比浅色小（再深就进中间调死区）；两根都必须≥3.0，否则最深一档在纸上读不出来
      expect(ratio(washes[3], look.cardBg), theme + '：最深一档对纸面要够响（≥3.0:1）').toBeGreaterThanOrEqual(3.0);

      // 格子里的字压在每一档墨上都要达 AA（12px / 14px 都按 4.5 算）
      // 格子里的字压在每一档墨上都要达 AA（12px / 14px 都按 4.5 算）。
      // 字色按**那一档实际用的色**取：最深一档在深色纸上会翻成深墨，写死 tokens.fg 就测不到它。
      const inkOf = (lv) => (look.levels.find((x) => x.lv === String(lv)) || {}).fg
        || (Number(lv) === 4 ? look.tokens.mgInk4 : look.tokens.fg);
      washes.forEach((c, i) => {
        const ink = inkOf(i + 1);
        expect(ratio(ink, c), theme + `：墨阶 ${i + 1} 上的日期与读数要达 AA`).toBeGreaterThanOrEqual(4.5);
      });

      const r = look.record;
      expect(r.bg.a, theme + '：有记录就该染墨').toBeGreaterThan(0);
      // 洗墨只铺内容区、四周留纸边：相邻两天同档时不连成一整块。
      // 档位那条用 background-color 写不是因为洁癖：background 简写会把 clip 重置回
      // border-box，纸边会整块消失而颜色、对比度一切照旧（实测过）。
      expect(r.clip, theme + '：洗墨必须 content-box 裁剪（background 简写会把 clip 重置掉）').toBe('content-box');
      expect(r.pad, theme + '：洗墨四周要留出纸边（padding 归零就回到铺满）').toBeGreaterThan(0);
      expect(same(r.bg, look.washes[Number(look.levels[0].lv) - 1]), theme + '：格子底色就是那一档墨').toBe(true);
      expect(same(r.fg, inkOf(look.levels[0].lv)), theme + '：染墨的格子日期走这一档的字色，不走次要灰').toBe(true);

      // 四档在真实格子上也逐级变深（不是只在 token 里成立）
      const seen = new Map();
      for (const x of look.levels) if (!seen.has(x.lv)) seen.set(x.lv, x.bg.a);
      const ordered = [...seen.entries()].sort((a, b) => Number(a[0]) - Number(b[0]));
      for (let i = 1; i < ordered.length; i++) {
        expect(ordered[i][1], theme + `：墨阶 ${ordered[i][0]} 应比 ${ordered[i - 1][0]} 深`).toBeGreaterThan(ordered[i - 1][1]);
      }

      // 今天 = 刻章（金环 + 墨字），不是填一块金
      const t = look.today;
      expect(t, theme + '：今天那格应存在').toBeTruthy();
      expect(t.radius, theme + '：今天的章是圆的').toBe('50%');
      expect(t.size, theme + '：章要够大（至少 18px）').toBeGreaterThanOrEqual(18);
      expect(t.bg.a, theme + '：今天不填底色').toBe(0);
      expect(same(t.ring, look.tokens.strong), theme + '：今天的章走主强调金').toBe(true);
      expect(ratio(t.fg, look.cardBg), theme + '：章里的数字要达 AA').toBeGreaterThanOrEqual(4.5);
    };

    check(await read(), '亮色');

    // 普通的一天（有记录、不是今天）：选中只加金环与极淡暖底，墨与读数都不动
    const pick = await page.evaluate(() => {
      const el = [...document.querySelectorAll('#month-grid .mg-cell[data-lv]')]
        .find((c) => c.dataset.date && !c.classList.contains('is-today') && c.getAttribute('data-lv') !== '0');
      return el ? el.dataset.date : '';
    });
    expect(pick, '应有一天可点（有记录、非今天）').toBeTruthy();
    await page.locator(`#month-grid .mg-cell[data-date="${pick}"]`).click();
    const picked = await read();
    expect(picked.selected, '选中态应在刚点的那天').toBeTruthy();
    expect(picked.selected.bg.a, '选中不抹掉这天的热力（底色仍是那一档墨）').toBeGreaterThan(0);
    expect(picked.selected.tint, '选中那层极淡暖底在（::before）').toBe(1);
    expect(same(picked.selected.ring, picked.tokens.strong), '选中靠主强调金描边').toBe(true);
    expect(picked.selected.inset, '描边留在格子内（不撑开邻居）').toBe(true);
    expect(same(picked.selected.dayFg, picked.tokens.fg), '选中的日期仍是墨色').toBe(true);
    expect(same(picked.selected.valFg, picked.tokens.fg), '选中的读数仍是墨色').toBe(true);
    check(picked, '亮色·选中');

    await page.getByRole('button', { name: '设置' }).click();
    await page.locator('#theme-seg-dark').click();
    await page.keyboard.press('Escape');
    await expect(page.locator('html')).toHaveClass(/dark/);
    const dark = await read();
    expect(dark.selected.bg.a, '暗色选中也不抹掉热力').toBeGreaterThan(0);
    check(dark, '暗色·选中');
  });

  test('宽屏：读数与日期在同一行（读数落到格子对角，会被读成隔壁那天的数）', async ({ page }) => {
    // 当月必须真有记录：默认样例记在一二月，当月一笔没有时每个格子都是空的
    await openWith(page, { ...sampleState(), expenses: [{ id: 'row-1', date: today.slice(0, 8) + '01', amount: 99, note: '', tags: {} }] });
    const look = await page.evaluate(() => {
      const cell = document.querySelector('#month-grid .mg-cell[data-lv]:not([data-lv="0"]):not(.is-blank)');
      const r = (s) => cell.querySelector(s).getBoundingClientRect();
      const c = cell.getBoundingClientRect();
      const box = (x) => ({ l: x.left - c.left, b: x.bottom });
      return { day: box(r('.mg-day')), val: box(r('.mg-val')), w: c.width };
    });
    expect(look.w, '宽屏一格应有百来像素：这条断的是「同一行」，窄屏两行式不适用').toBeGreaterThan(90);
    expect(Math.abs(look.day.b - look.val.b), '日期与读数共用一条基线（不是左上 / 右下两个角）').toBeLessThanOrEqual(2);
    expect(look.val.l - look.day.l, '读数在日期右侧，而不是隔着一整格').toBeGreaterThan(20);
  });

  test('日历不贴在左边：左右留白相等且没被撑满', async ({ appPage: page }) => {
    const gap = await page.evaluate(() => {
      const card = document.getElementById('month-grid-card');
      const cs = getComputedStyle(card);
      const rect = card.getBoundingClientRect();
      const grid = document.getElementById('month-grid').getBoundingClientRect();
      return {
        left: grid.left - (rect.left + parseFloat(cs.paddingLeft)),
        right: rect.right - parseFloat(cs.paddingRight) - grid.right,
      };
    });
    expect(Math.abs(gap.left - gap.right), `左 ${gap.left} / 右 ${gap.right}`).toBeLessThanOrEqual(1);
    expect(gap.left, '宽屏下它不是撑满的：撑满时居中与否看不出区别，这条会把两边都变成 0').toBeGreaterThan(20);
  });

  test('卡头：月份当标题、箭头贴在它两侧，汇总与色阶左右两缘都落在月历那一列上', async ({ appPage: page }) => {
    const read = () => page.evaluate(() => {
      const card = document.getElementById('month-grid-card');
      const box = (s) => card.querySelector(s).getBoundingClientRect();
      const grid = box('#month-grid'), legend = box('.mg-legend'), summary = box('#month-grid-summary');
      const titlebar = box('.mg-titlebar'), toolbar = box('.mg-head .toolbar'), label = box('#month-grid-label');
      const arrows = [...card.querySelectorAll('.mg-arrow')].map((b) => b.getBoundingClientRect());
      const center = (r) => r.top + r.height / 2;
      const sameRow = (a, b) => Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top);
      const bands = (rects) => {
        const ys = rects.map(center).sort((a, b) => a - b);
        let count = 0, last = -Infinity;
        for (const y of ys) if (y - last > 6) { count++; last = y; }
        return count;
      };
      return {
        viewport: window.innerWidth,
        docScroll: document.documentElement.scrollWidth,
        cardScroll: card.scrollWidth,
        cardWidth: card.clientWidth,
        summaryVsGridLeft: Math.abs(summary.left - grid.left),
        legendVsGridRight: Math.abs(grid.right - legend.right),
        legendOnSummaryRow: sameRow(summary, legend),
        metaBelowTitle: summary.top >= titlebar.bottom - 1,
        prevBeforeLabel: arrows[0].right <= label.left + 1 && sameRow(arrows[0], label),
        nextAfterLabel: arrows[1].left >= label.right - 1 && sameRow(arrows[1], label),
        toolbarOnTitleRow: sameRow(toolbar, titlebar),
        toolbarBelowTitle: toolbar.top >= titlebar.bottom - 1,
        headBands: bands([titlebar, toolbar, summary]),
      };
    });

    const wide = await read();
    expect(wide.summaryVsGridLeft, '汇总左缘压在月历左缘上（不是卡片内边距那条线）').toBeLessThanOrEqual(1);
    expect(wide.legendVsGridRight, '色阶右缘压在月历右缘上').toBeLessThanOrEqual(1);
    expect(wide.metaBelowTitle, '宽屏：汇总与色阶自带一段，在月份下面').toBe(true);
    expect(wide.legendOnSummaryRow, '汇总与色阶同一行，各占一头').toBe(true);
    expect(wide.prevBeforeLabel, '上月箭头在月份左侧、同一行').toBe(true);
    expect(wide.nextAfterLabel, '下月箭头在月份右侧、同一行').toBe(true);
    expect(wide.toolbarOnTitleRow, '宽屏：「笔数｜金额」与导出跟月份同一行').toBe(true);
    expect(wide.headBands, '宽屏卡头是「月份+工具条 / 汇总+色阶」两段').toBe(2);
    expect(wide.docScroll, '宽屏不得横向溢出').toBeLessThanOrEqual(wide.viewport);

    for (const width of [390, 360, 320]) {
      await page.setViewportSize({ width, height: 900 });
      const narrow = await read();
      const label = `${width}px`;
      expect(narrow.summaryVsGridLeft, `${label}：汇总左缘仍贴月历左缘`).toBeLessThanOrEqual(1);
      expect(narrow.legendVsGridRight, `${label}：色阶右缘仍贴月历右缘`).toBeLessThanOrEqual(1);
      expect(narrow.toolbarBelowTitle, `${label}：工具条换到月份下一段，不挤标题`).toBe(true);
      expect(narrow.metaBelowTitle, `${label}：汇总仍在最下一段`).toBe(true);
      expect(narrow.prevBeforeLabel && narrow.nextAfterLabel, `${label}：箭头仍分列月份两侧`).toBe(true);
      expect(narrow.headBands, `${label}：卡头回到「月份 / 工具条 / 汇总+色阶」三段`).toBe(3);
      expect(narrow.docScroll, `${label}：页面不得横向溢出（scrollWidth ${narrow.docScroll}）`).toBeLessThanOrEqual(narrow.viewport);
      expect(narrow.cardScroll, `${label}：月份卡不得横向溢出（scrollWidth ${narrow.cardScroll}）`).toBeLessThanOrEqual(narrow.cardWidth + 1);
    }
  });

  test('图例是连续四档色阶，不是四个互不相连的小方块', async ({ appPage: page }) => {
    const look = await page.evaluate(() => {
      const swatches = [...document.querySelectorAll('.mg-legend .mg-sw')];
      const boxes = swatches.map((el) => el.getBoundingClientRect());
      const alphas = swatches.map((el) => {
        const m = getComputedStyle(el).backgroundColor.match(/rgba?\(([^)]+)\)/);
        const parts = m ? m[1].split(',').map(Number) : [];
        return parts.length > 3 ? parts[3] : 1;
      });
      return {
        count: swatches.length,
        minWidth: Math.min(...boxes.map((b) => b.width)),
        gaps: boxes.slice(1).map((b, i) => b.left - boxes[i].right),
        alphas,
        firstLeft: parseFloat(getComputedStyle(swatches[0]).borderTopLeftRadius),
        lastRight: parseFloat(getComputedStyle(swatches.at(-1)).borderTopRightRadius),
      };
    });
    expect(look.count, '四档都应出现在图例里').toBe(4);
    expect(look.minWidth, '色阶块要够宽，能看出是一段刻度').toBeGreaterThanOrEqual(16);
    expect(Math.max(...look.gaps), '四档应无缝相接成一条色阶').toBeLessThanOrEqual(1);
    expect(look.firstLeft, '色阶左端应做圆角').toBeGreaterThan(0);
    expect(look.lastRight, '色阶右端应做圆角').toBeGreaterThan(0);
    for (let i = 1; i < look.alphas.length; i++) {
      expect(look.alphas[i], `第 ${i + 1} 档应比第 ${i} 档更浓`).toBeGreaterThan(look.alphas[i - 1]);
    }
  });

  test('筛选跟着明细：不在页头，明细收起时一起收起', async ({ appPage: page }) => {
    for (const id of ['expense-search', 'expense-month-filter', 'expense-tag-filter']) {
      const inDetail = await page.evaluate((x) => !!document.getElementById(x).closest('#expense-table'), id);
      expect(inDetail, id + ' 应在明细里').toBe(true);
      const inHead = await page.evaluate((x) => !!document.getElementById(x).closest('.section-head'), id);
      expect(inHead, id + ' 不该在页头').toBe(false);
    }
    await expect(page.locator('#expense-table .filter-bar')).toBeHidden();
    await openExpenseTable(page);
    await expect(page.locator('#expense-table .filter-bar')).toBeVisible();
  });

  test('月份图切月份，明细跟着显示那个月（双向同一份月份）', async ({ appPage: page }) => {
    const monthLabel = (m) => {
      const [y, mm] = m.split('-');
      return y + '年' + Number(mm) + '月';
    };
    const emptyMonth = '2020-03';
    await openExpenseTable(page);
    await expect(page.locator('#expenses-rows .asset-row')).toHaveCount(3);

    // 月份图能切到没有任何记录的月份，明细跟着收窄成这一段
    await page.locator('#month-grid-card').getByRole('button', { name: '上个月' }).click();
    await expect(page.locator('#month-grid-label')).toContainText(monthLabel(date.addMonths(curMonth(), -1)));
    await expect(page.locator('#expense-month-filter')).toHaveValue(date.addMonths(curMonth(), -1));
    await expect(page.locator('#expense-table-summary')).toContainText(monthLabel(date.addMonths(curMonth(), -1)));
    await expect(page.locator('#expenses-list')).toBeHidden();

    // 明细下拉反过来也要带动月份图（原有单向同步不能被改坏）
    await page.selectOption('#expense-month-filter', '2026-01');
    await expect(page.locator('#month-grid-label')).toContainText('2026年1月');
    await expect(page.locator('#expenses-rows .asset-row')).toHaveCount(2);

    // 月份图切到无记录的月份，明细仍跟着走，不偷偷回落「全部时间」
    await page.evaluate((m) => setExpenseFilter({ gridMonth: m }), emptyMonth);
    await expect(page.locator('#month-grid-label')).toContainText(monthLabel(emptyMonth));
    await expect(page.locator('#expense-month-filter')).toHaveValue(emptyMonth);
    await expect(page.locator('#expenses-empty-title')).toContainText('暂无消费记录');
    await expect(page.locator('#expenses-list')).toBeHidden();
  });

  test('点一格看当天的记录（金额大的在前），再点一次收起', async ({ page }) => {
    await openWith(page, twoOnToday());
    const cell = page.locator(`#month-grid .mg-cell[data-date="${today}"]`);
    await expect(cell).toBeVisible();

    await cell.click();
    const panel = page.locator('#day-panel');
    await expect(panel).toBeVisible();
    await expect(panel).toContainText('2 笔');
    await expect(panel).toContainText('¥42.00');
    await expect(panel.locator('.asset-row:not(.list-head)')).toHaveCount(2);
    await expect(panel.locator('.asset-row:not(.list-head)').first()).toContainText('当天晚饭');
    await expect(page.locator('#expense-modal')).toBeHidden();

    await cell.click();
    await expect(panel).toBeHidden();
  });

  test('日详情只跟日历走：明细的搜索/标签筛选不改内容也不重建它', async ({ appPage: page }) => {
    await page.evaluate(() => setExpenseFilter({ gridMonth: '2026-01' }));
    await page.locator('#month-grid .mg-cell[data-date="2026-01-05"]').click();
    const panel = page.locator('#day-panel');
    await expect(panel).toBeVisible();
    await expect(panel.locator('.day-panel-head')).toContainText('1 笔');
    await expect(panel.locator('.day-panel-head')).toContainText('¥88.50');
    await page.evaluate(() => {
      window.__dayHead = document.querySelector('#day-panel .day-panel-head');
      window.__gridCell = document.querySelector('#month-grid .mg-cell[data-date="2026-01-05"]');
    });

    await openExpenseTable(page);
    await page.fill('#expense-search', '房租');
    await expect(page.locator('#expenses-rows .asset-row')).toHaveCount(1);
    await expect(panel.locator('.day-panel-head')).toContainText('¥88.50');
    await expect(panel.locator('.asset-row:not(.list-head)')).toHaveCount(1);
    const sameAfterSearch = await page.evaluate(() => ({
      head: document.querySelector('#day-panel .day-panel-head') === window.__dayHead,
      cell: document.querySelector('#month-grid .mg-cell[data-date="2026-01-05"]') === window.__gridCell,
    }));
    expect(sameAfterSearch.head, '输入搜索不该重建日详情（会打断悬停与正在看的当天记录）').toBe(true);
    expect(sameAfterSearch.cell, '输入搜索不该重建月历格子').toBe(true);

    await page.fill('#expense-search', '不存在这个词');
    await expect(page.locator('#expenses-list')).toBeHidden();
    await expect(panel).toBeVisible();
    await expect(panel.locator('.day-panel-head')).toContainText('¥88.50');

    await page.fill('#expense-search', '');
    const tagVal = await page.locator('#expense-tag-filter option').nth(2).getAttribute('value');
    await page.selectOption('#expense-tag-filter', tagVal);
    await expect(panel.locator('.day-panel-head')).toContainText('¥88.50');
    await expect(panel.locator('.asset-row:not(.list-head)')).toHaveCount(1);
  });

  test('点空格子直接开录入，日期预填那天', async ({ page }) => {
    await openWith(page, pastState());
    await page.evaluate((n) => shiftMonthGrid(-n), 12);
    const empty = dayOf(pastMonth, lastDay);
    await page.locator(`#month-grid .mg-cell[data-date="${empty}"]`).click();
    await expect(page.locator('#expense-modal')).toBeVisible();
    await expect(page.locator('#expense-date')).toHaveValue(empty);
    await expect(page.locator('#day-panel')).toBeHidden();
  });

  test('长按格子 = 记一笔（按满就开录入，松手不会再叠一层详情）', async ({ page }) => {
    await openWith(page, twoOnToday());
    const cell = page.locator(`#month-grid .mg-cell[data-date="${today}"]`);
    const box = await cell.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    // 不等松手就该看到弹窗：按时长推进，而不是靠松手触发
    await expect(page.locator('#expense-modal')).toBeVisible();
    await expect(page.locator('#expense-date')).toHaveValue(today);
    await page.mouse.up();
    await expect(page.locator('#expense-modal'), '松手那一刻的 click 不能把刚开的弹窗关掉').toBeVisible();
    await expect(page.locator('#expense-modal-title')).toHaveText('记录消费');

    await page.locator('#expense-form button:has-text("取消")').click();
    await expect(page.locator('#expense-modal')).toBeHidden();
    await expect(page.locator('#day-panel'), '长按是「记一笔」，不该顺带展开详情').toBeHidden();
  });

  // 两个入口（当天 / 整月）走同一个渲染，出网性质也一样：监听各自点击期间的外呼。
  const watchOutbound = (page) => {
    const outbound = [];
    page.on('request', (r) => {
      const url = r.url();
      if (/^https?:\/\//.test(url) && !url.startsWith('http://127.0.0.1')) outbound.push(r.method() + ' ' + url);
    });
    return outbound;
  };

  const openedReceipt = async (popup) => {
    await popup.waitForLoadState();
    expect(popup.url(), '打开的应该是当场生成的那张图').toMatch(/^blob:/);
    const png = await popup.evaluate(async () => {
      const res = await fetch(location.href);
      const buf = new Uint8Array(await res.arrayBuffer());
      return { type: res.headers.get('content-type'), head: [...buf.slice(0, 4)], size: buf.length };
    });
    expect(png.type).toContain('image/png');
    expect(png.head).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(png.size, '一张真图，不是空壳').toBeGreaterThan(2000);
  };

  test('小票：默认在新标签里打开那张图（不是默认下载）', async ({ page }) => {
    await openWith(page, twoOnToday());
    await page.locator(`#month-grid .mg-cell[data-date="${today}"]`).click();
    const outbound = watchOutbound(page);
    const opened = page.waitForEvent('popup');
    await page.locator('#day-panel').getByRole('button', { name: '小票' }).click();
    const popup = await opened;
    await openedReceipt(popup);
    await expect(page.locator('#toast-area .toast', { hasText: '小票已打开，可另存为' })).toBeVisible();
    expect(outbound, '导出小票不该有任何外呼（账本不出机器）').toEqual([]);
    await page.locator('#expense-modal').waitFor({ state: 'hidden' }).catch(() => {});
    await popup.close();
  });

  test('小票：整月一张（不只能导单天），也是新标签里打开', async ({ page }) => {
    await openWith(page, twoOnToday());
    const outbound = watchOutbound(page);
    const opened = page.waitForEvent('popup');
    await page.locator('#month-grid-card').getByRole('button', { name: '小票' }).click();
    const popup = await opened;
    await openedReceipt(popup);
    expect(outbound, '整月小票同样不许有外呼').toEqual([]);
    await popup.close();
  });

  test('小票：弹窗被拦才回落下载，文件名仍跟着范围走', async ({ page }) => {
    await openWith(page, twoOnToday());
    await page.evaluate(() => { window.open = () => null; });
    const [day] = await Promise.all([
      page.waitForEvent('download'),
      (async () => {
        await page.locator(`#month-grid .mg-cell[data-date="${today}"]`).click();
        await page.locator('#day-panel').getByRole('button', { name: '小票' }).click();
      })(),
    ]);
    expect(day.suggestedFilename()).toBe('receipt-' + today + '.png');
    await expect(page.locator('#toast-area .toast', { hasText: '小票已导出' })).toBeVisible();

    const [month] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('#month-grid-card .toolbar').getByRole('button', { name: '小票' }).click(),
    ]);
    expect(month.suggestedFilename()).toBe('receipt-' + today.slice(0, 7) + '.png');
  });

  test('连续没记录到阈值才提一句，天数在设置里配', async ({ page }) => {
    const daysAgo = (n) => {
      const d = new Date();
      d.setDate(d.getDate() - n);
      return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
    };
    await openWith(page, {
      ...sampleState(),
      expenses: [{ id: 'gap-1', date: daysAgo(3), amount: 10, note: '三天前', tags: { 'ec-pay': '微信', 'ec-type': '餐饮' } }],
    });
    const summary = page.locator('#month-grid-summary');
    const gapNote = page.locator('#month-grid-gap');
    await expect(gapNote).toBeHidden();
    await expect(summary).not.toContainText('连续');

    await openSettings(page);
    await page.locator('#expense-gap-days').fill('2');
    await page.locator('#expense-gap-days').press('Tab');
    expect(await page.evaluate(() => state.expenseGapDays), '天数要落盘').toBe(2);
    await page.evaluate(() => closeModal('settings-modal'));
    await expect(gapNote).toBeVisible();
    await expect(gapNote).toContainText('已连续 2 天没有记录');

    await openSettings(page);
    await page.locator('#expense-gap-days').fill('0');
    await page.locator('#expense-gap-days').press('Tab');
    await page.evaluate(() => closeModal('settings-modal'));
    await expect(gapNote).toBeHidden();
  });

  test('六行月与空月份：非本月只做到「没有数字」，格线照画、不缺角', async ({ page }) => {
    await openWith(page, { ...sampleState(), expenses: [] });

    const readGrid = () => page.evaluate(() => {
      const cells = [...document.querySelectorAll('#month-grid .mg-cell')];
      const blank = cells.filter((c) => c.classList.contains('is-blank'));
      const alphaOf = (color) => {
        const m = String(color).match(/rgba?\(([^)]+)\)/);
        if (!m) return 1;
        const parts = m[1].split(',').map((x) => Number(x.trim()));
        return parts.length > 3 ? parts[3] : 1;
      };
      return {
        rows: cells.length / 7,
        days: cells.filter((c) => !c.classList.contains('is-blank')).length,
        blanks: blank.length,
        blankText: blank.map((c) => c.textContent.trim()).join(''),
        blankBorders: blank.map((c) => {
          const s = getComputedStyle(c);
          return { right: alphaOf(s.borderRightColor), bottom: alphaOf(s.borderBottomColor) };
        }),
        unrecordedDays: cells.filter((c) => c.getAttribute('data-lv') === '0').length,
        dayTexts: cells.filter((c) => !c.classList.contains('is-blank')).map((c) => c.querySelector('.mg-day').textContent.trim()),
      };
    });

    await page.evaluate(() => setExpenseFilter({ gridMonth: '2026-08' }));
    await expect(page.locator('#month-grid-label')).toContainText('2026年8月');
    const aug = await readGrid();
    expect(aug.rows, '2026-08 是六行月（1 号周六）').toBe(6);
    expect(aug.days, '31 天一天不少').toBe(31);
    expect(aug.blanks, '5 个前置 + 6 个补尾').toBe(11);
    expect(aug.blankText, '非本月不写数字').toBe('');
    expect(
      Math.min(...aug.blankBorders.flatMap((b) => [b.right, b.bottom])),
      '非本月格子的 border-color 不能是透明的（旧实现把格线一起抽掉，月初月末缺角）'
    ).toBeGreaterThan(0);
    expect(aug.dayTexts[0], '本月没记账仍写日期').toBe('1');
    expect(aug.dayTexts.at(-1), '本月最后一天仍写日期').toBe('31');

    await page.evaluate(() => setExpenseFilter({ gridMonth: '2020-03' }));
    await expect(page.locator('#month-grid-label')).toContainText('2020年3月');
    const empty = await readGrid();
    expect(empty.rows, '2020-03 也是六行月').toBe(6);
    expect(empty.days, '空月份仍排满 31 天').toBe(31);
    expect(empty.unrecordedDays, '31 天全是「没记账」而不是「非本月」').toBe(31);
    expect(Math.min(...empty.blankBorders.flatMap((b) => [b.right, b.bottom])), '空月份同样不许缺格线').toBeGreaterThan(0);
  });
});

test.describe('图表初始化与空态', () => {
  test('资产分布：echarts 在对应容器上初始化', async ({ appPage: page }) => {
    await gotoAssetsTab(page, 'chart');
    await expect(page.locator('#sunburst-chart')).toBeVisible();
    await expect(page.locator('#chart-empty')).toBeHidden();
    // 图表渲染排在新面板布局好之后（afterTabPaint），init 晚于容器可见。
    // 图表库是**按需加载**的：脚本注入途中 `__echartsCalls` 还不存在，
    // 裸读会抛 TypeError，而 expect.poll 遇到抛错是直接失败、不重试（同文件其它调用点早已加上守卫，
    // 这两处漏了，症状是「本机必红、CI 绿」的假红/假绿摇摆）。
    await expect
      .poll(() => page.evaluate(() => (window.__echartsCalls ? window.__echartsCalls.init : [])))
      .toContain('sunburst-chart');
    await expect
      .poll(() => page.evaluate(() => (window.__echartsCalls ? window.__echartsCalls.setOption.length : 0)))
      .toBeGreaterThan(0);
  });

  test('切过去又立刻切走：不得把图画进已隐藏的容器（0×0 init）', async ({ appPage: page }) => {
    // 原先 switchTab 用 setTimeout(100) 排渲染：切到「资产分布」后 100ms 内切回去，
    // 时间一到仍会在**已经 display:none 的容器**上 echarts.init。真实浏览器实测实例尺寸 0×0
    // ——正是 AGENTS 里「隐藏容器不得 init」那条：拿 0 去 init，之后 setOption 也修不回来。
    await gotoAssets(page);
    await page.evaluate(() => { switchTab('chart'); switchTab('assets'); });
    await expect(page.locator('#tab-chart')).toBeHidden();
    await expect.poll(() => page.evaluate(() => (window.__echartsCalls ? window.__echartsCalls.init.length : 0))).toBe(0);
    const sizes = await page.evaluate(() =>
      Object.fromEntries(Object.entries((window.__echartsCalls || {}).instances || {}).map(([k, v]) => [k, [v.getWidth(), v.getHeight()]])));
    for (const [id, [w, h]] of Object.entries(sizes)) {
      expect(w > 0 && h > 0, `${id} 被 init 成了 ${w}×${h}（隐藏容器）`).toBe(true);
    }
    // 真正进入时仍要照常渲染（守卫不能把它一起挡掉）：按需加载完成后才 init
    await page.locator('#tabs-assets .tab-btn[data-tab="chart"]').click();
    await expect.poll(() => page.evaluate(() => (window.__echartsCalls ? window.__echartsCalls.init : []))).toContain('sunburst-chart');
  });

  test('图表库还在加载时切走：不得在隐藏容器 init（回来再重画）', async ({ appPage: page }) => {
    // 等待库的渲染挂起期间用户切走：旧实现 await 回来直接 echarts.init 到 display:none 的容器上。
    await page.route('**/echarts*.js', async (route) => {
      await new Promise((r) => setTimeout(r, 400));
      await route.fallback();
    });
    const loading = page.waitForRequest((r) => /echarts/.test(r.url()));
    await page.locator('#tabs-expenses .tab-btn[data-tab="expense-chart"]').click();
    await loading;
    await page.locator('#tabs-expenses .tab-btn[data-tab="expenses"]').click();
    await expect.poll(() => page.evaluate(() => !!window.echarts)).toBe(true);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    expect(
      await page.evaluate(() => (window.__echartsCalls ? window.__echartsCalls.init.length : 0)),
      '加载完成时容器已隐藏，不得 init'
    ).toBe(0);
    await page.locator('#tabs-expenses .tab-btn[data-tab="expense-chart"]').click();
    await expect
      .poll(() => page.evaluate(() => (window.__echartsCalls ? window.__echartsCalls.init : [])))
      .toContain('expense-sunburst-chart');
    const sizes = await page.evaluate(() => {
      const el = document.getElementById('expense-sunburst-chart');
      const inst = window.__echartsCalls.instances['expense-sunburst-chart'];
      return { el: [el.clientWidth, el.clientHeight], inst: [inst.getWidth(), inst.getHeight()] };
    });
    expect(sizes.el[0] > 0 && sizes.el[1] > 0).toBe(true);
    expect(sizes.inst).toEqual(sizes.el);
  });

  test('旭日图空态：所选维度无数据时不留空白画布', async ({ page }) => {
    const s = sampleState();
    s.categories.push({ id: 'cat-empty', name: '空维度', builtin: false, tags: ['甲', '乙'] });
    await openWith(page, s);
    await gotoAssetsTab(page, 'chart');
    await page.selectOption('#chart-category-select', 'cat-empty');
    await expect(page.locator('#chart-empty')).toBeVisible();
    await expect(page.locator('#sunburst-chart')).toBeHidden();
    await expect(page.locator('#tab-chart .chart-stage')).toHaveCount(1);
    await expect(page.locator('#tab-chart .chart-stage')).toBeHidden();
    await expect(page.locator('#chart-legend-head')).toBeHidden();
  });

  test('历史净值空态：图表与操作提示一起收起', async ({ blankPage: page }) => {
    await gotoAssetsTab(page, 'history');
    await expect(page.locator('#history-empty')).toBeVisible();
    await expect(page.locator('#history-chart')).toBeHidden();
    await expect(page.locator('#tab-history .chart-stage')).toHaveCount(1);
    await expect(page.locator('#tab-history .chart-stage')).toBeHidden();
    await expect(page.locator('#tab-history .chart-stage > p')).toBeHidden();
    await expect(page.locator('#history-category-select')).toBeHidden();
    await expect(page.locator('#history-mode-toggle')).toBeHidden();
    await expect(page.locator('#history-compare-btn')).toBeHidden();
    await expect(page.locator('#history-record-area')).toBeHidden();
  });

  test('历史净值只有一条快照时，仍保留覆盖更新入口', async ({ blankPage: page }) => {
    await gotoAssetsTab(page, 'history');
    await page.locator('#history-empty .btn-gold').click();
    await expect(page.locator('#snapshot-note-modal')).toBeVisible();
    await page.locator('#snapshot-note-modal .btn-gold').first().click();
    await expect(page.locator('#snapshots-list .row-hit')).toHaveCount(1);
    await expect(page.locator('#history-record-area')).toBeVisible();
    await expect(page.locator('#history-record-area')).toContainText('覆盖更新');
  });

  test('资产分布空态：没有资产时不留下空筛选器', async ({ blankPage: page }) => {
    await gotoAssetsTab(page, 'chart');
    await expect(page.locator('#chart-empty')).toBeVisible();
    await expect(page.locator('#chart-category-select')).toBeHidden();
    await expect(page.locator('#chart-type-toggle')).toBeHidden();
  });

  test('窄屏历史净值：迷你差额条收起，精确金额仍保留', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const s = sampleState();
    const snap = (month, totalCNY) => ({
      month, note: '', totalCNY,
      currencyRates: { ...s.rates },
      assets: s.assets.map((a) => ({ ...a, tags: { ...a.tags } })),
      updatedAt: month + '-01T00:00:00.000Z',
    });
    await openWith(page, { ...s, snapshots: [snap('2026-01', 180000), snap('2026-02', 190000)] });
    await gotoAssets(page, 'history');
    const track = page.locator('#snapshots-list .cmp-mini-track').first();
    await expect(track).toBeHidden();
    await expect(page.locator('#snapshots-list .snapshot-row').first()).toContainText('较上月');
    await expect(page.locator('#snapshots-list .diff-inline').first()).toHaveCSS('white-space', 'nowrap');
  });

  test('消费分布空态：没有数据时不留下空白筛选器', async ({ blankPage: page }) => {
    await page.locator('#tabs-expenses .tab-btn[data-tab="expense-chart"]').click();
    await expect(page.locator('#expense-chart-empty')).toBeVisible();
    await expect(page.locator('#expense-chart-toolbar')).toBeHidden();
  });

  test('消费趋势：已设预期月消费时读数卡出现并显示参考线数值', async ({ appPage: page }) => {
    await page.locator('#tabs-expenses .tab-btn[data-tab="expense-trend"]').click();
    await expect(page.locator('#expense-trend-chart')).toBeVisible();
    await expect(page.locator('#month-pace-card')).toBeVisible();
    await expect(page.locator('#pace-expense')).toHaveText('¥5,000.00');
  });

  test('消费趋势：未设预期月消费时读数卡全部隐藏', async ({ blankPage: page }) => {
    await page.locator('#tabs-expenses .tab-btn[data-tab="expense-trend"]').click();
    await expect(page.locator('#expense-trend-empty')).toBeVisible();
    await expect(page.locator('#tab-expense-trend .chart-stage')).toHaveCount(1);
    await expect(page.locator('#tab-expense-trend .chart-stage')).toBeHidden();
    await expect(page.locator('#tab-expense-trend .chart-stage > p')).toBeHidden();
    await expect(page.locator('#expense-trend-category-select')).toBeHidden();
    await expect(page.locator('#expense-trend-mode-toggle')).toBeHidden();
    await expect(page.locator('#expense-trend-compare-btn')).toBeHidden();
    await expect(page.locator('#month-pace-card')).toBeHidden();
    await expect(page.locator('#runway-card')).toBeHidden();
  });
});

test.describe('本月预算卡（消费趋势）', () => {
  // 冻结时钟：卡里的「已花」按月聚合、「余下天数」按今天算，不冻就随真实日期漂移。
  // 必须 before goto（addInitScript 同层），否则首屏渲染已经用真实时间跑过一遍。
  const openTrendAt = async (page, state, iso) => {
    await page.clock.setFixedTime(new Date(iso));
    await openWith(page, state);
    await page.locator('#tabs-expenses .tab-btn[data-tab="expense-trend"]').click();
    await expect(page.locator('#month-pace-card')).toBeVisible();
  };

  const withMonthExpenses = (amounts, month = '2026-10') => ({
    ...sampleState(),
    expenses: amounts.map((a, i) => ({
      id: 'e-m' + i, date: `${month}-${String(i + 1).padStart(2, '0')}`, amount: a, note: '当月支出', tags: {},
    })),
  });

  const resolvedColor = (page, name) => page.evaluate((v) => {
    const probe = document.createElement('div');
    probe.style.color = `var(${v})`;
    document.body.appendChild(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    return c;
  }, name);

  test('未超支：报剩余、余下天数与日均，不出现时间进度对照', async ({ page }) => {
    await openTrendAt(page, withMonthExpenses([600, 400]), '2026-10-06T10:00:00');
    await expect(page.locator('#pace-num')).toHaveText('¥1,000.00');
    await expect(page.locator('#pace-pct')).toHaveText('20.0%');
    await expect(page.locator('#pace-note')).toHaveText('预算剩 ¥4,000.00 · 余 26 天 · 日均 ¥153.85');
    await expect(page.locator('#month-pace-card .cov-marker')).toHaveCount(0);
    await expect(page.locator('#month-pace-card')).not.toContainText('时间进度');
    const fillBg = await page.locator('#pace-fill').evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(fillBg).toBe(await resolvedColor(page, '--verdigris'));
  });

  test('超支：剩余归零、给出超出额，尺子与读数转警示色', async ({ page }) => {
    await openTrendAt(page, withMonthExpenses([3200, 2600]), '2026-10-06T10:00:00');
    await expect(page.locator('#pace-pct')).toHaveText('116.0%');
    await expect(page.locator('#pace-note')).toHaveText('已超预算 ¥800.00 · 本月额度已用完');
    await expect(page.locator('#pace-fill')).toHaveCSS('width', await page.locator('#month-pace-card .cov-track')
      .evaluate((el) => getComputedStyle(el).width));
    const fillBg = await page.locator('#pace-fill').evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(fillBg).toBe(await resolvedColor(page, '--down'));
    await expect(page.locator('#pace-note')).toHaveCSS('color', await resolvedColor(page, '--down'));
  });

  test('预算将尽（≥90%）但未超支：尺子与读数转警示色，仍报剩余', async ({ page }) => {
    await openTrendAt(page, withMonthExpenses([4600]), '2026-10-06T10:00:00');
    await expect(page.locator('#pace-pct')).toHaveText('92.0%');
    await expect(page.locator('#pace-note')).toContainText('预算剩 ¥400.00');
    const fillBg = await page.locator('#pace-fill').evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(fillBg).toBe(await resolvedColor(page, '--warning'));
    const pctColor = await page.locator('#pace-pct').evaluate((el) => getComputedStyle(el).color);
    expect(pctColor, '读数与尺子同一档警示色').toBe(await resolvedColor(page, '--warning'));
  });

  test('打平：预算刚好花完，没有可叙述的差额', async ({ page }) => {
    await openTrendAt(page, withMonthExpenses([5000]), '2026-10-06T10:00:00');
    await expect(page.locator('#pace-pct')).toHaveText('100.0%');
    await expect(page.locator('#pace-note')).toBeHidden();
  });

  test('月初当天：余下天数含今天，分母不为 0', async ({ page }) => {
    await openTrendAt(page, withMonthExpenses([]), '2026-10-01T09:00:00');
    await expect(page.locator('#pace-note')).toHaveText('预算剩 ¥5,000.00 · 余 31 天 · 日均 ¥161.29');
  });
});

test.describe('读数卡的自定月消费（只对本卡生效）', () => {
  const openRunway = async (page) => {
    await page.locator('#tabs-expenses .tab-btn[data-tab="expense-trend"]').click();
    await page.locator('#runway-guide button').click();
    await expect(page.locator('#runway-modal')).toBeVisible();
  };

  test('默认带出已填的预期月消费；改后只影响本卡，全局预期与存档不被回写', async ({ appPage: page }) => {
    await openRunway(page);
    await expect(page.locator('#runway-expectation')).toHaveValue('5,000');
    await expect(page.locator('#runway-preview')).toHaveText('勾选标签后这里显示结果');

    await page.locator('#runway-tag-groups .tag-choice', { hasText: '活期现金' }).first().click();
    await expect(page.locator('#runway-preview')).toContainText('¥5,000.00');

    await page.locator('#runway-expectation').fill('9000');
    await expect(page.locator('#runway-preview')).toContainText('¥9,000.00');
    await page.locator('#runway-modal .btn-gold').click();
    await expect(page.locator('#runway-modal')).toBeHidden();

    await expect(page.locator('#runway-expense-name')).toHaveText('月消费（自定）');
    await expect(page.locator('#runway-expense')).toHaveText('¥9,000.00');
    await expect(page.locator('#pace-expense')).toHaveText('¥5,000.00');

    const stored = await readStored(page);
    expect(stored.runwayExpectation).toBe(9000);
    expect(stored.expenseExpectation).toBe(5000); // 自定值不得回填全局预期月消费
  });

  test('自定值持久化（刷新后仍在），清空则回落全局预期', async ({ appPage: page }) => {
    await openRunway(page);
    await page.locator('#runway-tag-groups .tag-choice', { hasText: '活期现金' }).first().click();
    await page.locator('#runway-expectation').fill('2000');
    await page.locator('#runway-modal .btn-gold').click();
    await expect(page.locator('#runway-expense')).toHaveText('¥2,000.00');

    await page.reload();
    await waitReady(page);
    await page.locator('#tabs-expenses .tab-btn[data-tab="expense-trend"]').click();
    await expect(page.locator('#runway-expense')).toHaveText('¥2,000.00');

    await page.locator('#runway-reading button').click();
    await page.locator('#runway-expectation').fill('');
    await page.locator('#runway-modal .btn-gold').click();
    await expect(page.locator('#runway-expense-name')).toHaveText('预期月消费');
    await expect(page.locator('#runway-expense')).toHaveText('¥5,000.00');
    expect((await readStored(page)).runwayExpectation).toBe(0);

    await page.locator('#runway-reading button').click();
    await expect(page.locator('#runway-expectation')).toHaveValue('5,000');

    await page.locator('#runway-expectation').fill('9000');
    await page.locator('[onclick="useDefaultRunwayExpectation()"]').click();
    await expect(page.locator('#runway-expectation')).toHaveValue('5,000');

    await page.locator('#runway-expectation').fill('5000');
    await page.locator('#runway-modal .btn-gold').click();
    await expect(page.locator('#runway-expense-name')).toHaveText('预期月消费');
    expect((await readStored(page)).runwayExpectation).toBe(0);
  });
});

test.describe('弹窗与提示', () => {
  test('ESC 关闭最上层弹窗', async ({ appPage: page }) => {
    await page.locator('#tab-expenses button:has-text("记录消费")').click();
    await expect(page.locator('#expense-modal')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#expense-modal')).toBeHidden();
  });

  test('确认框叠在别的弹窗上时，指针与 ESC 都落到确认框（不是那层被盖住的）', async ({ appPage: page }) => {
    // 15 个遮罩的 z-index 都是同一个值，谁在上面只由 DOM 次序决定。确认框在 DOM 里排在
    // 消费分类弹窗**之前**，于是「编辑分类 → 删掉有引用的标签 → 弹确认」时确认框整个被盖住：
    // Playwright 实测 clicks 被 <form id="expense-category-form"> 拦截，真实用户看到的则是
    // 「点确认没反应、点取消也没反应」，而 ESC 会把**下层**弹窗关掉。
    await page.locator('#tabs-expenses .tab-btn[data-tab="expense-categories"]').click();
    await page.locator('#expense-categories-list .card', { hasText: '消费类型' }).getByRole('button', { name: '编辑' }).click();
    await expect(page.locator('#expense-category-modal')).toBeVisible();
    await page.fill('#expense-cat-tags', '住房'); // 移除仍被引用的「餐饮」→ 确认框
    await page.locator('#expense-category-form button[type="submit"]').click();
    await expect(page.locator('#confirm-modal')).toBeVisible();
    await expect(page.locator('#expense-category-modal'), '分类弹窗仍开着（确认框是叠在它上面）').toBeVisible();

    // 命中测试：确认按钮中心点上，最上层的元素必须属于确认框
    const hit = await page.evaluate(() => {
      const r = document.getElementById('confirm-ok-btn').getBoundingClientRect();
      const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return { covered: !!el && !el.closest('#confirm-modal') };
    });
    expect(hit.covered, '确认按钮必须真的在最上层（同 z-index 时 DOM 次序说了算）').toBe(false);

    // ESC 也必须落在最上层：关掉确认框、下层弹窗留着
    await page.keyboard.press('Escape');
    await expect(page.locator('#confirm-modal')).toBeHidden();
    await expect(page.locator('#expense-category-modal'), 'ESC 不能关掉被叠住的那层').toBeVisible();

    await page.locator('#expense-category-form button[type="submit"]').click();
    await expect(page.locator('#confirm-modal')).toBeVisible();
    await page.locator('#confirm-modal button:has-text("取消")').click();
    await expect(page.locator('#confirm-modal')).toBeHidden();
    const st = await readStored(page);
    expect(st.expenseCategories.find((c) => c.id === 'ec-type').tags).toEqual(['餐饮', '住房']);
  });

  test('确认框走 ESC：取消而非执行回调', async ({ appPage: page }) => {
    await gotoAssetsTab(page);
    await page.locator('#assets-rows .asset-row', { hasText: '汇丰香港储蓄' }).getByRole('button', { name: '删除' }).click();
    await expect(page.locator('#confirm-modal')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#confirm-modal')).toBeHidden();
    await expect(page.locator('#assets-rows .asset-row')).toHaveCount(3);
  });

  test('提示便条是唯一出口且会自动退场', async ({ appPage: page }) => {
    await page.locator('#tab-expenses button:has-text("记录消费")').click();
    await page.fill('#expense-amount', '0');
    await page.clock.install();
    await page.locator('#expense-form button:has-text("保存")').click();
    await expect(page.locator('#toast-area .toast', { hasText: '金额必须大于 0' })).toBeVisible();
    await page.clock.runFor(3000);
    await expect(page.locator('#toast-area .toast', { hasText: '金额必须大于 0' })).toBeHidden();
  });

  test('错误的播报档位是 assertive，成功/知会是 polite（读屏器只认 live region 的档位）', async ({ appPage: page }) => {
    // 便条容器原先写死 aria-live="polite"：22 处 error 全都被排队到用户下次操作之后才念，
    // 而 error 的语义是「出错了、等你处理」——降级成「顺口提一句」。
    // 判据（toastLiveMode）在 logic.js 单测里钉住，这里验的是**它真的写到了 DOM 上**。
    await expect(page.locator('#toast-area')).toHaveAttribute('aria-live', 'polite');

    // error 便条：档位必须切到 assertive
    await page.locator('#tab-expenses button:has-text("记录消费")').click();
    await page.fill('#expense-amount', '0');
    await page.locator('#expense-form button:has-text("保存")').click();
    await expect(page.locator('#toast-area .toast', { hasText: '金额必须大于 0' })).toBeVisible();
    await expect(page.locator('#toast-area'), '出错的便条必须走 assertive').toHaveAttribute('aria-live', 'assertive');

    // success 便条：档位要切回 polite（否则下一次知会也会打断朗读）
    await page.keyboard.press('Escape');
    await expect(page.locator('#expense-modal')).toBeHidden();
    await page.evaluate(() => setBackupFreq('daily'));
    await expect(page.locator('#toast-area .toast').first()).toBeVisible();
    await expect(page.locator('#toast-area'), '成功便条应回落 polite').toHaveAttribute('aria-live', 'polite');
  });

  test('设置弹窗是主题切换的唯一入口', async ({ appPage: page }) => {
    await openSettings(page);
    await page.locator('#theme-seg-dark').click();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await expect(page.locator('#theme-seg-dark')).toHaveClass(/active/);

    await page.locator('#theme-seg-light').click();
    await expect(page.locator('html')).not.toHaveClass(/dark/);
    await expect(page.locator('#theme-seg-light')).toHaveClass(/active/);
    expect(await page.evaluate(() => localStorage.getItem('dark-mode'))).toBe('');
  });

  test('打开设置不自动进输入框：焦点落在标题，按 Tab 才进控件', async ({ appPage: page }) => {
    await openSettings(page);
    expect(await page.evaluate(() => document.activeElement && document.activeElement.id)).toBe('settings-modal-title');
    const titleRing = await page.evaluate(() => {
      const el = document.activeElement;
      const cs = getComputedStyle(el);
      return {
        focusVisible: el.matches(':focus-visible'),
        outlineStyle: cs.outlineStyle,
        outlineWidth: cs.outlineWidth,
      };
    });
    expect(
      titleRing.outlineStyle === 'none' || parseFloat(titleRing.outlineWidth) === 0,
      '标题不是输入框，不应出现整块金色焦点矩形'
    ).toBe(true);
    await page.keyboard.press('Tab');
    const next = await page.evaluate(() => ({
      id: document.activeElement && document.activeElement.id,
      tag: document.activeElement && document.activeElement.tagName,
      outlineStyle: getComputedStyle(document.activeElement).outlineStyle,
      outlineWidth: getComputedStyle(document.activeElement).outlineWidth,
    }));
    expect(next.id, '第一个 Tab 位不该是导出密钥').not.toBe('pass-input');
    expect(['BUTTON', 'INPUT'], 'Tab 要能进控件').toContain(next.tag);
    expect(next.outlineStyle, '真实控件的键盘焦点环不能一起被去掉').toBe('solid');
    expect(parseFloat(next.outlineWidth), '真实控件的键盘焦点环不能一起被去掉').toBeGreaterThanOrEqual(2);
  });

  test('删除分类同步清理资产上的标签引用（不留孤儿 key）', async ({ appPage: page }) => {
    await gotoAssetsTab(page, 'categories');
    await page.locator('#categories-list .card', { hasText: '资产类型' }).getByRole('button', { name: '删除' }).click();
    await page.locator('#confirm-ok-btn').click();

    await expect(page.locator('#categories-list .card', { hasText: '资产类型' })).toHaveCount(0);
    const st = await readStored(page);
    expect(st.categories.map((c) => c.id)).not.toContain('cat-type');
    st.assets.forEach((a) => expect(Object.keys(a.tags)).not.toContain('cat-type'));
  });
});

test.describe('分类标签改名（迁移引用，不是清空）', () => {
  test('长按满时长即进编辑态（不必等松手）：资产与读数卡的引用跟着迁移，不留下空 key', async ({ page }) => {
    // 读数卡所选标签同按「分类 + 名字」引用，一并验证：曾用 pruneRunwayTags 清理，
    // 改名会把用户选好的标签静默取消掉
    const state = { ...sampleState(), runwayTags: [{ catId: 'cat-type', tag: '活期现金' }] };
    await openWith(page, state);
    await gotoAssetsTab(page, 'categories');

    const card = page.locator('#categories-list .card', { hasText: '资产类型' });
    // 改名入口是**长按整枚胶囊**（卡片上的编辑图标已去掉）：先短按一次证明它不响应，
    // 再按满 TAG_PRESS_MS 进入编辑态——两条都测，否则「点一下就进编辑」也会绿。
    const pill = card.locator('.tag-pill', { hasText: '活期现金' });
    const input = page.locator('#categories-list .tag-rename-input');
    const box = await pill.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.up();
    await expect(input).toHaveCount(0);

    // 用户实测：「得长按分类然后再松开才能编辑，我希望长按到时间就自动编辑」——
    // 满时长那一瞬输入框就该出现，**手还按着**（与「进资产页」按满即弹同一处置）
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await expect(input, '按满时长即进编辑态（不必等松手）').toBeVisible({ timeout: 3000 });
    await expect(input).toBeFocused();
    await page.mouse.up();
    await expect(input).toBeFocused();
    expect(await input.evaluate((el) => [el.selectionStart, el.selectionEnd]), '整名保持选中').toEqual([0, 4]);
    await input.fill('现金类');
    await input.press('Enter');

    await expect(card.locator('.tag-pill', { hasText: '现金类' })).toHaveCount(1);
    await expect(card.locator('.tag-pill', { hasText: '活期现金' })).toHaveCount(0);
    await expectToast(page, '标签已重命名');

    const st = await readStored(page);
    const cat = st.categories.find((c) => c.id === 'cat-type');
    expect(cat.tags).toEqual(['现金类', '权益基金']);
    expect(st.assets.map((a) => a.tags['cat-type'])).toEqual(['现金类', '权益基金', '现金类']);
    expect(st.runwayTags).toEqual([{ catId: 'cat-type', tag: '现金类' }]);

    await gotoAssetsTab(page);
    await expect(page.locator('#assets-rows .tag-pill', { hasText: '现金类' })).toHaveCount(2);
  });

  test('内置分类的胶囊只读：没有改名/删除入口，按满也不出编辑框', async ({ appPage: page }) => {
    // 币种代码是写死的逻辑：改名与删除在守卫里都只回一句「内置分类不可修改」。
    // 原先胶囊照挂长按改名入口 → 输入框弹出、提交被守卫拒绝（守卫只是 return，没人收走它）
    // → 用户实测「长按内置的货币类型，然后点其他地方不能取消编辑」。
    await gotoAssetsTab(page, 'categories');
    const card = page.locator('#categories-list .card', { hasText: '货币类型' });
    const pill = card.locator('.tag-pill', { hasText: 'CNY' });
    await expect(pill).toHaveCount(1);
    await expect(pill.locator('.pill-del'), '内置分类的标签删不掉，就不该有 ✕').toHaveCount(0);
    expect(await pill.getAttribute('data-rename'), '不给改名入口（没有 data-rename，长按也不会开始计时）').toBeNull();
    expect(await pill.getAttribute('tabindex'), '也不进 Tab 序：键盘不该够到一个不可能成立的动作').toBeNull();
    expect(await pill.getAttribute('role')).toBeNull();

    const box = await pill.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await holdPastTagPress(page);
    await page.mouse.up();
    await expect(page.locator('#categories-list .tag-rename-input')).toHaveCount(0);
    expect(await pill.evaluate((el) => el.className), '连按住的反馈都不该有').toBe('tag-pill');
  });

  test('编辑期间分类在别处被删掉：点其他地方不得留下一个没人收的输入框', async ({ appPage: page }) => {
    // 用户实测的另一半：「点其他地方不能取消编辑」。renameTagGeneric 的每条拒绝路径
    //（分类不存在 / 内置 / 重名 / 旧名过期）都只是 return，收尾必须由 finish 兜住。
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await gotoAssetsTab(page, 'categories');
    const card = page.locator('#categories-list .card', { hasText: '资产类型' });
    const pill = card.locator('.tag-pill', { hasText: '活期现金' });
    const box = await pill.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    const input = page.locator('#categories-list .tag-rename-input');
    await expect(input).toBeVisible({ timeout: 3000 });
    await page.mouse.up();

    await page.evaluate(() => {
      state.categories = state.categories.filter((c) => c.id !== 'cat-type');
    });
    await page.mouse.click(400, 90); // 点别处：blur → 提交 → 分类已不在 → 必须把胶囊放回去
    await expect(input, '编辑框必须有归宿').toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('编辑框里删掉有引用的标签：先弹确认；取消则数据不变，确认后才清空', async ({ appPage: page }) => {
    await gotoAssetsTab(page, 'categories');
    await page.locator('#categories-list .card', { hasText: '资产类型' }).getByRole('button', { name: '编辑' }).click();
    await expect(page.locator('#category-modal')).toBeVisible();
    await page.fill('#cat-tags', '权益基金');
    await page.locator('#category-form button:has-text("保存")').click();

    await expect(page.locator('#confirm-modal')).toBeVisible();
    await expect(page.locator('#confirm-msg')).toContainText('活期现金');
    await page.locator('#confirm-modal button:has-text("取消")').click();
    await expect(page.locator('#confirm-modal')).toBeHidden();
    await expect(page.locator('#category-modal')).toBeVisible();
    const kept = await readStored(page);
    expect(kept.categories.find((c) => c.id === 'cat-type').tags).toEqual(['活期现金', '权益基金']);
    expect(kept.assets.map((a) => a.tags['cat-type'])).toEqual(['活期现金', '权益基金', '活期现金']);

    await page.locator('#category-form button:has-text("保存")').click();
    await page.locator('#confirm-ok-btn').click();
    await expect(page.locator('#category-modal')).toBeHidden();
    const st = await readStored(page);
    expect(st.categories.find((c) => c.id === 'cat-type').tags).toEqual(['权益基金']);
    expect(st.assets.map((a) => a.tags['cat-type'])).toEqual([undefined, '权益基金', undefined]);
  });
});

test.describe('分类编辑框的标签输入（逗号分隔）', () => {
  test('粘贴一串重复名字只留一枚（同名胶囊/同名图表分组不出现）', async ({ appPage: page }) => {
    await gotoAssetsTab(page, 'categories');
    await page.locator('#categories-list .card', { hasText: '资产类型' }).getByRole('button', { name: '编辑' }).click();
    await expect(page.locator('#category-modal')).toBeVisible();
    await page.fill('#cat-tags', '权益基金, 活期现金，权益基金');
    await page.locator('#category-form button:has-text("保存")').click();
    await expect(page.locator('#category-modal')).toBeHidden();

    expect((await readStored(page)).categories.find((c) => c.id === 'cat-type').tags).toEqual(['权益基金', '活期现金']);
    const pills = page.locator('#categories-list .card', { hasText: '资产类型' }).locator('.tag-pill');
    await expect(pills).toHaveCount(2);
  });
});

test.describe('资产侧数据校验（快照按当时数据保留，不随补）', () => {
  test('新增分类后出现校验条；一键补齐只改当前资产，快照与另一侧不受影响', async ({ page }) => {
    const base = sampleState();
    const state = {
      ...base,
      categories: [...base.categories, { id: 'cat-new', name: '资产大类', builtin: false, tags: ['股票型', '债券型'] }],
      snapshots: [{
        month: '2026-01',
        note: '初始',
        currencyRates: { CNY: 1, HKD: 0.92, USD: 7.24 },
        assets: base.assets.map((a) => ({ ...a, tags: { ...a.tags } })),
        updatedAt: '2026-01-31T00:00:00.000Z',
      }],
    };
    await openWith(page, state);

    // 两条校验条各归各的 Tab：资产侧的缺口不得在消费记录页冒出来
    await expect(page.locator('#tagcheck-bar-expense')).toBeHidden();
    await gotoAssetsTab(page);
    await expect(page.locator('#tagcheck-bar-assets')).toBeVisible();
    await expect(page.locator('#tagcheck-bar-assets')).toContainText('3');
    await expect(page.locator('#tagcheck-bar-assets')).toContainText('资产大类');

    await page.locator('#tagcheck-bar-assets button:has-text("去校验")').click();
    await expect(page.locator('#tagcheck-modal')).toBeVisible();
    // 资产侧必须先说清历史快照不随补，否则用户会以为历史图表会跟着变
    await expect(page.locator('#tagcheck-hint')).toContainText('快照');
    await page.locator('#tagcheck-groups .tagcheck-batch .tag-choice', { hasText: '股票型' }).click();
    await expectToast(page, '已为 3 条记录打上「股票型」');

    const st = await readStored(page);
    expect(st.assets.map((a) => a.tags['cat-new'])).toEqual(['股票型', '股票型', '股票型']);
    expect(st.snapshots[0].assets.every((a) => a.tags['cat-new'] === undefined)).toBe(true);
  });

  test('记录 id 含引号/尖括号时，逐条点选仍能落值（id 进属性必须转义）', async ({ page }) => {
    // 校验面板把 id 拼成 `tagcheck-r-${e.id}-` 写进 hidden input 的 id 与 data-target，
    // 却没过 jsAttr/esc：id 里一个双引号就把属性截断并插进新标签——实测
    // id = `a"><img src=x onerror="window.__xss=1">` 时脚本真的执行了（window.__xss === 1）。
    const base = sampleState();
    await openWith(page, {
      ...base,
      categories: [...base.categories, { id: 'cat-new', name: '资产大类', builtin: false, tags: ['股票型', '债券型'] }],
      assets: base.assets.map((a, i) => (i === 0 ? { ...a, id: 'a"><img src=x onerror="window.__xss=1">' } : a)),
    });
    await gotoAssetsTab(page);
    await page.locator('#tagcheck-bar-assets button:has-text("去校验")').click();
    await expect(page.locator('#tagcheck-modal')).toBeVisible();
    const row = page.locator('#tagcheck-groups .tagcheck-row').first();
    await expect(row).toHaveCount(1);
    await row.locator('.tag-choice', { hasText: '股票型' }).click();
    await expectToast(page, '已归入「股票型」');
    const st = await readStored(page);
    expect(st.assets[0].tags['cat-new']).toBe('股票型');
    expect(await page.evaluate(() => window.__xss), 'id 不得能逃出属性').toBeUndefined();
  });
});

test.describe('持久化与迁移', () => {
  test('刷新后数据不变（localStorage 存档落地）', async ({ appPage: page }) => {
    // 关键：断言的是「改动过的存档」在刷新后仍在。
    // 若只看种子值 3 条，则 seed 每轮重新播种时该用例永远绿（假通过）——
    // 它验证的是种子被重写，而不是应用真的读了存档。故此处先落一条改动。
    await gotoAssetsTab(page);
    await expect(page.locator('#assets-rows .asset-row')).toHaveCount(3);
    await page.evaluate(() => {
      state.assets = state.assets.slice(0, 1);
      saveState();
    });
    expect((await readStored(page)).assets).toHaveLength(1);

    await page.reload();
    await waitReady(page);
    await gotoAssetsTab(page);
    await expect(page.locator('#assets-rows .asset-row')).toHaveCount(1);
    expect((await readStored(page)).assets).toHaveLength(1);
  });

  test('刷新不会把存档重置回种子值（seed 只作用于首次导航）', async ({ appPage: page }) => {
    // 把上面那条用例的护栏单独钉住：seed 若忘了加 once 标记，reload 会重新播种，
    // 这条会先红，避免「持久化用例假通过」再次悄悄发生
    await gotoAssetsTab(page);
    await page.evaluate(() => { state.assets = []; saveState(); });
    await page.reload();
    await waitReady(page);
    expect(await page.evaluate(() => state.assets.length)).toBe(0);
  });

  test('损坏的存档回退到初始状态，不白屏', async ({ page }) => {
    await disableMotion(page);
    await stubExternal(page);
    await page.addInitScript((key) => localStorage.setItem(key, '{不是合法 JSON'), LS_KEY);
    await page.goto('index.html');
    await waitReady(page);
    await expect(page.locator('#masthead-whole')).toHaveText('0');
    expect((await readState(page)).categories.map((c) => c.id)).toContain('currency');
  });

  test('旧版单值 expectedRate 迁移为 Min/Max', async ({ page }) => {
    await openWith(page, minimalState({
      assets: [{ id: 'old', name: '旧格式资产', amount: 1000, currency: 'CNY', tags: { currency: 'CNY' }, expectedRate: 3.5 }],
    }));

    const asset = (await readState(page)).assets.find((a) => a.id === 'old');
    expect(asset.expectedRateMin).toBe(3.5);
    expect(asset.expectedRateMax).toBe(3.5);
    expect(asset.expectedRate).toBeUndefined();
  });

  test('缺失 cashRatio 的旧资产默认 100（全额现金）', async ({ page }) => {
    await openWith(page, minimalState({
      assets: [{ id: 'no-cash', name: '缺现金比例', amount: 1000, currency: 'CNY', tags: { currency: 'CNY' } }],
    }));
    expect((await readState(page)).assets.find((a) => a.id === 'no-cash').cashRatio).toBe(100);
  });

  test('孤儿标签引用在迁移期被清理', async ({ page }) => {
    await openWith(page, minimalState({
      expenseCategories: [{ id: 'ec-pay', name: '支付方式', builtin: false, tags: ['微信'] }],
      expenses: [{ id: 'e-1', date: '2026-01-05', amount: 10, note: 'x', tags: { 'ec-pay': '微信', 'ec-gone': '幽灵' } }],
    }));
    expect(Object.keys((await readState(page)).expenses[0].tags)).toEqual(['ec-pay']);
  });

  test('分类缺 tags / 数组里混进 null 的脏存档照常渲染（不是「页面在、没数字」）', async ({ page }) => {
    // 复现：手改过的 JSON 导入后，分类缺 tags → renderCategoryCards 的 cat.tags.map 抛错
    // → 首屏 renderAll 死在半路（masthead 停 0、后续接线全没装），而 importData 已经落盘。
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));
    await openWith(page, minimalState({
      categories: [
        { id: 'currency', name: '货币类型', builtin: true, tags: ['CNY', 'HKD', 'USD'] },
        { id: 'cat-tagless', name: '缺标签的分类' },
        null,
      ],
      assets: [{ id: 'a-1', name: '资产', amount: 100, currency: 'CNY', tags: { currency: 'CNY' } }, null],
    }));
    await expect(page.locator('#masthead-whole')).toHaveText('100');
    await expect(page.locator('#categories-list')).toContainText('缺标签的分类');
    expect(errs).toEqual([]);
  });
});

test.describe('覆盖标尺的缺口 Tips（还需本金）', () => {
  const gotoIncome = async (page) => {
    await gotoAssetsTab(page, 'income');
    await expect(page.locator('#cov-section')).toBeVisible();
  };

  test('缺口时出现 ? Tips，气泡给出按实际年化线性外推的还需本金', async ({ appPage: page }) => {
    await gotoIncome(page);
    const tip = page.locator('#cov-reading .tip');
    await expect(tip).toBeVisible();
    await tip.locator('.tip-mark').hover();
    const bubble = page.locator('#cov-shortfall-tip');
    await expect(bubble).toBeVisible();
    await expect(bubble).toContainText('线性外推');
    await expect(bubble).toContainText('还需本金');
  });

  test('切到现金口径：Tips 跟随当前分子重算（同一气泡、数字随口径变化）', async ({ appPage: page }) => {
    await gotoIncome(page);
    await page.locator('#cov-reading .tip-mark').hover();
    const bubble = page.locator('#cov-shortfall-tip');
    await expect(bubble).toBeVisible();
    const totalText = await bubble.textContent();

    await page.locator('#cov-mode-cash').click();
    await expect(page.locator('#cov-mode-cash')).toHaveClass(/active/);
    await expect(page.locator('#cov-reading .tip-mark')).toBeVisible();
    await page.locator('#cov-reading .tip-mark').hover();
    await expect(bubble).toContainText('还需本金');
    expect(await bubble.textContent()).not.toBe(totalText);
  });

  test('安全边际滑块拖动：Tips 随折算后的年化同步变化', async ({ appPage: page }) => {
    await gotoIncome(page);
    await page.locator('#cov-reading .tip-mark').hover();
    const bubble = page.locator('#cov-shortfall-tip');
    await expect(bubble).toBeVisible();
    const before = await bubble.textContent();

    await page.locator('#income-safety-input').fill('50');
    await expect(page.locator('#income-safety-readout')).toHaveText('50%');
    await page.locator('#cov-reading .tip-mark').hover();
    await expect(bubble).toContainText('线性外推');
    expect(await bubble.textContent()).not.toBe(before);
  });

  test('页脚加权平均利率与 Tips 的外推年化同基地（改一处即同步，不各自漂移）', async ({ appPage: page }) => {
    await gotoIncome(page);
    const footer = await page.locator('#income-summary-footer').textContent();
    const avgRate = parseFloat(footer.match(/加权平均利率 ([\d.]+)%/)[1]);

    await page.locator('#cov-reading .tip-mark').hover();
    const bubble = await page.locator('#cov-shortfall-tip').textContent();
    const effRate = parseFloat(bubble.match(/实际年化 ([\d.]+)%/)[1]);

    expect(avgRate).toBeCloseTo(effRate, 1);
  });

  test('已覆盖时不挂 Tips（达标只剩印徽）', async ({ page }) => {
    const s = sampleState();
    s.expenseExpectation = 10; // 远低于月收益 → 覆盖
    await openWith(page, s);
    await gotoIncome(page);
    await expect(page.locator('#cov-reading .mo-badge.up')).toBeVisible();
    await expect(page.locator('#cov-reading .tip')).toHaveCount(0);
  });
});

test.describe('汇率', () => {
  test('汇率口径：1 外币 = X CNY，页面对 API 的倒数取值不重复取倒', async ({ page }) => {
    await openWith(page, sampleState(), { rates: { hkd: 0.5, usd: 7.24 } });
    await expect(page.locator('#masthead-whole')).toHaveText('230,000');
    expect(await page.evaluate(() => state.rates.HKD)).toBe(2);
  });

  test('拉取成功：写入「1 外币 = X CNY」口径并刷新折算', async ({ appPage: page }) => {
    // API 给 1 CNY = 0.92 HKD，应用应存 1/0.92（1 HKD = X CNY），不得重复取倒
    await expectToast(page, '汇率已更新');
    expect(await page.evaluate(() => state.rates.HKD)).toBeCloseTo(1 / 0.92, 6);
    await expect(page.locator('#masthead-whole')).toHaveText('184,347');
  });

  test('拉取失败且有缓存汇率：沿用缓存、提示中性、数值不跳变', async ({ page }) => {
    const s = sampleState();
    // 缓存汇率必须是**应用口径**（1 HKD = 1/0.92 CNY），且 fetchedAt 非空才算「有缓存」
    s.rates = { CNY: 1, HKD: 1 / 0.92, USD: 1 / 7.24, fetchedAt: '2026-01-01T00:00:00.000Z' };
    await openWith(page, s, { abortRates: true });

    await expectToast(page, '使用缓存汇率');
    await expect(page.locator('#masthead-whole')).toHaveText('184,347');
  });

  test('响应缺字段（脏数据）：不得把 NaN 写进存档，按「拉取失败」回退', async ({ page }) => {
    // 原先直接 1 / cny.hkd：字段缺失得 NaN、给 0 得 Infinity，照样写进 state.rates 并落盘。
    // 之后每张表、每个合计都是 NaN，而便条还说「汇率已更新」——错误在别处才显形。
    const s = sampleState();
    s.rates = { CNY: 1, HKD: 1 / 0.92, USD: 1 / 7.24, fetchedAt: '2026-01-01T00:00:00.000Z' };
    await disableMotion(page);
    await stubExternal(page);
    await page.route('**/currency-api@latest/**', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ date: '2026-01-01', cny: { hkd: 0.92 } }) }));
    await seed(page, s);
    await page.goto(INDEX_URL);
    await waitReady(page);

    await expectToast(page, '使用缓存汇率'); // 走回退分支，而不是「汇率已更新」
    const rates = await page.evaluate(() => state.rates);
    expect(rates.HKD, '缓存汇率必须原样保留').toBeCloseTo(1 / 0.92, 6);
    expect(Number.isFinite(rates.USD)).toBe(true);
    await expect(page.locator('#masthead-whole')).toHaveText('184,347');
    const stored = await readStored(page);
    expect(Number.isFinite(stored.rates.USD), '落盘的汇率不得是 NaN/Infinity').toBe(true);
  });

  test('首次启动且拉不到汇率：报「汇率获取失败」但仍可用（按 1:1 兜底）', async ({ page }) => {
    const s = sampleState();
    s.rates = { CNY: 1, HKD: 1, USD: 1, fetchedAt: null }; // 从未成功拉过
    await openWith(page, s, { abortRates: true });

    await expectToast(page, '汇率获取失败');
    await expect(page.locator('#masthead-whole')).toHaveText('180,000'); // HKD 按 1:1
  });
});

test.describe('台灯掠光（纸面光跟随指针）', () => {
  const lampPos = (page) =>
    page.evaluate(() => {
      const el = document.querySelector('.lamp-layer');
      return {
        x: el.style.getPropertyValue('--lamp-x'),
        y: el.style.getPropertyValue('--lamp-y'),
        on: el.classList.contains('on'),
      };
    });

  /**
   * 这组用例不能用 appPage：它在 fixtures 里统一开了 emulateMedia({reducedMotion:'reduce'})
   * 给整套提速，而减动效下台灯本来就该关掉。要验灯就得按普通环境起页。
   */
  const lampPage = async (page, opts) => {
    await stubExternal(page);
    await seed(page, sampleState());
    await page.goto(INDEX_URL);
    await waitReady(page);
  };

  test('指针移动：纸面光跟到指针处（坐标为视口百分比）', async ({ page }) => {
    await lampPage(page);
    const size = page.viewportSize();
    await page.mouse.move(size.width * 0.25, size.height * 0.5);
    await expect.poll(async () => (await lampPos(page)).x).toBe('25%');
    await expect.poll(async () => (await lampPos(page)).y).toBe('50%');
    await expect.poll(async () => (await lampPos(page)).on).toBe(true);

    await page.mouse.move(size.width * 0.75, size.height * 0.25);
    await expect.poll(async () => (await lampPos(page)).x).toBe('75%');
    await expect.poll(async () => (await lampPos(page)).y).toBe('25%');
  });

  test('窗口尺寸变化后按新尺寸重算（否则灯会停在指针左边）', async ({ page }) => {
    await lampPage(page);
    // 回归：setLampAt 之前复用 updateLamp(e) 的入参形状，resize 路径传的是 {x,y} 而函数读 e.clientX，
    // 于是守卫静默丢弃、灯再也不重算——指针在 25% 处，放大窗口后灯还赖在 25%（应为 12.5%）
    await page.setViewportSize({ width: 1000, height: 800 });
    await page.mouse.move(250, 400); // 25% / 50%
    await expect.poll(async () => (await lampPos(page)).x).toBe('25%');

    await page.setViewportSize({ width: 2000, height: 800 });
    await expect.poll(async () => (await lampPos(page)).x, { message: '同一坐标在新宽度下应变成 12.5%' }).toBe('12.5%');
  });

  test('减动效下不跟随（要求安静时不该还有一层光在动）', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await lampPage(page);
    // 不用 waitForTimeout（AGENTS.md 禁止）：pointermove → setLampAt → syncLamp 是同步的，
    // 而 page.evaluate 本身就是一次往返，回到这里时处理早已完成
    await page.mouse.move(300, 300);
    const st = await lampPos(page);
    expect(st.on, '减动效下不得点亮').toBe(false);
    expect(st.x, '减动效下坐标都不该被写入').toBe('');
    const hidden = await page.evaluate(() => getComputedStyle(document.querySelector('.lamp-layer')).display);
    expect(hidden).toBe('none');
  });
});

/*
 * 分布图的构成清单（旭日图右侧那一栏）。
 * --------------------------------------------------------------------------
 * 清单是**纯 DOM**（数据来自 buildSunburstData，不依赖 echarts 渲染），所以这一组
 * 照旧走 stub 装置、不碰外网（见 AGENTS.md：E2E 断网也要能跑）。
 * 要钉住的坑：内环分类节点本身**不带 value**（ECharts 是按 children 求和定扇区大小），
 * 清单若直接读 n.value 就会满屏 ¥0.00 —— 而图是正常的，只看图发现不了。
 */
test.describe('行级可点元素：指针与键盘两条路都要给', () => {
  // 用户实测：这些行用鼠标点得动，键盘却到不了（cursor:pointer + tabIndex=-1）。
  // 更早还留下过一块化石：旭日图清单写了 :focus-visible 规则，但行拿不到焦点，
  // 那条规则永远无法命中——样式在、路不在。
  //
  // 判据必须是**真实按键**：属性写对了但处理体语法坏掉（if 少一个花括号）时，
  // 浏览器只在事件触发那一刻才编译它，表现为「按了毫无反应且不报错」。
  // 单测看不见这一层，只有真按下去才知道。
  const keyBoth = async (page, locator) => {
    await locator.focus();
    const focused = await locator.evaluate((el) => el === document.activeElement);
    expect(focused, '行必须先真的能拿到焦点').toBe(true);
    const pressOpens = async (key) => {
      await locator.focus();
      await page.keyboard.press(key);
      let opened = true;
      try {
        await page.locator('#snapshot-modal').waitFor({ state: 'visible', timeout: 1500 });
      } catch (e) {
        opened = false; // 没打开就是没打开，交给调用方断言
      }
      if (opened) {
        await page.keyboard.press('Escape');
        await expect(page.locator('#snapshot-modal')).toBeHidden();
      }
      return opened;
    };
    const byEnter = await pressOpens('Enter');
    const bySpace = await pressOpens(' ');
    return { byEnter, bySpace };
  };

  test('快照行：Enter 与 Space 都能打开详情', async ({ appPage: page }) => {
    await gotoAssets(page, 'history');
    await page.evaluate(() => takeSnapshot());
    await page.locator('#snapshot-note-modal').waitFor({ state: 'visible' });
    await page.locator('#snapshot-note-modal .btn-gold').first().click();
    await expect(page.locator('#snapshots-list .row-hit')).toHaveCount(1);
    const r = await keyBoth(page, page.locator('#snapshots-list .row-hit').first());
    expect(r.byEnter, '快照行 Enter 应打开详情').toBe(true);
    expect(r.bySpace, 'Space 是读屏器用户最惯用的激活键，不能只做 Enter').toBe(true);
  });

  test('月度明细/分类构成：日期按文本渲染（导入的脏 date 不得成为 HTML）', async ({ page }) => {
    const evilDate = '2026-01<img src=x onerror="window.__xss=1">';
    await openWith(page, {
      ...sampleState(),
      expenses: [
        { id: 'e-x', date: evilDate, amount: 10, note: '脏数据', tags: { 'ec-pay': '微信' } },
      ],
    });
    await page.evaluate(() => viewExpenseMonth('2026-01'));
    await expect(page.locator('#snapshot-modal')).toBeVisible();
    expect(await page.evaluate(() => window.__xss)).toBeUndefined();
    await expect(page.locator('#snapshot-detail-content .asset-row').nth(1))
      .toContainText('<img src=x onerror="window.__xss=1">');

    await page.keyboard.press('Escape');
    await page.evaluate(() => viewExpenseSegment('2026-01', 'ec-pay', '微信'));
    await expect(page.locator('#snapshot-modal')).toBeVisible();
    expect(await page.evaluate(() => window.__xss)).toBeUndefined();
    await expect(page.locator('#snapshot-detail-content .asset-row').nth(1))
      .toContainText('<img src=x onerror="window.__xss=1">');
  });

  test('消费趋势月份行：Enter 能打开当月明细', async ({ appPage: page }) => {
    await page.locator('#tabs-expenses .tab-btn[data-tab="expense-trend"]').click();
    await expect(page.locator('#expense-trend-list .row-hit').first()).toBeVisible();
    const r = await keyBoth(page, page.locator('#expense-trend-list .row-hit').first());
    expect(r.byEnter, '趋势月份行 Enter 应打开明细').toBe(true);
    expect(r.bySpace).toBe(true);
  });

  test('旭日图清单：只有会下钻的顶层行可聚焦，Enter 真能下钻', async ({ appPage: page }) => {
    await gotoAssets(page, 'chart');
    await expect(page.locator('#chart-legend .row-hit').first()).toBeVisible();
    const onlyTops = await page.locator('#chart-legend .chart-legend-row').evaluateAll((els) =>
      els.every((e) => (e.dataset.top === '1' ? e.classList.contains('row-hit') : !e.classList.contains('row-hit')))
    );
    expect(onlyTops, '只有顶层行走 row-hit（可点即键盘可达，不可点就不该抢焦点）').toBe(true);
    const row = page.locator('#chart-legend .row-hit').first();
    const before = (await page.locator('#chart-legend-head').textContent()).trim();
    await row.focus();
    expect(await row.evaluate((el) => el === document.activeElement)).toBe(true);
    await page.keyboard.press('Enter');
    // 下钻渲染是同步的：等「返回条真的出现」再取文本（比盲等 500ms 快，且不会在慢机器上假绿）
    await expect(page.locator('#chart-legend-head')).toContainText('全部分类');
    const after = (await page.locator('#chart-legend-head').textContent()).trim();
    expect(after, 'Enter 应真的下钻（标题换成返回条 + 分类名）').not.toBe(before);
  });

  test('导入控件：Tab 能到，且原生打开选择框（不是只有鼠标够得到的 label）', async ({ appPage: page }) => {
    // 实测缺陷：原来的 <label for="import-file"> 的 tabIndex 是 -1（label 不是控件），
    // 而它的 <input type="file"> 又是 display:none —— 两头都进不了 Tab 序，
    // 键盘用户整块够不到「导入数据」（Shift+Tab 直接跳过它）。这里按真实按键验一遍。
    await page.evaluate(() => showImportExport());
    await expect(page.locator('#io-modal')).toBeVisible();

    await page.locator('#io-modal .btn-gold').first().focus();
    await page.keyboard.press('Tab');
    const landed = await page.evaluate(() => {
      const ae = document.activeElement;
      const label = ae.closest ? ae.closest('.file-label') : null;
      return {
        id: ae.id,
        tag: ae.tagName,
        insideLabel: !!label,
        outline: label ? getComputedStyle(label).outlineWidth : null,
      };
    });
    expect(landed.id, 'Tab 应停在 file input 上（而不是跳过整个导入区）').toBe('import-file');
    expect(landed.tag).toBe('INPUT');
    expect(landed.insideLabel, 'label 必须包住 input，焦点环才画得到看得见的地方').toBe(true);
    expect(landed.outline, ':focus-within 应给出可见焦点环').toBe('2px');

    const box = await page.locator('#io-modal .file-label').boundingBox();
    expect(box.width, '可见的导入按钮不能被藏起来').toBeGreaterThan(60);
    expect(box.height).toBeGreaterThan(20);
  });

  test('排序表头：Space 与 Enter 同义，且方向真的到达读屏器（可访问名）', async ({ appPage: page }) => {
    await gotoAssets(page, 'assets');
    // 用「金额」表头的 role 定位，避免在属性选择器里再嵌一层引号
    const head = page.getByRole('button', { name: /^金额/ }).first();
    await expect(head).toHaveAttribute('aria-sort', 'none');
    await head.focus();

    // **可访问名**才是真正到达读屏器的通道：aria-sort 按 WAI-ARIA 规范未定义在
    // role=button 上（那位子是 columnheader/rowheader），实测 Chrome 的 AX 树里
    // 那枚属性不产生任何 sort 信息。原先这条用例只断言属性在变——属性变了、
    // 读屏器却收不到，正是「写对了 ARIA 但没生效」那一类。故改成断言 AX 快照。
    await page.keyboard.press(' ');
    await expect(head, 'Space 应能排序（role=button 的两种预期键位）').toHaveAttribute('aria-sort', 'ascending');
    await expect(head).toHaveAttribute('aria-label', '金额，已按升序排列');
    expect(await head.ariaSnapshot(), '升序必须能在 AX 树里读出来').toContain('已按升序排列');

    await page.keyboard.press('Enter');
    await expect(head).toHaveAttribute('aria-sort', 'descending');
    expect(await head.ariaSnapshot(), '降序必须能在 AX 树里读出来').toContain('已按降序排列');

    // 第三次回到未排序：可访问名要收回方向，否则方向粘在上一列上
    await page.keyboard.press('Enter');
    await expect(head, '第三次回到未排序').toHaveAttribute('aria-sort', 'none');
    await expect(head, '回到未排序时方向必须从可访问名里撤掉').toHaveAttribute('aria-label', '');
    expect(await head.ariaSnapshot()).not.toContain('排列');

    // 可见列名必须留在可访问名里（WCAG 2.5.3「名称包含可见文字」，否则语音控制喊不出这一列）
    await page.keyboard.press(' ');
    expect(await head.ariaSnapshot(), '可访问名必须含可见列名「金额」').toContain('金额');
  });

  test('排序表头真的吃到 .row-hit（重复 class 属性会让它被静默丢弃）', async ({ appPage: page }) => {
    // 金额表头曾写成 class="num" … class="row-hit"：浏览器只认第一个，.row-hit 整个消失，
    // 指针手势的表头和别的可点行长得不一样（没有 pointer、悬停不变、焦点环也没有），
    // 而「class 出现过」的文本断言照样绿。故这里量计算样式。
    await gotoAssets(page, 'assets');
    const head = page.locator('#assets-list .list-head > div').filter({ hasText: '金额' }).first();
    const cs = await head.evaluate((el) => ({
      cursor: getComputedStyle(el).cursor,
      textAlign: getComputedStyle(el).textAlign,
    }));
    expect(cs.cursor, '可点表头必须是 pointer（与其余可点行同一来源 .row-hit）').toBe('pointer');
    expect(cs.textAlign, '.num 不能被 .row-hit 挤掉：金额列表头仍要右对齐').toBe('right');
  });
});

test.describe('弹窗焦点管理（原生 <dialog> 接管）', () => {
  // 弹窗背后的内容不可达——这件事现在由平台的模态（顶层 + 背景 inert）兑现。
  // 这里按真实按键验一遍：焦点进弹窗、Tab 走不到背后的表格/按钮、关闭后还给触发按钮。
  // 注意：平台的 Tab 循环允许在“最后一个控件之后”把焦点交回浏览器 UI（activeElement 变 body），
  // 再按一下就绕回第一个——所以判据是「不得落到背后的页面里」，而不是「必须始终在弹窗内」。
  test('打开后焦点搬进弹窗，Tab 走不到背景，关闭后还回触发按钮', async ({ appPage: page }) => {
    const opener = page.locator('#tab-expenses button:has-text("记录消费")').first();
    await opener.focus();
    await opener.click();
    await expect(page.locator('#expense-modal')).toBeVisible();

    // 1) 焦点必须已经进弹窗（不是留在背后的触发按钮上）
    const onOpen = await page.evaluate(() => {
      const ae = document.activeElement;
      return { inside: document.getElementById('expense-modal').contains(ae), id: ae.id, tag: ae.tagName };
    });
    expect(onOpen.inside, '打开后焦点必须在弹窗内（留在背后 = 模态是空话）').toBe(true);
    expect(onOpen.tag, '焦点应落在第一个表单控件上（弹窗多半是「填个表」）').toBe('INPUT');

    // 2) Tab 若干次不得走进背后的页面（表格 / 页签 / 页头按钮）
    const escaped = (i, dir) => page.evaluate(([i, dir]) => {
      const ae = document.activeElement;
      const inDialog = document.getElementById('expense-modal').contains(ae);
      const inBackground = !!ae.closest('#tabs-expenses, #tabs-assets, main, .app-header');
      return inDialog || !inBackground ? null : `第 ${i + 1} 次 ${dir} 之后焦点落到了背景里：${ae.id || ae.className || ae.tagName}`;
    }, [i, dir]);
    for (let i = 0; i < 14; i++) {
      await page.keyboard.press('Tab');
      expect(await escaped(i, 'Tab')).toBeNull();
    }
    // 3) Shift+Tab 往回也不能逃
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('Shift+Tab');
      expect(await escaped(i, 'Shift+Tab')).toBeNull();
    }

    await page.keyboard.press('Escape');
    await expect(page.locator('#expense-modal')).toBeHidden();
    const afterClose = await page.evaluate(() => ({
      isBody: document.activeElement === document.body,
      text: (document.activeElement.textContent || '').trim(),
    }));
    expect(afterClose.isBody, '关闭后焦点不得掉到 body').toBe(false);
    expect(afterClose.text, '焦点应回到打开弹窗的那个按钮').toContain('记录消费');
  });

  test('叠层弹窗：确认框叠在分类弹窗之上，关掉后焦点回到被叠住的那层（栈式回还）', async ({ appPage: page }) => {
    await gotoAssets(page, 'categories');
    await page.locator('#categories-list .card', { hasText: '资产类型' }).getByRole('button', { name: '编辑' }).click();
    await expect(page.locator('#category-modal')).toBeVisible();
    await page.fill('#cat-tags', '活期现金');
    await page.locator('#category-modal button[type="submit"]').click();
    await expect(page.locator('#confirm-modal')).toBeVisible();
    await expect(page.locator('#category-modal'), '分类弹窗必须仍开着（确认框叠在它上面）').toBeVisible();

    // 叠层最上层是确认框：焦点必须被拉到确认框里
    const inConfirm = await page.evaluate(() =>
      document.getElementById('confirm-modal').contains(document.activeElement));
    expect(inConfirm, '确认框打开时焦点应进确认框（而不是留在下层弹窗）').toBe(true);

    // Tab 只能在**最上层**循环：不得穿透到下面那层
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    const stillInConfirm = await page.evaluate(() =>
      document.getElementById('confirm-modal').contains(document.activeElement));
    expect(stillInConfirm, 'Tab 必须困在最上层（确认框），不能穿透到被叠住的弹窗').toBe(true);

    await page.keyboard.press('Escape');
    await expect(page.locator('#confirm-modal')).toBeHidden();
    await expect(page.locator('#category-modal')).toBeVisible();
    const backInside = await page.evaluate(() => {
      const ae = document.activeElement;
      return {
        isBody: ae === document.body,
        tag: ae.tagName,
        inCategoryModal: document.getElementById('category-modal').contains(ae),
      };
    });
    expect(backInside.isBody, '关掉上层后焦点不得掉到 body').toBe(false);
    expect(backInside.inCategoryModal, '焦点应回到被叠住的那层弹窗内（栈式回还）').toBe(true);
  });

  test('点遮罩空白关弹窗也要还焦点（不能只改 display，绕过平台收尾）', async ({ appPage: page }) => {
    const opener = page.locator('#tab-expenses button:has-text("记录消费")').first();
    await opener.focus();
    await opener.click();
    await expect(page.locator('#expense-modal')).toBeVisible();
    // 点弹窗盒子**之外**（视口左上角）才算「点了遮罩空白」
    await page.mouse.click(4, 4);
    await expect(page.locator('#expense-modal')).toBeHidden();
    const isBody = await page.evaluate(() => document.activeElement === document.body);
    expect(isBody, '遮罩点击关弹窗同样要把焦点还回去').toBe(false);
    const text = await page.evaluate(() => (document.activeElement.textContent || '').trim());
    expect(text, '焦点应回到打开弹窗的那个按钮').toContain('记录消费');
  });

  test('关掉一层再关上层：栈不被多弹一次（无脑 pop 会吃掉别人的返回焦点）', async ({ appPage: page }) => {
    // 焦点栈与「开着的弹窗」一一对应。closeModal 原先无论弹窗是否开着都 pop 一层：
    // 先关掉下面那层、再关上层时，上层那一步弹出的就是**空**（真正属于上层的那格已被前一步吃掉），
    // 焦点于是掉到 body——实测回退版本 document.activeElement === body，修好后回到「设置」按钮。
    await page.getByRole('button', { name: '设置' }).focus();
    await page.getByRole('button', { name: '设置' }).click();
    await page.locator('#settings-modal button:has-text("备份与导入")').click();
    await expect(page.locator('#io-modal')).toBeVisible();

    await page.evaluate(() => closeModal('settings-modal')); // 先关被叠住的那层
    await page.locator('#io-modal button:has-text("关闭")').click();
    await expect(page.locator('#io-modal')).toBeHidden();

    const after = await page.evaluate(() => ({
      isBody: document.activeElement === document.body,
      text: (document.activeElement.textContent || '').trim(),
    }));
    expect(after.isBody, '关掉最上层后焦点不得掉到 body').toBe(false);
    expect(after.text).toContain('设置');
  });

  test('弹窗打开时正文从顶部开始（长表不得一开就滚到底）', async ({ appPage: page }) => {
    // 用户原话：「为什么弹出的这个弹窗，每次都是不是在最上边呢」——明细弹窗的内容比
    // 85dvh 高时，一打开就停在最下面，标题与摘要都看不见。
    // 根因：openModal 把焦点放到弹窗里第一个可聚焦元素，而这个元素在最底部
    // （弹窗页脚只有一个「关闭」按钮，且没有表单控件时退到 list[0]）。
    // 浏览器为让焦点可见会把它滚进视野，于是正文 scrollTop 直接跳到底。
    // 修法是 preventScroll，不是「先滚到顶再聚焦」——后者焦点仍在底部，用户一按 Tab
    // 就又被拽下去。判据是**正文真的停在顶部**，且焦点仍在弹窗内。
    await page.evaluate(() => {
      const base = state.expenses[0];
      for (let i = 0; i < 18; i++) {
        state.expenses.push({ id: 'x' + i, date: '2026-01-15', amount: 10 + i, note: '长表 ' + i, tags: { ...base.tags } });
      }
      saveState();
      renderAll();
    });
    await page.locator('#tabs-expenses .tab-btn[data-tab="expense-trend"]').click();
    const monthRow = page.locator('#expense-trend-list .row-hit').last();
    await expect(monthRow).toBeVisible();
    await monthRow.click();
    await expect(page.locator('#snapshot-modal')).toBeVisible();

    const g = await page.evaluate(() => {
      const c = document.getElementById('snapshot-modal');
      const title = document.getElementById('snapshot-modal-title');
      return {
        overflowed: c.scrollHeight > c.clientHeight + 8,
        scrollTop: c.scrollTop,
        titleTop: title.getBoundingClientRect().top,
        focusInside: document.getElementById('snapshot-modal').contains(document.activeElement),
      };
    });
    expect(g.overflowed, '这条用例需要一份真的会溢出的长表（否则断言无意义）').toBe(true);
    expect(g.scrollTop, '弹窗正文必须停在顶部（标题与摘要在视野里）').toBe(0);
    expect(g.focusInside, '不滚到顶不等于不搬焦点：焦点仍须在弹窗内').toBe(true);
  });
});

test.describe('日期选择器与复制', () => {
  // 用户实测两处：
  //  ① 点「复制」时日期选择器自己弹出来（想要的只是「默认今天」）
  //  ② 日历里 18 号明明是周日，却被排在「周五」下面
  //
  // ②的根因是 CSS：`.flatpickr-day { max-width: 36px }`，而日历容器 308px、星期表头
  // 7 等分各 43.97px —— 36×8=288 < 308，于是**一行塞进 8 天**，表头却只有 7 个，
  // 整月错位。判据用「每行天数必须等于星期表头个数」，不写死 7（将来若改成 6 天制，
  // 这条仍然成立），也不依赖具体日期。
  //
  // ①的根因是「openModal 聚焦第一个表单控件」与 flatpickr「聚焦即展开」撞车。
  //
  // 这两条都必须在**真实 flatpickr** 下验证：E2E 的 stubExternal 把它换成了空壳。
  // 故本组用例自己注入一个最小 flatpickr 替身——它复刻真实库的两个关键行为
  // （聚焦即展开、setDate 不触发交互副作用），但不依赖外网。
  const FAKE = `
    window.flatpickr = function(sel, opts) {
      const el = document.querySelector(sel);
      const cal = document.createElement('div');
      cal.className = 'flatpickr-calendar';
      document.body.appendChild(cal);
      const open = () => { cal.classList.add('open'); };
      const close = () => { cal.classList.remove('open'); };
      const inst = {
        setDate(d, trigger) { el.value = d; if (trigger && opts.onChange) opts.onChange([d], d); },
        open, close,
        config: opts,
      };
      el._flatpickr = inst;
      el.addEventListener('focus', () => { if (opts.openOnFocus !== false) open(); });
      el.addEventListener('click', open);
      return inst;
    };
    window.flatpickr.l10ns = { zh: {} };
  `;

  test('点「复制」不得自动弹出日期选择器（只要默认今天）', async ({ page }) => {
    await stubExternal(page);
    await seed(page, sampleState());
    await page.addInitScript(FAKE);
    await page.goto('index.html');
    await waitReady(page);
    await openExpenseTable(page);
    await page.locator('#expenses-rows .row-btn.copy').first().click();
    await expect(page.locator('#expense-modal')).toBeVisible();
    await expect(page.locator('#expense-modal-title')).toHaveText('复制消费');
    // 关键断言：日历不得处于展开态
    const open = await page.evaluate(() => !!document.querySelector('.flatpickr-calendar.open'));
    expect(open, '点「复制」时日期选择器不该自己弹出来').toBe(false);
  });

  test('日历网格：每天宽度不得写死像素（写死会让一行塞进 8 天、整月错位）', async ({ page }) => {
    // 根因是 CSS 而非 JS：`.flatpickr-day { max-width: 36px }`，而日历容器 308px、
    // 星期表头 7 等分各 43.97px —— 36×8=288 < 308，于是每行塞进 **8 天**，
    // 表头却只有 7 个，整月错位：2026-10-18（周日）被排到「周五」下面。
    //
    // 判据直接读**样式表里的规则文本**（不依赖 flatpickr 是否加载，也不靠探针布局——
    // 探针里 `calc(100%/7)` 的百分比基准与真实日历不同，量出来是假的）。
    // 要求：宽度必须是相对容器的方式（百分比 / calc），不得出现固定像素 max-width。
    await stubExternal(page);
    await seed(page, sampleState());
    await page.goto('index.html');
    await waitReady(page);

    const decl = await page.evaluate(() => {
      for (const sheet of document.styleSheets) {
        let rules;
        try { rules = sheet.cssRules; } catch (e) { continue; }
        for (const r of rules) {
          if (r.selectorText && /\.flatpickr-day\b/.test(r.selectorText) && r.style && r.style.maxWidth) {
            return r.style.maxWidth;
          }
        }
      }
      return null;
    });

    expect(decl, '必须找到 .flatpickr-day 的 max-width 声明').toBeTruthy();
    expect(/^\d+(\.\d+)?px$/.test(decl.trim()), `max-width 不能是固定像素（当前 ${decl}）：容器一宽就会一行塞进 8 天`).toBe(false);
    expect(decl, 'max-width 应相对容器（百分比或 calc）').toMatch(/calc\(|%/);
  });
});

test.describe('资产排序的键盘通道', () => {
  test('聚焦把手后 ↑/↓ 能移动资产顺序，焦点跟着走', async ({ appPage: page }) => {
    await gotoAssets(page, 'assets');
    const order = () => page.evaluate(() =>
      [...document.querySelectorAll('#assets-rows .asset-row')].map(r => r.dataset.id).join(','));
    const before = await order();
    expect(before).toBe('a-cash,a-fund,a-hk');

    const handle = page.locator('#assets-rows .asset-row[data-id="a-cash"] .drag-handle');
    await handle.focus();
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('#assets-rows .asset-row[data-id="a-cash"] .drag-handle'))
      .toBeFocused(); // 焦点跟着被移动的行走（连续按才可用）
    expect(await order(), '↓ 应把该资产下移一格').toBe('a-fund,a-cash,a-hk');

    await page.keyboard.press('ArrowDown');
    expect(await order()).toBe('a-fund,a-hk,a-cash');
    await page.keyboard.press('ArrowDown');
    expect(await order(), '已在最后一行，再按 ↓ 不得越界').toBe('a-fund,a-hk,a-cash');

    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    expect(await order(), '↑ 三次后应回到原序（第三次已到顶，不越界）').toBe('a-cash,a-fund,a-hk');

    const active = await page.evaluate(() =>
      document.querySelectorAll('#assets-list .sort-indicator.active').length);
    expect(active, '移动顺序后应清除列排序状态').toBe(0);
  });
});

test.describe('Tab 滑动指示条', () => {
  test('切换 Tab 后指示条滑到目标按钮下方（几何对位）', async ({ appPage: page }) => {
    const geo = () => page.evaluate(() => {
      const bar = document.querySelector('#tabs-expenses .tab-bar');
      const ind = bar.querySelector('.tab-indicator');
      const btn = bar.querySelector('.tab-btn.active');
      const cs = getComputedStyle(ind);
      return {
        x: Math.round(parseFloat(cs.left)),
        w: Math.round(parseFloat(cs.width)),
        btnX: Math.round(btn.offsetLeft),
        btnW: Math.round(btn.offsetWidth),
        dur: cs.transitionDuration,
      };
    });

    const g1 = await geo();
    expect(g1.w, '初始指示条宽度应等于「消费记录」按钮宽').toBe(g1.btnW);

    await page.locator('#tabs-expenses .tab-btn[data-tab="expense-chart"]').click();
    await expect
      .poll(async () => {
        const g = await geo();
        return g.x === g.btnX && g.w === g.btnW;
      }, { message: '指示条应滑到「消费分布」按钮的位置与宽度' })
      .toBe(true);
    const g2 = await geo();
    expect(g2.x, '指示条应滑到「消费分布」按钮的 offsetLeft').toBe(g2.btnX);
    expect(g2.w).toBe(g2.btnW);
    expect(g2.x, '指示条必须真的移动了').not.toBe(g1.x);

    const durs = g2.dur.split(',').map((x) => parseFloat(x));
    expect(durs.every((d) => d < 0.001), `减动效时过渡时长应归零（当前 ${g2.dur}）`).toBe(true);
  });

  test('全站指示条数量 = Tab 栏数（不是每个按钮一根）', async ({ appPage: page }) => {
    const n = await page.evaluate(() => document.querySelectorAll('.tab-indicator').length);
    expect(n, '两条 Tab 栏各一根，共 2').toBe(2);
  });
});

test.describe('窄屏 Tab 栏：标签不许折行（横滚代替换行）', () => {
  // 用户实测（420px）：四个 Tab 各自折成两行（「消费记 录」「分类管 理」）——中文在词中折断，
  // 黄条也对不上任何一行。Tab 标签是最短的定长词汇，折行只会让它更难读；放不下就该横滚。
  // 判据量的是**文字那一段**的行盒，不是整个按钮：按钮里现在还有一枚图标，
  // 整个按钮的 client rects 会永远是 2 段（图标一段、文字一段），那量的是「有没有图标」而不是「折没折行」。
  const wrappedTabs = (page) =>
    page.evaluate(() => {
      const out = [];
      for (const bar of document.querySelectorAll('.tab-bar')) {
        for (const btn of bar.querySelectorAll('.tab-btn')) {
          if (!btn.getBoundingClientRect().width) continue; // 隐藏容器的 Tab 栏（display:none）
          const label = btn.querySelector('span[data-i18n]') || btn;
          const range = document.createRange();
          range.selectNodeContents(label);
          const tops = new Set([...range.getClientRects()].map((r) => Math.round(r.top)));
          if (tops.size > 1) out.push(btn.textContent.trim());
        }
      }
      return out;
    });

  test('420px：消费侧四个 Tab 都只占一行，放不下时 Tab 栏横向滚动', async ({ appPage: page }) => {
    await page.setViewportSize({ width: 420, height: 900 });
    const wrapped = await wrappedTabs(page);
    expect(wrapped, `这些 Tab 标签折成了两行：${wrapped.join('、')}`).toEqual([]);
    const bar = await page.evaluate(() => {
      const b = document.querySelector('#tabs-expenses .tab-bar');
      return { overflowX: getComputedStyle(b).overflowX, sw: b.scrollWidth, cw: b.clientWidth };
    });
    expect(bar.overflowX, '放不下时该横滚（不该换成两行）').toBe('auto');
    expect(bar.sw, '内容宽度不应小于容器').toBeGreaterThanOrEqual(bar.cw);
  });

  test('420px：资产侧五个 Tab 也不折行（多一个 Tab 更容易被挤成两行）', async ({ appPage: page }) => {
    await page.setViewportSize({ width: 420, height: 900 });
    await gotoAssets(page);
    const wrapped = await wrappedTabs(page);
    expect(wrapped, `资产侧这些 Tab 标签折成了两行：${wrapped.join('、')}`).toEqual([]);
  });
});

test.describe('Tab/模式切换：入场方向感（内容从行的哪一端滑入）', () => {
  // 「顺滑过渡」升级为有方向的翻页：往右切内容自右滑入、往回切自左滑入。
  // 方向由 logic.js paneEnterShift 按实测 offsetLeft 判定，经 --pane-x 交给 keyframes；
  // 这里断言变量真的按方向写到了要入场的那块 pane 上（fixture 关了动效，变量与动效无关）。
  const paneX = (page, sel) =>
    page.evaluate(
      (s) => (getComputedStyle(document.querySelector(s)).getPropertyValue('--pane-x') || '').trim(),
      sel
    );

  test('切到右侧的 Tab：--pane-x=1；往回切：-1', async ({ appPage: page }) => {
    await page.locator('#tabs-expenses .tab-btn[data-tab="expense-chart"]').click();
    await expect.poll(() => paneX(page, '#tab-expense-chart')).toBe('1');
    await page.locator('#tabs-expenses .tab-btn[data-tab="expense-trend"]').click();
    await expect.poll(() => paneX(page, '#tab-expense-trend')).toBe('1');
    await page.locator('#tabs-expenses .tab-btn[data-tab="expenses"]').click();
    await expect.poll(() => paneX(page, '#tab-expenses')).toBe('-1');
  });

  test('模式切换同样带方向（消费在左、资产在右）；入场只挂内层面板，外壳不挂', async ({ appPage: page }) => {
    await gotoAssets(page);
    await expect.poll(() => paneX(page, '#tab-assets')).toBe('1');
    await expect(page.locator('#tab-assets')).toHaveClass(/enter/);
    await page.locator('#mode-expenses').click();
    await expect.poll(() => paneX(page, '#tab-expenses')).toBe('-1');
    expect(
      await page.evaluate(() => document.querySelectorAll('#content-assets.enter, #content-expenses.enter').length),
      '外壳 content-* 不得挂 .enter（死接线已删，不得回潮）'
    ).toBe(0);
  });
});

test.describe('分布图的构成清单（与图同源）', () => {
  const legendRows = (page, listId) =>
    page.evaluate((id) =>
      [...document.querySelectorAll(`#${id} .chart-legend-row`)].map((r) => ({
        idx: r.dataset.idx,
        name: r.querySelector('.chart-legend-name').textContent.trim(),
        amt: r.querySelector('.chart-legend-amt').textContent.trim(),
        pct: r.querySelector('.chart-legend-pct').textContent.trim(),
        swatch: getComputedStyle(r.querySelector('.chart-legend-swatch')).backgroundColor,
      })), listId);

  test('资产分布：金额与占比非零，百分比之和为 100，且按值降序', async ({ appPage: page }) => {
    await gotoAssets(page, 'chart');
    await expect(page.locator('#chart-legend .chart-legend-row').first()).toBeVisible();
    const rows = await legendRows(page, 'chart-legend');
    expect(rows.map((r) => r.name)).toEqual(['CNY', 'HKD']);
    expect(rows[0].amt).toBe('¥130,000.00');
    expect(rows[1].amt).toBe('¥54,347.83');
    for (const r of rows) {
      expect(r.amt, `「${r.name}」金额不得为 0（内环节点不带 value 的坑）`).not.toBe('¥0.00');
      expect(parseFloat(r.pct)).toBeGreaterThan(0);
    }
    const sum = rows.reduce((s, r) => s + parseFloat(r.pct), 0);
    expect(sum).toBeGreaterThan(99.5);
    expect(sum).toBeLessThan(100.5);
  });

  test('切到空维度：清单与图同生共死，不留上一次的行', async ({ appPage: page }) => {
    // 回归：清单容器是 chart 的兄弟节点，图被 showChartOrEmpty 藏起来时它不会自动消失，
    // 于是空态提示旁边会站着一份过期数据（同 hideChartTotal 的理由）
    await gotoAssets(page, 'chart');
    await expect(page.locator('#chart-legend .chart-legend-row').first()).toBeVisible();

    await page.evaluate(() => {
      state.categories.push({ id: 'cat-empty', name: '空维度', builtin: false, tags: ['甲', '乙'] });
      saveState(); renderCategories();
    });
    // 走真实路径回到「资产分布」：分类下拉由「进入该 Tab」这一档填（switchTab 里的
    // fillCategorySelect），而点当前已激活的 Tab 现在是空点击、不再重绘（用户实测要求）。
    await gotoAssets(page, 'assets');
    await gotoAssets(page, 'chart');
    await page.selectOption('#chart-category-select', 'cat-empty');
    await expect(page.locator('#chart-empty')).toBeVisible();
    await expect(page.locator('#chart-total')).toBeHidden();          // 总数早已会收起
    await expect(page.locator('#chart-legend .chart-legend-row')).toHaveCount(0); // 清单也必须清空
  });

  test('清单的色块与扇区同色板（idx 即 data 下标，不是排序后的行号）', async ({ appPage: page }) => {
    await gotoAssets(page, 'chart');
    await expect(page.locator('#chart-legend .chart-legend-row').first()).toBeVisible();
    const rows = await legendRows(page, 'chart-legend');
    // data 顺序 = 分类里的标签序（CNY 第 0、HKD 第 1），清单按值排但 idx 必须仍指向原位
    expect(rows.map((r) => r.idx)).toEqual(['0', '1']);
    const palette = await page.evaluate(() => color.CATEGORY_PALETTE.slice(0, 2).map((p) => p.base));
    const toRgb = (hex) => {
      const n = parseInt(hex.slice(1), 16);
      return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
    };
    expect(rows[0].swatch).toBe(toRgb(palette[0]));
    expect(rows[1].swatch).toBe(toRgb(palette[1]));

    // 下钻后色块必须仍是该分类的颜色：data 被裁成单个分类后下标恒为 0，
    // 若按下标重算色板，HKD（绿）的色块会变成 CNY 的红色（真实浏览器实测过）
    await page.locator('#chart-legend .chart-legend-row').nth(1).click();
    await expect(page.locator('#chart-legend .chart-legend-row')).toHaveCount(1);
    const drilled = await legendRows(page, 'chart-legend');
    const green = await page.evaluate(() => color.CATEGORY_PALETTE[1].shades[0]);
    expect(drilled[0].swatch, '下钻后色块跟着该分类走，不得变回第一个分类的色').toBe(toRgb(green));
  });

  test('收益分布：清单按当前口径（现金/总收益）列出，非零且随口径切换', async ({ appPage: page }) => {
    await gotoAssets(page, 'income');
    await expect(page.locator('#income-chart-legend .chart-legend-row').first()).toBeVisible();
    const cash = await legendRows(page, 'income-chart-legend');
    for (const r of cash) {
      expect(r.amt, `「${r.name}」金额不得为 0（内环节点不带 value 的坑）`).not.toBe('¥0.00');
    }
    const sum = cash.reduce((s, r) => s + parseFloat(r.pct), 0);
    expect(sum).toBeGreaterThan(99.5);

    await page.locator('#income-chart-mode-total').click();
    await expect.poll(async () => (await legendRows(page, 'income-chart-legend'))[0].amt).not.toBe(cash[0].amt);
    const total = await legendRows(page, 'income-chart-legend');
    expect(total.reduce((s, r) => s + parseFloat(r.pct), 0)).toBeGreaterThan(99.5);
  });

  test('选中分类后清单联动成该分类下的条目，能返回；换维度时选中态归零', async ({ appPage: page }) => {
    await gotoAssets(page, 'chart');
    await expect(page.locator('#chart-legend .chart-legend-row').first()).toBeVisible();
    const names = () => page.evaluate(() =>
      [...document.querySelectorAll('#chart-legend .chart-legend-name')].map((e) => e.textContent.trim()));
    const head = () => page.evaluate(() => document.getElementById('chart-legend-head').textContent.trim());

    expect(await names()).toEqual(['CNY', 'HKD']);
    expect(await head()).toBe('构成');

    await page.locator('#chart-legend .chart-legend-row').first().click();
    await expect.poll(names).toEqual(['沪深300指数', '招商银行活期']);
    expect(await head()).toContain('CNY');
    await expect.poll(() => page.evaluate(() => window.__echartsCalls.sunburstData)).toEqual(['CNY']);
    // 卡片总数也跟着换成该分类合计（否则图里的扇区与上方的数对不上）
    await expect(page.locator('#chart-total')).toHaveText('¥130,000.00');
    const pcts = await page.evaluate(() =>
      [...document.querySelectorAll('#chart-legend .chart-legend-pct')].map((e) => parseFloat(e.textContent)));
    expect(pcts.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 1);
    const amts = await page.evaluate(() =>
      [...document.querySelectorAll('#chart-legend .chart-legend-amt')].map((e) => Number(e.textContent.replace(/[^0-9.]/g, ''))));
    expect(amts.reduce((a, b) => a + b, 0)).toBeCloseTo(130000, 0);

    await page.locator('#chart-legend-head .legend-back').click();
    await expect.poll(names).toEqual(['CNY', 'HKD']);
    // 图本身也必须回到全景：这是用户报的那个 bug——清单回来了、图仍停在下钻层
    // （ECharts 原生 nodeClick 维护的 viewRoot 与清单选中态是两套状态）
    await expect.poll(() => page.evaluate(() => window.__echartsCalls.sunburstData)).toEqual(['CNY', 'HKD']);
    await expect(page.locator('#chart-total')).toHaveText('¥184,347.83');

    // 再下钻一次后换维度：选中态必须归零（否则切回同名维度会莫名又是下钻态）
    await page.locator('#chart-legend .chart-legend-row').first().click();
    await expect.poll(head).toContain('CNY');
    await page.selectOption('#chart-category-select', 'cat-type');
    await expect.poll(names).toEqual(['活期现金', '权益基金']);
    expect(await head()).toBe('构成');
    expect(await page.evaluate(() => JSON.stringify(sunburstLegendSel['chart-legend']))).toBe('null');

    await page.selectOption('#chart-category-select', 'currency');
    await expect.poll(names).toEqual(['CNY', 'HKD']);
    await page.evaluate(() => {
      chart.dispatchAction({ type: 'click', name: 'HKD', dataIndex: 2, treePathInfo: [{ name: '', value: 0 }, { name: 'HKD', value: 1 }] });
    });
    await expect.poll(head).toContain('HKD');
    await page.locator('#chart-legend-head .legend-back').click();
    await expect.poll(names).toEqual(['CNY', 'HKD']);
    await page.evaluate(() => {
      chart.dispatchAction({ type: 'click', name: '招商银行活期', dataIndex: 3, treePathInfo: [{ name: '', value: 0 }, { name: 'CNY', value: 1 }, { name: '招商银行活期', value: 2 }] });
    });
    expect(await head(), '点条目不应下钻（明细已是最后一层）').toBe('构成');

    await page.evaluate(() => {
      chart.dispatchAction({ type: 'click', name: 'HKD', dataIndex: 2, treePathInfo: [{ name: '', value: 0 }, { name: 'HKD', value: 1 }] });
    });
    await expect.poll(head).toContain('HKD');
    await page.evaluate(() => {
      chart.dispatchAction({ type: 'click', name: 'HKD', dataIndex: 2, treePathInfo: [{ name: '', value: 0 }, { name: 'HKD', value: 1 }] });
    });
    await expect.poll(head).toBe('构成');
    await expect.poll(() => page.evaluate(() => window.__echartsCalls.sunburstData)).toEqual(['CNY', 'HKD']);
  });

  test('资产分布：旭日/桑基切换，桑基三列都标百分比且清单仍可下钻', async ({ appPage: page }) => {
    await gotoAssets(page, 'chart');
    await expect.poll(() => page.evaluate(() => window.__echartsCalls && window.__echartsCalls.lastSeries && window.__echartsCalls.lastSeries[0] && window.__echartsCalls.lastSeries[0].type)).toBe('sunburst');
    await expect(page.locator('#chart-type-sunburst')).toHaveClass(/active/);
    await expect(page.locator('#chart-type-sankey')).not.toHaveClass(/active/);

    await page.locator('#chart-type-sankey').click();
    await expect.poll(() => page.evaluate(() => window.__echartsCalls && window.__echartsCalls.lastSeries && window.__echartsCalls.lastSeries[0] && window.__echartsCalls.lastSeries[0].type)).toBe('sankey');
    await expect(page.locator('#chart-type-sankey')).toHaveClass(/active/);
    await expect(page.locator('#chart-type-sunburst')).not.toHaveClass(/active/);

    const sankey = await page.evaluate(() => {
      const s = window.__echartsCalls.lastSeries[0];
      const label = s.label.formatter;
      return {
        depths: s.data.map((n) => n.depth),
        labels: s.data.map((n) => label({ name: n.name })),
        links: s.links.length,
      };
    });
    expect(sankey.depths).toEqual([0, 1, 2, 2, 1, 2]);
    expect(sankey.labels).toEqual(['100%', 'CNY 70.5%', '招商银行活期 27.1%', '沪深300指数 43.4%', 'HKD 29.5%', '汇丰香港储蓄 29.5%']);
    expect(sankey.links).toBe(5);

    await page.locator('#chart-legend .chart-legend-row').first().click();
    await expect(page.locator('#chart-total')).toHaveText('¥130,000.00');
    await expect.poll(() => page.evaluate(() => {
      const s = window.__echartsCalls.lastSeries[0];
      return s.data.map((n) => s.label.formatter({ name: n.name }));
    })).toEqual(['100%', 'CNY 100.0%', '招商银行活期 38.5%', '沪深300指数 61.5%']);
    await page.locator('#chart-legend-head .legend-back').click();
    await expect(page.locator('#chart-total')).toHaveText('¥184,347.83');

    await page.locator('#chart-type-sunburst').click();
    await expect.poll(() => page.evaluate(() => window.__echartsCalls.lastSeries[0].type)).toBe('sunburst');
    await expect(page.locator('#chart-legend .chart-legend-row')).toHaveCount(2);
  });

  test('消费分布：旭日/桑基切换，桑基三列都标百分比且清单仍可下钻', async ({ appPage: page }) => {
    await page.locator('#tabs-expenses .tab-btn[data-tab="expense-chart"]').click();
    await expect.poll(() => page.evaluate(() => window.__echartsCalls && window.__echartsCalls.lastSeries && window.__echartsCalls.lastSeries[0] && window.__echartsCalls.lastSeries[0].type)).toBe('sunburst');
    await expect(page.locator('#expense-chart-type-sunburst')).toHaveClass(/active/);
    await expect(page.locator('#expense-chart-type-sankey')).not.toHaveClass(/active/);
    await page.selectOption('#expense-chart-month-select', '2026-01');

    await page.locator('#expense-chart-type-sankey').click();
    await expect.poll(() => page.evaluate(() => window.__echartsCalls && window.__echartsCalls.lastSeries && window.__echartsCalls.lastSeries[0] && window.__echartsCalls.lastSeries[0].type)).toBe('sankey');
    await expect(page.locator('#expense-chart-type-sankey')).toHaveClass(/active/);
    await expect(page.locator('#expense-chart-type-sunburst')).not.toHaveClass(/active/);

    const sankey = await page.evaluate(() => {
      const s = window.__echartsCalls.lastSeries[0];
      const label = s.label.formatter;
      return {
        depths: s.data.map((n) => n.depth),
        labels: s.data.map((n) => label({ name: n.name })),
        links: s.links.length,
        values: s.links.map((l) => l.value),
      };
    });
    expect(sankey.depths).toEqual([0, 1, 2, 1, 2]);
    expect(sankey.labels).toEqual(['100%', '微信 2.7%', '午餐 2.7%', '支付宝 97.3%', '房租 97.3%']);
    expect(sankey.links).toBe(4);
    expect(sankey.values.reduce((a, b) => a + b, 0)).toBeCloseTo(88.5 * 2 + 3200 * 2 + 0, 0);

    // 清单与下钻在桑基模式下照旧：点第一行（支付宝）只剩该分类，返回条回全量
    await expect(page.locator('#expense-chart-legend .chart-legend-row').first()).toBeVisible();
    await page.locator('#expense-chart-legend .chart-legend-row').first().click();
    await expect(page.locator('#expense-chart-total')).toHaveText('¥3,200.00');
    await expect.poll(() => page.evaluate(() => {
      const s = window.__echartsCalls.lastSeries[0];
      return s.data.map((n) => s.label.formatter({ name: n.name }));
    })).toEqual(['100%', '支付宝 100.0%', '房租 100.0%']);
    await page.locator('#expense-chart-legend-head .legend-back').click();
    await expect(page.locator('#expense-chart-total')).toHaveText('¥3,288.50');

    await page.locator('#expense-chart-type-sunburst').click();
    await expect.poll(() => page.evaluate(() => window.__echartsCalls.lastSeries[0].type)).toBe('sunburst');
    await expect(page.locator('#expense-chart-legend .chart-legend-row')).toHaveCount(2);
  });

  test('桑基下钻/返回每次都重放动画：换数据前先 clear 重建视图（旭日不需要）', async ({ appPage: page }) => {
    await gotoAssets(page, 'chart');
    await expect.poll(() => page.evaluate(() => window.__echartsCalls && window.__echartsCalls.lastSeries && window.__echartsCalls.lastSeries[0] && window.__echartsCalls.lastSeries[0].type)).toBe('sunburst');
    await page.locator('#chart-type-sankey').click();
    await expect.poll(() => page.evaluate(() => window.__echartsCalls.lastSeries[0].type)).toBe('sankey');

    const clears = () => page.evaluate(() => (window.__echartsCalls.clear || []).filter((id) => id === 'sunburst-chart').length);
    const before = await clears();
    await page.locator('#chart-legend .chart-legend-row').first().click();
    await expect.poll(() => page.evaluate(() => window.__echartsCalls.lastSeries[0].data.length)).toBe(4);
    const afterDrill = await clears();
    expect(afterDrill, '桑基下钻前要清一次实例：ECharts 桑基视图复用后不再播揭幕动画').toBeGreaterThan(before);

    await page.locator('#chart-legend-head .legend-back').click();
    await expect.poll(() => page.evaluate(() => window.__echartsCalls.lastSeries[0].data.length)).toBe(6);
    expect(await clears(), '返回也要重放同样的动画').toBeGreaterThan(afterDrill);

    await page.locator('#chart-type-sunburst').click();
    await expect.poll(() => page.evaluate(() => window.__echartsCalls.lastSeries[0].type)).toBe('sunburst');
    const beforeSunburst = await clears();
    await page.locator('#chart-legend .chart-legend-row').first().click();
    await expect.poll(() => page.evaluate(() => window.__echartsCalls.sunburstData)).toEqual(['CNY']);
    expect(await clears(), '旭日扇区自己会动，不该多清一次实例').toBe(beforeSunburst);
  });

  test('消费分布：选「全部时间」后换页签回来不被弹回最新月', async ({ appPage: page }) => {
    const tab = (t) => page.locator(`#tabs-expenses .tab-btn[data-tab="${t}"]`).click();
    await tab('expense-chart');
    await expect(page.locator('#expense-chart-month-select')).toHaveValue('2026-02');
    await page.selectOption('#expense-chart-month-select', '');
    await expect(page.locator('#expense-chart-total')).toHaveText('¥3,330.50');
    await tab('expenses');
    await tab('expense-chart');
    await expect(page.locator('#expense-chart-month-select'), '用户选的「全部时间」是明确选择，不该被重新默认').toHaveValue('');
    await expect(page.locator('#expense-chart-total')).toHaveText('¥3,330.50');
  });

  test('全时间桑基：明细全部列出不折「其他」，图纸按节点数长高，每个节点都写名称与占比', async ({ page }) => {
    const base = sampleState();
    const many = [];
    for (let d = 1; d <= 60; d++) {
      many.push({ id: 'm-' + d, date: '2026-01-' + String((d % 28) + 1).padStart(2, '0'), amount: 10, note: '小项 ' + d, tags: { 'ec-pay': '支付宝', 'ec-type': '餐饮' } });
    }
    await openWith(page, { ...base, expenses: many });
    await page.locator('#tabs-expenses .tab-btn[data-tab="expense-chart"]').click();
    await expect.poll(() => page.evaluate(() => window.__echartsCalls && window.__echartsCalls.lastSeries && window.__echartsCalls.lastSeries[0] && window.__echartsCalls.lastSeries[0].type)).toBe('sunburst');
    await page.selectOption('#expense-chart-month-select', '');
    await page.locator('#expense-chart-type-sankey').click();
    await expect.poll(() => page.evaluate(() => window.__echartsCalls.lastSeries[0].type)).toBe('sankey');

    const info = await page.evaluate(() => {
      const s = window.__echartsCalls.lastSeries[0];
      const label = s.label.formatter;
      const details = s.data.filter((n) => n.depth === 2);
      const canvas = document.getElementById('expense-sunburst-chart').closest('.chart-canvas');
      return {
        total: s.data.length,
        details: details.length,
        labels: details.map((n) => label({ name: n.name })),
        gap: s.nodeGap,
        canvasH: Math.round(canvas.getBoundingClientRect().height),
        canvasW: Math.round(canvas.getBoundingClientRect().width),
      };
    });
    expect(info.details, '明细 60 条全部要列出，不折「其他」').toBe(60);
    expect(info.labels.some((t) => t.includes('其他')), '桑基里不得出现「其他」节点').toBe(false);
    expect(info.labels.every((t) => /%$/.test(t)), '再小的节点也要写百分比，不能因为放不下就把标签藏起来').toBe(true);
    expect(info.gap, '节点间距至少留出一行字高，小节点标签不与邻居叠在一起').toBeGreaterThanOrEqual(13);
    expect(info.canvasH, '60 个明细节点装不进 520 方图，图纸必须长高').toBeGreaterThan(info.canvasW);

    await page.locator('#expense-chart-type-sunburst').click();
    await expect.poll(() => page.evaluate(() => window.__echartsCalls.lastSeries[0].type)).toBe('sunburst');
    const backH = await page.evaluate(() => {
      const canvas = document.getElementById('expense-sunburst-chart').closest('.chart-canvas');
      return { w: Math.round(canvas.getBoundingClientRect().width), h: Math.round(canvas.getBoundingClientRect().height) };
    });
    expect(backH.h, '切回旭日要恢复 1:1 方图').toBe(backH.w);
  });

  test('桑基照旭日逻辑：悬停清单高亮对应节点，点图上分类节点下钻/再点返回', async ({ appPage: page }) => {
    await page.locator('#tabs-expenses .tab-btn[data-tab="expense-chart"]').click();
    await expect(page.locator('#expense-chart-legend .chart-legend-row').first()).toBeVisible();
    await page.selectOption('#expense-chart-month-select', '2026-01');
    await page.locator('#expense-chart-type-sankey').click();
    await expect.poll(() => page.evaluate(() => window.__echartsCalls && window.__echartsCalls.lastSeries && window.__echartsCalls.lastSeries[0] && window.__echartsCalls.lastSeries[0].type)).toBe('sankey');
    // 节点顺序：total=0, c0(微信)=1, c0-0=2, c1(支付宝)=3, c1-0=4
    await expect.poll(() => page.evaluate(() => window.__echartsCalls.lastSeries[0].data.map((n) => n.name))).toEqual(['total', 'c0', 'c0-0', 'c1', 'c1-0']);

    const dispatched = () => page.evaluate(() =>
      (window.__echartsCalls.dispatch || []).filter((d) => d.id === 'expense-sunburst-chart').map((d) => d.action));
    await page.evaluate(() => { window.__echartsCalls.dispatch.length = 0; });
    // 悬停清单第一行（支付宝，idx=1）：必须高亮桑基里对应的分类节点下标 3（不是旭日扁树下标）
    await page.locator('#expense-chart-legend .chart-legend-row').first().hover();
    await expect.poll(dispatched).toEqual([{ type: 'highlight', seriesIndex: 0, dataIndex: 3 }]);
    await page.mouse.move(0, 0);
    await expect.poll(dispatched).toEqual([
      { type: 'highlight', seriesIndex: 0, dataIndex: 3 },
      { type: 'downplay', seriesIndex: 0, dataIndex: 3 },
    ]);

    // 点图上分类节点（左边的桑基色块）也能下钻；再点一次返回全景
    const clickNode = () => page.evaluate(() => {
      const chart = window.__echartsCalls.instances['expense-sunburst-chart'];
      chart.dispatchAction({ type: 'click', seriesType: 'sankey', dataType: 'node', name: 'c1', dataIndex: 3, data: { name: 'c1', display: '支付宝', depth: 1 } });
    });
    await clickNode();
    await expect.poll(() => page.locator('#expense-chart-total').textContent()).toBe('¥3,200.00');
    await expect.poll(() => page.evaluate(() => window.__echartsCalls.lastSeries[0].data.map((n) => n.name))).toEqual(['total', 'c0', 'c0-0']);
    await clickNode();
    await expect.poll(() => page.locator('#expense-chart-total').textContent()).toBe('¥3,288.50');
    await expect.poll(() => page.evaluate(() => window.__echartsCalls.lastSeries[0].data.map((n) => n.name))).toEqual(['total', 'c0', 'c0-0', 'c1', 'c1-0']);

    // 根（depth 0）与明细（depth 2）点击不下钻（与旭日内/外环同一口径）
    await page.evaluate(() => {
      const chart = window.__echartsCalls.instances['expense-sunburst-chart'];
      chart.dispatchAction({ type: 'click', seriesType: 'sankey', dataType: 'node', name: 'total', dataIndex: 0, data: { name: 'total', display: '100%', depth: 0 } });
      chart.dispatchAction({ type: 'click', seriesType: 'sankey', dataType: 'node', name: 'c0-0', dataIndex: 2, data: { name: 'c0-0', display: '午餐', depth: 2 } });
    });
    await expect(page.locator('#expense-chart-total')).toHaveText('¥3,288.50');
  });

  test('消费分布：清单随月份筛选联动（切月后金额跟着变）', async ({ appPage: page }) => {
    await page.locator('#tabs-expenses .tab-btn[data-tab="expense-chart"]').click();
    await expect(page.locator('#expense-chart-legend .chart-legend-row').first()).toBeVisible();
    const all = await legendRows(page, 'expense-chart-legend');
    expect(all.reduce((s, r) => s + parseFloat(r.pct), 0)).toBeGreaterThan(99.5);

    await page.selectOption('#expense-chart-month-select', '2026-02');
    await expect.poll(async () => (await legendRows(page, 'expense-chart-legend')).length).toBe(1);
    const feb = await legendRows(page, 'expense-chart-legend');
    expect(feb[0].name).toBe('微信');
    expect(feb[0].amt).toBe('¥42.00');
    expect(feb[0].pct).toBe('100.0%');
  });

  test('悬停清单行高亮**对应**扇区：dataIndex 必须是扁平树下标（不是行号、也不是顶层下标）', async ({ appPage: page }) => {
    // 三种下标一次分清（这个坑踩过两次）：
    //   行号       —— 清单按值降序后的位置；用它就是「悬停 A 高亮 B」
    //   顶层下标   —— data 数组里的位置；**仍不对**：ECharts 的 dataIndex 是扁平树下标，
    //                 虚拟根占 0，于是顶层分类 N 对应 N+1（差一个），明细还要再加前面兄弟的份额
    //   扁平树下标 —— 唯一对的（logic.js sunburstNodePath 负责换算）
    // 用消费分布：清单按值降序（支付宝 3200 > 微信 88.5）而 data 是标签序（微信在前），
    // 三种下标互不相等，谁也糊弄不过去。
    await page.locator('#tabs-expenses .tab-btn[data-tab="expense-chart"]').click();
    await expect(page.locator('#expense-chart-legend .chart-legend-row').first()).toBeVisible();
    await page.selectOption('#expense-chart-month-select', '2026-01');
    await expect.poll(async () => (await legendRows(page, 'expense-chart-legend')).length).toBe(2);
    const rows = await legendRows(page, 'expense-chart-legend');
    expect(rows.map((r) => r.name), '清单按值降序').toEqual(['支付宝', '微信']);
    expect(rows.map((r) => r.idx), 'idx 仍指向 data 原位（色板取色用）').toEqual(['1', '0']);

    const dispatched = () => page.evaluate(() =>
      (window.__echartsCalls.dispatch || []).filter((d) => d.id === 'expense-sunburst-chart').map((d) => d.action));
    await page.evaluate(() => { window.__echartsCalls.dispatch.length = 0; });

    // 2026-01 的树：root=0, 微信=1, 午餐=2, 支付宝=3, 房租=4
    // → 悬停「支付宝」（data 顶层下标 1、清单行号 0）必须发 dataIndex 3
    await page.locator('#expense-chart-legend .chart-legend-row').first().hover();
    await expect.poll(dispatched).toEqual([{ type: 'highlight', seriesIndex: 0, dataIndex: 3 }]);

    await page.mouse.move(0, 0);
    await expect.poll(dispatched).toEqual([
      { type: 'highlight', seriesIndex: 0, dataIndex: 3 },
      { type: 'downplay', seriesIndex: 0, dataIndex: 3 },
    ]);
  });
});

test.describe('消费「较平常」（近 12 个月同长度窗口）', () => {
  // 一直用 2025-01..2026-02 的账本 + 冻结到 2026-03-18：目标月选 2026-02（完整月），
  // 每月 1 号房租 1000 + 15 号餐饮 200，平常 = 1200。月中对齐另用当月分支单测覆盖。
  const mk = (over = {}) => {
    const rows = [];
    for (let i = 0; i < 14; i++) {
      const m = date.addMonths('2025-01', i);
      // 涨幅放在「住房」（标签表里排第二），这样「按变动排序」和「照标签原序」的首行不同
      rows.push({ id: 'r' + i, date: m + '-01', amount: m === '2026-02' ? 1500 : 1000, note: '房租', tags: { 'ec-type': '住房', 'ec-pay': '支付宝' } });
      rows.push({ id: 'f' + i, date: m + '-15', amount: 200, note: '餐饮', tags: { 'ec-type': '餐饮', 'ec-pay': '微信' } });
    }
    return {
      ...sampleState(),
      expenses: over.tiny ? [
        { id: 't1', date: '2026-02-01', amount: 1000, tags: { 'ec-type': '住房' } },
        { id: 't2', date: '2026-02-10', amount: 50, tags: { 'ec-type': '餐饮' } },
      ] : rows,
    };
  };
  const openTrend = async (page, state) => {
    await page.clock.setFixedTime(new Date('2026-03-18T10:00:00'));
    await openWith(page, state);
    await page.locator('#tabs-expenses .tab-btn[data-tab="expense-trend"]').click();
    await expect(page.locator('#expense-trend-list .row-hit').first()).toBeVisible();
  };

  test('趋势列表每月一行「较平常」，涨的那月差额真实可见', async ({ page }) => {
    await openTrend(page, mk());
    const feb = page.locator('#expense-trend-list .row-hit').filter({ hasText: '2026年2月' });
    await expect(feb).toContainText('较平常 +¥500.00');
    const jan = page.locator('#expense-trend-list .row-hit').filter({ hasText: '2026年1月' });
    await expect(jan).toContainText('较平常 ±¥0.00');
  });

  test('对比弹窗切「近 12 个月平常」：沿用差额表，涨跌榜住房排第一', async ({ page }) => {
    await openTrend(page, mk());
    await page.getByRole('button', { name: '对比两月' }).click();
    await page.selectOption('#exp-compare-target-select', '2026-02');
    await page.selectOption('#exp-compare-cat-select', 'ec-type');
    await page.selectOption('#exp-compare-base-mode', 'normal');
    await expect(page.locator('#exp-compare-base-month-label')).toBeHidden();
    await expect(page.locator('#exp-compare-hero')).toContainText('+¥500.00');
    await expect(page.locator('#exp-compare-context')).toContainText('平常');
    const first = page.locator('#exp-compare-detail-content .asset-row:not(.list-head)').first();
    await expect(first).toContainText('住房');
    await expect(first).toContainText('+500');
  });

  test('历史不足 28 天：不给「平常」，不报假差额', async ({ page }) => {
    await openTrend(page, mk({ tiny: true }));
    await expect(page.locator('#expense-trend-list')).not.toContainText('较平常');
    // 页面跑的是同一份纯逻辑：不足 28 天就是没有基准，不给逐标签差额表
    const r = await page.evaluate(() => expense.expenseNormalTagRows(state.expenses, '2026-02', '2026-02-20', 'ec-type', ['住房', '餐饮']));
    expect(r.available).toBe(false);
    expect(r.rows).toEqual([]);
  });

  test('月中：1 号入账的固定支出不被判「较平常暴增」', async ({ page }) => {
    const rentOnly = [];
    for (let i = 0; i < 12; i++) {
      const m = date.addMonths('2025-03', i);
      rentOnly.push({ id: 'r' + i, date: m + '-01', amount: 1000, tags: { 'ec-type': '住房' } });
      rentOnly.push({ id: 'x' + i, date: m + '-20', amount: 500, tags: { 'ec-type': '餐饮' } });
    }
    rentOnly.push({ id: 'r-now', date: '2026-03-01', amount: 1000, tags: { 'ec-type': '住房' } });
    await page.clock.setFixedTime(new Date('2026-03-05T10:00:00'));
    await openWith(page, { ...sampleState(), expenses: rentOnly });
    await page.locator('#tabs-expenses .tab-btn[data-tab="expense-trend"]').click();
    const mar = page.locator('#expense-trend-list .row-hit').filter({ hasText: '2026年3月' });
    await expect(mar).toContainText('较平常 ±¥0.00');
  });

  test('切回「起始月」基准：旧的两月对比照常工作', async ({ page }) => {
    await openTrend(page, mk());
    await page.getByRole('button', { name: '对比两月' }).click();
    await page.selectOption('#exp-compare-target-select', '2026-02');
    await page.selectOption('#exp-compare-cat-select', 'ec-type');
    await page.selectOption('#exp-compare-base-select', '2026-01');
    await page.selectOption('#exp-compare-base-mode', 'normal');
    await page.selectOption('#exp-compare-base-mode', 'month');
    await expect(page.locator('#exp-compare-base-month-label')).toBeVisible();
    await expect(page.locator('#exp-compare-hero')).toContainText('+¥500.00');
    // 两月模式沿用旧表（按标签原序，不排序）；住房那行仍给出 +500
    await expect(page.locator('#exp-compare-detail-content .asset-row:not(.list-head)').first()).toContainText('餐饮');
    await expect(page.locator('#exp-compare-detail-content .asset-row:not(.list-head)').filter({ hasText: '住房' })).toContainText('+500');
  });
});

// 对比差额的「图形优先」：零线两侧各一根带符号条，精确数字仍留在表里。
// 有涨有跌才能验出方向；住房 +800 / 餐饮 -100 分处零线两侧。
test.describe('对比差额双向条（图形优先，数字不丢）', () => {
  const rentOf = { '2026-01': 700, '2026-02': 1500 };
  const foodOf = { '2026-01': 200, '2026-02': 100 };
  const rows = [];
  for (let i = 0; i < 14; i++) {
    const m = date.addMonths('2025-01', i);
    rows.push({ id: 'r' + i, date: m + '-01', amount: rentOf[m] || 1000, note: '房租', tags: { 'ec-type': '住房', 'ec-pay': '支付宝' } });
    rows.push({ id: 'f' + i, date: m + '-15', amount: foodOf[m] || 200, note: '餐饮', tags: { 'ec-type': '餐饮', 'ec-pay': '微信' } });
  }
  const state = () => ({ ...sampleState(), expenses: rows });

  test('消费对比：每行一根零轴条，涨右跌左，精确 ±¥ 仍在行里', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-03-18T10:00:00'));
    await openWith(page, state());
    await page.locator('#tabs-expenses .tab-btn[data-tab="expense-trend"]').click();
    await page.getByRole('button', { name: '对比两月' }).click();
    await page.selectOption('#exp-compare-base-select', '2026-01');
    await page.selectOption('#exp-compare-target-select', '2026-02');
    await page.selectOption('#exp-compare-cat-select', 'ec-type');
    await expect(page.locator('#expense-compare-modal')).toBeVisible();
    const body = page.locator('#exp-compare-detail-content .asset-row:not(.list-head)');
    await expect(page.locator('#exp-compare-detail-content .cmp-bar-axis')).toHaveCount(2);
    await expect(page.locator('#exp-compare-detail-content .cmp-bar-up')).toHaveCount(1);
    await expect(page.locator('#exp-compare-detail-content .cmp-bar-down')).toHaveCount(1);
    // 精确数字原样保留：住房涨、餐饮跌，条不能替代读数
    await expect(body.filter({ hasText: '住房' })).toContainText('+800');
    await expect(body.filter({ hasText: '餐饮' })).toContainText('-100');
    await expect(body.filter({ hasText: '住房' }).locator('.cmp-bar-up')).toHaveCount(1);
    await expect(body.filter({ hasText: '餐饮' }).locator('.cmp-bar-down')).toHaveCount(1);
  });

  test('快照对比：同一套零轴条，资产一涨一跌各在一侧', async ({ page }) => {
    await openWith(page, state());
    await gotoAssets(page, 'history');
    await page.evaluate(() => {
      const a = state.assets;
      state.snapshots = [
        { month: '2026-01', note: '', totalCNY: 0, currencyRates: { ...state.rates },
          assets: a.map(x => ({ ...x, amount: x.id === 'a-cash' ? 40000 : x.amount })), updatedAt: '2026-01-01T00:00:00.000Z' },
        { month: '2026-02', note: '', totalCNY: 0, currencyRates: { ...state.rates },
          assets: a.map(x => ({ ...x, amount: x.id === 'a-cash' ? 60000 : (x.id === 'a-fund' ? 60000 : x.amount) })), updatedAt: '2026-02-01T00:00:00.000Z' },
      ];
      openCompareModal();
    });
    await expect(page.locator('#compare-modal')).toBeVisible();
    await expect(page.locator('#compare-detail-content .cmp-bar-up')).toHaveCount(1);
    await expect(page.locator('#compare-detail-content .cmp-bar-down')).toHaveCount(1);
    // 精确差额与「新增/移除」徽章照旧
    await expect(page.locator('#compare-detail-content .asset-row:not(.list-head)').filter({ hasText: '招商银行活期' })).toContainText('+20,000');
    await expect(page.locator('#compare-detail-content')).toContainText('变动 %');
  });

  test('趋势列表：环比与较平常各配一根带符号小条，精确值仍是辅助文字', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-03-18T10:00:00'));
    await openWith(page, state());
    await page.locator('#tabs-expenses .tab-btn[data-tab="expense-trend"]').click();
    await expect(page.locator('#expense-trend-list .row-hit').first()).toBeVisible();
    await expect(page.locator('#expense-trend-list .cmp-mini-up').first()).toBeVisible();
    await expect(page.locator('#expense-trend-list .cmp-mini-down').first()).toBeVisible();
    // 精确读数没被图形吃掉（既有断言守住「较平常 +¥X」，这里补环比）
    const feb = page.locator('#expense-trend-list .row-hit').filter({ hasText: '2026年2月' });
    await expect(feb).toContainText('较上月 +¥700.00');
    await expect(feb).toContainText('较平常');
  });
});

test.describe('页头导航：任何宽度都是一行，设置贴右', () => {
  for (const width of [1280, 768, 640, 480, 390, 360, 320]) {
    test(`${width}px 不换行、不堆叠`, async ({ appPage: page }) => {
      await page.setViewportSize({ width, height: 900 });
      const m = await page.evaluate(() => {
        const rect = (sel) => {
          const b = document.querySelector(sel).getBoundingClientRect();
          return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, h: b.height };
        };
        const mid = (r) => (r.top + r.bottom) / 2;
        const inner = rect('.app-header-inner');
        const main = rect('.header-main');
        const actions = rect('.header-actions');
        const settings = rect('.header-actions .header-action:last-child');
        return {
          wrap: getComputedStyle(document.querySelector('.app-header-inner')).flexWrap,
          innerRight: inner.right,
          mainMid: mid(main),
          actionsMid: mid(actions),
          expensesTop: rect('#mode-expenses').top,
          assetsTop: rect('#mode-assets').top,
          settingsRight: settings.right,
          headerH: rect('.app-header').h,
          scrollW: document.documentElement.scrollWidth,
          viewW: innerWidth,
          settingsIsLast: document.querySelector('.header-actions').lastElementChild === document.querySelector('.header-actions .header-action:last-child'),
        };
      });
      const msg = `@${width}px ${JSON.stringify(m)}`;
      expect(m.wrap, msg).toBe('nowrap');
      expect(Math.abs(m.mainMid - m.actionsMid), msg).toBeLessThan(2);
      expect(Math.abs(m.expensesTop - m.assetsTop), msg).toBeLessThan(1);
      expect(m.innerRight - m.settingsRight, msg).toBeLessThanOrEqual(32);
      expect(m.settingsIsLast, msg).toBe(true);
      expect(m.headerH, msg).toBeLessThan(110);
      expect(m.scrollW, msg).toBeLessThanOrEqual(m.viewW + 1);
    });
  }
});
