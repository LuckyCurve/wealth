const { test, expect, visitAllTabs, gotoAssets, sampleState, seed, waitReady, stubExternal, samplePixels, INDEX_URL, openExpenseTable } = require('./fixtures');

async function openWith(page, state) {
  await stubExternal(page);
  await seed(page, state);
  await page.goto('index.html');
  await waitReady(page);
}

const gotoAssetsTab = (page, tab) => gotoAssets(page, tab === 'assets' ? undefined : tab);

const uniqStyles = (page, selector, props) =>
  page.evaluate(
    ([sel, list]) => {
      const cs = (el, p) => getComputedStyle(el)[p];
      return [
        ...new Set(
          [...document.querySelectorAll(sel)].map((el) => list.map((p) => cs(el, p)).join(' | '))
        ),
      ];
    },
    [selector, props]
  );

const once = (styles) => expect(styles, `同类元素样式不一致：\n  ${styles.join('\n  ')}`).toHaveLength(1);

test.describe('版式一致性', () => {
  test('章节头 / 表头 / 字段标签 / 下拉框：同类元素计算样式完全一致', async ({ appPage: page }) => {
    await visitAllTabs(page);

    await once(await uniqStyles(page, '.section-head', ['display', 'justifyContent', 'alignItems', 'gap', 'flexWrap', 'marginBottom']));
    await once(await uniqStyles(page, '.list-head', ['fontSize', 'fontWeight', 'color']));
    await once(await uniqStyles(page, '.select-field', ['minWidth']));
    await once(await uniqStyles(page, '.muted', ['color']));
    await once(await uniqStyles(page, '.readout-strong', ['fontWeight']));
    await once(await uniqStyles(page, '.ink-accent', ['color']));
    await once(await uniqStyles(page, '.ink-up', ['color']));
    await once(await uniqStyles(page, '.text-value', ['color', 'opacity']));
  });

  test('同一行的表单控件与按钮等高（Tailwind preflight 不得吃掉内边距）', async ({ appPage: page }) => {
    // 回归：CDN 真身会把 preflight 插到页面自有样式之后，其中的
    // `input,select,button,textarea{padding:0}` 会抹掉控件内边距——用户实测搜索框 23px、
    // 下拉框 22px，紧挨着的金色按钮 39px，一行三种高度。现在 Tailwind 在 E2E 里真实加载，
    // 这条规则原样生效；页面靠 `body input` 的特异性赢回来。
    // 量内边距而不是像素高度：字体替身下字形度量天然差 1–2px，拿高度当判据全是噪声。
    const boxes = await page.evaluate(() =>
      ['#expense-search', '#expense-month-filter', '#expense-tag-filter', '#tab-expenses .btn-gold']
        .map((sel) => {
          const el = document.querySelector(sel);
          if (!el) return null;
          const cs = getComputedStyle(el);
          return { sel, pt: cs.paddingTop, pb: cs.paddingBottom, bt: cs.borderTopWidth };
        })
    );
    expect(boxes.every(Boolean), '四个控件都应可见').toBe(true);
    for (const b of boxes) {
      expect(b.pt, `${b.sel} 的上内边距被覆盖了（Tailwind preflight 的 padding:0 抢到了）`).toBe('8px');
      expect(b.pb, `${b.sel} 的下内边距被覆盖了`).toBe('8px');
      expect(b.bt, `${b.sel} 的描边被覆盖了`).toBe('1px');
    }
  });

  test('原生控件的外观由页面接管：无 UA 箭头 / 无 UA spinner / 聚焦不改形', async ({ appPage: page }) => {
    // 三处缺陷同源：把「长什么样」留给了浏览器，而浏览器画的东西不认主题、不认对齐。
    // ① select 的箭头由浏览器画在右侧，页面拿不到它的位置——实测文字距左 18.5px、
    //    箭头距右 4px，左右永远对不齐（用户原话「左右都不对齐」）。
    // ② number 输入的上下箭头是 UA 画的，hover/聚焦才出现，一出现就是灰块，与暖色纸面脱节。
    // ③ 全局 :focus-visible 上写了 border-radius: 4px，聚焦时把控件的 6px 圆角改掉——
    //    焦点一来形状就跳一下，这是最不该有的那种「细节」。
    await visitAllTabs(page);

    const bad = await page.evaluate(() => {
      const out = [];
      // ① select 必须是页面接管的外观：要么关掉原生外观（appearance:none + 自绘箭头），
      //    要么 opt-in base-select（弹层跟主题走，箭头仍自绘、::picker-icon 隐掉）。
      //    两种都算「页面接管」；判据不是写死某个值，否则换实现就得改测试。
      for (const el of document.querySelectorAll('select')) {
        const r = el.getBoundingClientRect();
        if (!r.width) continue;
        const cs = getComputedStyle(el);
        if (cs.appearance !== 'none' && cs.appearance !== 'base-select') {
          out.push(`select#${el.id} 仍是原生外观（${cs.appearance}，箭头由浏览器画）`);
        }
        if (cs.backgroundImage === 'none') out.push(`select#${el.id} 没有自绘箭头`);
      }
      // ② number 输入不能带 UA spinner
      for (const el of document.querySelectorAll('input[type=number]')) {
        if (getComputedStyle(el).appearance !== 'textfield') out.push(`input#${el.id} 仍带原生 spinner`);
      }
      // ③ 聚焦不得改变圆角（对比同一个元素聚焦前后）
      for (const el of document.querySelectorAll('input:not([type=range]):not([type=file]), select')) {
        const r = el.getBoundingClientRect();
        if (!r.width) continue;
        const idle = getComputedStyle(el).borderRadius;
        el.focus();
        const focused = getComputedStyle(el).borderRadius;
        el.blur();
        if (idle !== focused) out.push(`${el.tagName.toLowerCase()}#${el.id} 聚焦时圆角 ${idle} → ${focused}`);
      }
      return out;
    });
    expect(bad, `控件外观仍交给浏览器：\n  ${bad.join('\n  ')}`).toEqual([]);
  });

  test('暗色下自绘箭头仍在（主题覆盖不得用 background 简写吃掉它）', async ({ appPage: page }) => {
    // 实测漏网：`.dark input, .dark select { background: var(--bg-2) }` 这条简写会把
    // background-image 一并重置成 none，暗色下箭头凭空消失——亮色的用例全绿。
    // 判据只看「亮/暗两套都得有箭头」，色值本身由 theme 巡检的变量对应关系把守。
    const arrowOf = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('select')]
          .filter((el) => el.getBoundingClientRect().width)
          .filter((el) => getComputedStyle(el).backgroundImage === 'none')
          .map((el) => `select#${el.id}`)
      );
    expect(await arrowOf(), '亮色下有 select 没有自绘箭头').toEqual([]);
    await page.getByRole('button', { name: '设置' }).click();
    await page.locator('#theme-seg-dark').click();
    await page.keyboard.press('Escape');
    await expect(page.locator('html')).toHaveClass(/dark/);
    expect(await arrowOf(), '暗色下有 select 没有自绘箭头（多半是被 background 简写吃掉了）').toEqual([]);
  });

  test('下拉弹层跟主题走（弹层不是浏览器画的白面板）', async ({ appPage: page }) => {
    // 用户原话：「我看一下现在下拉框的配色，都是纯白色的，和主题一点不符合」。
    // 闭合态早就是 var(--card)，纯白只可能来自**弹层**——那张选项列表由浏览器/系统绘制。
    // 判据从页面自身求值：弹层的底色/描边/圆角必须等于当前主题的变量值，
    // 而不是写死 rgb(255,255,255)。
    // 弹层在 top-layer 里，getComputedStyle 读得到颜色但读不到布局
    // （返回 width:fit-content、top:0），故这里只查色与形，不碰尺寸。
    await visitAllTabs(page);
    await openExpenseTable(page);

    const pickerOf = () =>
      page.evaluate(() => {
        const css = getComputedStyle(document.documentElement);
        const want = (v) => {
          const probe = document.createElement('span');
          document.body.appendChild(probe);
          probe.style.color = v;
          const c = getComputedStyle(probe).color;
          probe.remove();
          return c;
        };
        const out = [];
        const els = [...document.querySelectorAll('select')].filter((el) => el.getBoundingClientRect().width);
        if (!els.length) return ['没有任何可见 select（判据空跑，等于没检）'];
        for (const el of els) {
          const pk = getComputedStyle(el, '::picker(select)');
          if (pk.appearance !== 'base-select') {
            out.push(`select#${el.id} 的弹层仍是系统绘制（appearance=${pk.appearance}）`);
            continue;
          }
          const bg = pk.backgroundColor;
          const wantBg = want(css.getPropertyValue('--card').trim());
          if (bg !== wantBg) out.push(`select#${el.id} 弹层底色 ${bg} ≠ --card ${wantBg}`);
          const bd = pk.borderTopColor;
          const wantBd = want(css.getPropertyValue('--border').trim());
          if (bd !== wantBd) out.push(`select#${el.id} 弹层描边 ${bd} ≠ --border ${wantBd}`);
          if (pk.borderTopWidth === '0px') out.push(`select#${el.id} 弹层没有描边（会糊在纸面上）`);
          if (parseFloat(pk.borderTopLeftRadius) < 4) out.push(`select#${el.id} 弹层圆角 ${pk.borderTopLeftRadius} 太方`);
          if (getComputedStyle(el, '::picker-icon').display !== 'none') {
            out.push(`select#${el.id} 多了一枚 UA 箭头（::picker-icon 未隐）`);
          }
        }
        return out;
      });

    const light = await pickerOf();
    expect(light, `亮色下下拉弹层没跟主题：\n  ${light.join('\n  ')}`).toEqual([]);

    await page.getByRole('button', { name: '设置' }).click();
    await page.locator('#theme-seg-dark').click();
    await page.keyboard.press('Escape');
    await expect(page.locator('html')).toHaveClass(/dark/);
    const dark = await pickerOf();
    expect(dark, `暗色下下拉弹层没跟主题：\n  ${dark.join('\n  ')}`).toEqual([]);
  });

  test('闭合态宽度不随选中项跳动（base-select 的补偿）', async ({ appPage: page }) => {
    // opt-in base-select 之后 select 不再按最长选项取宽，实测同一个下拉换选中项宽度
    // 在 160/186/214 之间跳（原生恒定 231）——表格上方的筛选条会跟着左右抖。
    // field-sizing / min-width:max-content / width:max-content 三种写法实测全无效，
    // 唯一稳的是把固有宽度量一次钉在 --sel-w 上。判据：逐个换选项，宽度必须恒定。
    //
    // **判据必须用长度跨过 min-width 的选项**：`.select-field` 有 min-width:160px，
    // 种子数据里的标签（「微信」「餐饮」）全都短于它，宽度恒为 160px——用它检这条，
    // 把钉宽整段删掉测试也照样绿（实测假绿过）。这里先往存档里塞三个长度相差很大的标签。
    await page.evaluate(() => {
      const tags = ['微信', '通勤交通与打车费报销单据', '水电燃气物业缴费账单追记一笔'];
      state.expenseCategories = [{ id: 'ec-long', name: '长度对照', builtin: false, tags }];
      state.expenses.forEach((e, i) => { e.tags = { 'ec-long': tags[i % tags.length] }; });
      renderAll();
    });
    await visitAllTabs(page);
    await openExpenseTable(page);

    const sel = page.locator('#expense-tag-filter');
    const widths = [];
    const n = await sel.locator('option').count();
    expect(n, '消费标签下拉要有多个选项才有得检').toBeGreaterThan(2);
    for (let i = 0; i < n; i++) {
      await sel.selectOption({ index: i });
      widths.push(await sel.evaluate((el) => Math.round(el.getBoundingClientRect().width)));
    }
    expect(new Set(widths).size, `标签下拉换选中项时宽度在跳：${widths.join(' / ')}`).toBe(1);
    // 也不能窄到把当前选项截断（最长的那个选中后也要放得下）
    const clipped = await sel.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
    expect(clipped, '钉住的宽度把选中项截断了').toBe(false);
    // 且不能只钉在 min-width 上（160px）——那样长标签会被截断，这条用例就白写了
    expect(widths[0], `宽度停在 min-width（${widths[0]}px）：钉宽没生效，长标签会被截断`).toBeGreaterThan(160);
  });

  test('同一行的表单控件等高（select 不得比 input 矮）', async ({ appPage: page }) => {
    // select 的 line-height 是 normal、input 是 21px，同一套 padding 下底边差 1px。
    // 单看各自都「有内边距」，并排才看得出没对齐——故判据是同一行的实测高度。
    await visitAllTabs(page);
    await page.evaluate(() => openAssetModal());
    await expect(page.locator('#asset-modal')).toBeVisible();

    // 只比高度：两列并排，比上边会被无关的横向差干扰；高度差才是 line-height 那条缺陷的判据。
    const rows = await page.evaluate(() =>
      [['#asset-amount', '#asset-currency']].map(([a, b]) => {
        const ra = document.querySelector(a).getBoundingClientRect();
        const rb = document.querySelector(b).getBoundingClientRect();
        return { a, b, ha: ra.height, hb: rb.height };
      })
    );
    for (const r of rows) {
      expect(Math.abs(r.ha - r.hb), `${r.a}(${r.ha}px) 与 ${r.b}(${r.hb}px) 不等高`).toBeLessThanOrEqual(0.5);
    }
  });

  test('表格：每张表的表头与数据行列宽一致（模板不是各写一遍）', async ({ appPage: page }) => {
    await visitAllTabs(page);
    await page.evaluate(() => {
      const snap = (month, amount) => ({
        month, note: '', totalCNY: 0, currencyRates: { ...state.rates },
        assets: state.assets.map((a) => ({ ...a, amount })),
      });
      state.snapshots = [snap('2026-01', 1000), snap('2026-02', 2000)];
      renderHistoryTab();
    });
    await page.locator('#mode-expenses').click();
    await page.locator('#tabs-expenses .tab-btn[data-tab="expense-trend"]').click();
    await page.locator('#expense-trend-list .card').first().click();       // 月度消费明细（cols-expense-month）
    await expect(page.locator('#snapshot-modal')).toBeVisible();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '对比两月' }).click();            // 消费对比（cols-compare）
    await expect(page.locator('#expense-compare-modal')).toBeVisible();
    await page.keyboard.press('Escape');
    await gotoAssets(page);
    await page.locator('#tabs-assets .tab-btn[data-tab="history"]').click();
    await page.getByRole('button', { name: '对比快照' }).click();            // 快照对比（cols-compare）
    await expect(page.locator('#compare-modal')).toBeVisible();

    const tableChecks = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('.list-head')].map((h) => {
          const parent = h.parentElement;
          const row = parent.querySelector('.asset-row:not(.list-head)')
            || (parent.nextElementSibling && parent.nextElementSibling.querySelector('.asset-row:not(.list-head)'));
          const cols = (el) => getComputedStyle(el).gridTemplateColumns;
          return { head: h.textContent.trim().slice(0, 10), same: !!row && cols(h) === cols(row),
            headCols: cols(h), rowCols: row ? cols(row) : '（无数据行）' };
        })
      );
    const checks = await tableChecks();
    await page.keyboard.press('Escape');
    await page.evaluate(() => viewHistorySegment('2026-01', 'cat-type', '活期现金'));
    checks.push(...(await tableChecks()));
    await page.evaluate(() => viewExpenseSegment('2026-02', 'ec-type', '餐饮'));
    checks.push(...(await tableChecks()));

    expect(checks.length).toBeGreaterThanOrEqual(7);
    for (const c of checks) {
      expect(c.same, `「${c.head}」表头与数据行列宽不一致：\n  表头 ${c.headCols}\n  数据行 ${c.rowCols}`).toBe(true);
    }
  });

  test('每张表的相邻单元格都留出真实间距（文本不得彼此贴合）', async ({ appPage: page }) => {
    // 回归：列表页的三张表（资产 / 消费 / 收益）当时**完全没有列间距**，而列宽按 fr 分配时
    // 单元格是紧贴的——「看着有空隙」只是因为内容短。实测：`50,000.00CNY`、`¥50,000.000-0%`，
    // 表头连成「金额货币」「金额 (CNY)预期年化」。巡检当时只比对列宽是否相等，量不到这件事。
    await visitAllTabs(page);
    await gotoAssets(page);
    const gaps = await page.evaluate(() => {
      const out = [];
      for (const head of document.querySelectorAll('.list-head')) {
        if (head.getBoundingClientRect().width === 0) continue;
        const parent = head.parentElement;
        const row = parent.querySelector('.asset-row:not(.list-head)')
          || (parent.nextElementSibling && parent.nextElementSibling.querySelector('.asset-row:not(.list-head)'));
        if (!row) continue;
        const cells = [...row.children].filter((c) => c.textContent.trim());
        for (let i = 1; i < cells.length; i++) {
          const prev = cells[i - 1], cur = cells[i];
          const range = document.createRange();
          const textOf = (el) => {
            const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
            let last = null, n;
            while ((n = walker.nextNode())) if (n.textContent.trim()) last = n;
            return last;
          };
          const firstText = textOf(cells[i]);
          const prevText = textOf(prev);
          if (!firstText || !prevText) continue;
          range.selectNodeContents(prevText.parentElement);
          const prevRight = Math.max(...[...range.getClientRects()].map((r) => r.right));
          range.selectNodeContents(firstText.parentElement);
          const curLeft = Math.min(...[...range.getClientRects()].map((r) => r.left));
          out.push({ head: head.textContent.trim().slice(0, 8), i, gap: Math.round(curLeft - prevRight) });
        }
      }
      return out;
    });
    expect(gaps.length, '应量到若干张表').toBeGreaterThan(0);
    for (const g of gaps) {
      expect(g.gap, `「${g.head}」第 ${g.i} 与上一列的文本间隙只有 ${g.gap}px（贴在一起了）`).toBeGreaterThanOrEqual(10);
    }
  });

  test('收益测算表：六列数字全部右对齐（与其它表同一套账本对齐）', async ({ appPage: page }) => {
    await gotoAssets(page, 'income');
    await page.evaluate(() => renderIncomeTab());
    const cols = await page.evaluate(() => {
      const head = document.querySelector('#income-rows .list-head');
      const row = document.querySelector('#income-rows .asset-row:not(.list-head)');
      const out = [];
      for (let i = 1; i < row.children.length; i++) {
        out.push({
          i,
          head: head.children[i].textContent.trim().slice(0, 6),
          align: getComputedStyle(row.children[i]).textAlign,
          headAlign: getComputedStyle(head.children[i]).textAlign,
          tabular: getComputedStyle(row.children[i]).fontVariantNumeric,
        });
      }
      return out;
    });
    expect(cols.length).toBeGreaterThanOrEqual(6);
    for (const c of cols) {
      expect(c.align, `第 ${c.i} 列「${c.head}」必须右对齐`).toBe('right');
      expect(c.headAlign, `第 ${c.i} 列表头「${c.head}」也要右对齐`).toBe('right');
      expect(c.tabular, `第 ${c.i} 列「${c.head}」必须等宽数字`).toContain('tabular-nums');
    }
  });

  test('分布图与构成清单的间距不得过大（图纸留白 + gap 都要算）', async ({ appPage: page }) => {
    // 用户实测：左边的旭日图和右边的标签「离得也太远了」。
    // 视觉间隙 = 图纸内的留白（ECharts 圆外）+ grid gap。前者由 aspect-ratio 与
    // ECharts 的 radius 决定，这里量的是**真实像素**：清单左缘 − 圆的右缘。
    await gotoAssets(page, 'chart');
    await expect(page.locator('#chart-legend .chart-legend-row').first()).toBeVisible();
    const gapPx = await page.evaluate(() => {
      const canvas = document.querySelector('#sunburst-chart');
      const legend = document.getElementById('chart-legend');
      if (!canvas || !legend) return null;
      const c = canvas.getBoundingClientRect();
      const l = legend.getBoundingClientRect();
      return Math.round(l.left - c.right);
    });
    expect(gapPx).not.toBeNull();
    expect(gapPx, `图纸右缘到清单左缘的实际间隙 ${gapPx}px 过大`).toBeLessThanOrEqual(72);
  });

  test('图纸与构成清单这一组在卡片里居中（不许只在右边空出一大片）', async ({ appPage: page }) => {
    await gotoAssets(page, 'chart');
    await expect(page.locator('#chart-legend .chart-legend-row').first()).toBeVisible();
    const gaps = await page.evaluate(() => {
      const card = document.querySelector('#tab-chart .card');
      const canvas = document.querySelector('#sunburst-chart');
      const legend = document.getElementById('chart-legend');
      const cs = getComputedStyle(card);
      const c = card.getBoundingClientRect();
      const cr = canvas.getBoundingClientRect();
      const l = legend.getBoundingClientRect();
      const innerLeft = c.left + parseFloat(cs.paddingLeft);
      const innerRight = c.right - parseFloat(cs.paddingRight);
      return { before: Math.round(cr.left - innerLeft), after: Math.round(innerRight - l.right) };
    });
    expect(
      Math.abs(gaps.before - gaps.after),
      `图纸前留白 ${gaps.before}px vs 清单后留白 ${gaps.after}px：整组没居中`
    ).toBeLessThanOrEqual(24);
  });

  test('构成清单的名称与金额必须贴近（名称格不得被 1fr 撑出大片空白）', async ({ appPage: page }) => {
    // 用户实测：清单列吃满剩余宽度，名称格被 1fr 撑到 454px 而文字只有 45px——
    // 「微信」与「¥42.00」之间隔着 400px 空白，没法一眼把标签名和占比对上。
    // 判据：**名称格宽度不得越过其文字宽度的 2.5 倍**（ellipsis 仍要工作，
    // 所以列不能是 max-content——但空白不得大到把两段信息拆散）。
    // 图纸列同步加大（440 → 520），右列吃满的空间自然变小。
    await gotoAssets(page, 'chart');
    await expect(page.locator('#chart-legend .chart-legend-row').first()).toBeVisible();
    const bad = await page.evaluate(() => {
      const out = [];
      for (const [chartId, legendId] of [['sunburst-chart', 'chart-legend'], ['expense-sunburst-chart', 'expense-chart-legend']]) {
        const rows = document.querySelectorAll(`#${legendId} .chart-legend-row`);
        if (!rows.length) continue;
        for (const row of rows) {
          const name = row.querySelector('.chart-legend-name');
          if (!name) continue;
          const range = document.createRange();
          range.selectNodeContents(name);
          const textW = range.getBoundingClientRect().width;
          const cellW = name.getBoundingClientRect().width;
          if (textW > 8 && cellW > textW * 2.5) {
            out.push(`#${legendId}「${name.textContent.trim().slice(0, 8)}」格宽 ${Math.round(cellW)}px 文字 ${Math.round(textW)}px`);
          }
        }
      }
      return out;
    });
    expect(bad, '名称格与文字之间的大片空白会把「名称—金额—占比」拆散：\n' + bad.join('\n')).toEqual([]);
  });

  test('构成清单：超长名称不得把旭日图挤左（下钻时图的位置与宽度不随图例变长）', async ({ appPage: page }) => {
    // 用户原话：「选中其中一个会下钻…如果此时图例的中文名非常长，那么会让左边的图整体向左移动」。
    // 根因是 .chart-split 的右栏用了 max-content：列宽由最长名字决定，而
    // justify-content:center 把整组重新居中 → 图被挤左（实测 153.9px）。
    // 判据量「同一张图在短名维度 vs 长名维度的位置与宽度」——两者必须一致。
    const LONG = '这是一个非常非常长的中文标签名称用来撑开右边图例把左边图整体挤左还有很多字';
    await page.evaluate((longName) => {
      const cat = state.categories.find((c) => c.name === '资产类型') || state.categories.find((c) => !c.builtin);
      const oldTag = cat.tags[0];
      cat.tags[0] = longName;
      state.assets.forEach((a) => { if (a.tags[cat.id] === oldTag) a.tags[cat.id] = longName; });
      saveState();
      renderAll();
    }, LONG);
    await page.evaluate(() => { switchMode('assets'); switchTab('chart'); });
    await expect(page.locator('#tab-chart .chart-legend-row').first()).toBeVisible();

    const canvasBox = () => page.evaluate(() => {
      const c = document.querySelector('#tab-chart .chart-split .chart-canvas');
      const r = c.getBoundingClientRect();
      return { x: +r.x.toFixed(1), w: +r.width.toFixed(1) };
    });
    const setDim = (val) => page.evaluate((v) => {
      const sel = document.getElementById('chart-category-select');
      sel.value = v;
      sel.dispatchEvent(new Event('change'));
    }, val);

    await setDim('currency');
    await expect(page.locator('#chart-legend .chart-legend-name').first()).toHaveText('CNY');
    const short = await canvasBox();
    await page.evaluate(() => {
      const cat = state.categories.find((c) => c.name === '资产类型');
      const sel = document.getElementById('chart-category-select');
      sel.value = cat.id;
      sel.dispatchEvent(new Event('change'));
    });
    await expect(page.locator('#chart-legend .chart-legend-name').first()).not.toHaveText('CNY');
    const long = await canvasBox();

    expect(long.w, '图的宽度不得随图例变长而变').toBe(short.w);
    expect(
      Math.abs(long.x - short.x),
      `超长图例名把图挪了 ${(long.x - short.x).toFixed(1)}px（短名 x=${short.x}，长名 x=${long.x}）`
    ).toBeLessThanOrEqual(1);
  });

  test('弹窗里的长标签名不得溢出弹窗右缘（压测 / 读数卡）', async ({ appPage: page }) => {
    const LONG = '这是一个非常非常长的中文标签名称用来测试会不会撑破弹窗右边缘还有很多字';
    await page.evaluate((long) => {
      state.categories.forEach((c) => { if (!c.builtin) c.tags = c.tags.map(() => long); });
      saveState();
      renderAll();
    }, LONG);

    for (const [id, openFn] of [['stress-modal', 'openStressModal'], ['runway-modal', 'openRunwayModal']]) {
      await page.evaluate((fn) => window[fn](), openFn);
      await expect(page.locator('#' + id)).toBeVisible();
      const bad = await page.evaluate((mid) => {
        const content = document.getElementById(mid);
        const cs = getComputedStyle(content);
        const cr = content.getBoundingClientRect();
        const innerRight = cr.right - parseFloat(cs.paddingRight);
        const out = [];
        for (const el of content.querySelectorAll('*')) {
          const r = el.getBoundingClientRect();
          if (r.width === 0) continue;
          // 便条容器与 ? 气泡是「弹窗的延伸」：它们 fixed 挂在视口上（原生弹窗里必须留在弹窗
          // 内部才看得见），右缘当然不在弹窗的纸里。这里问的是「在流里内容会不会撑破纸」。
          if (el.closest('#toast-area, .tip-bubble')) continue;
          if (r.right > innerRight + 2) {
            out.push({ el: el.tagName.toLowerCase() + '.' + String(el.className).split(' ')[0], over: Math.round(r.right - innerRight) });
          }
        }
        return out;
      }, id);
      expect(bad, `#${id} 里有元素溢出弹窗右内边距：${JSON.stringify(bad.slice(0, 6))}`).toEqual([]);
      await page.evaluate((mid) => closeModal(mid), id);
    }
  });

  test('所有表格：数值列一律右对齐，表头同步（含弹窗里的表）', async ({ appPage: page }) => {
    // 用户实测两轮才说清：「消费记录」页的表格有的列左对齐、有的右对齐。
    // 上一版巡检只扫了主列表（#assets-list / #income-rows），**把所有弹窗里的表都漏了**
    // ——「月度消费明细」「快照详情」「构成明细」这些表的金额格根本没挂 num，
    // 左边缘对齐、右边缘参差。故判据改为**遍历页面上所有 .asset-row 表**（含弹窗），
    // 不写死选择器清单——以后新增的表自动被覆盖。
    const scan = () => page.evaluate(() => {
      const out = [];
      const tables = new Set();
      for (const row of document.querySelectorAll('.asset-row')) {
        const t = row.parentElement;
        if (t) tables.add(t);
      }
      for (const table of tables) {
        const head = table.querySelector('.list-head');
        const rows = [...table.querySelectorAll('.asset-row')].filter((r) => !r.classList.contains('list-head'));
        if (!head || !rows.length) continue;
        for (let i = 0; i < rows[0].children.length; i++) {
          const cell = rows[0].children[i];
          const text = (cell.textContent || '').trim();
          if (!text) continue;
          // 「像数值」：以数字（或货币符号+数字）开头，且数字占绝对主体。
          // 不能写成「整格不含中文」——`0-0% · 现金 100%` 含「现金」二字会被漏掉；
          // 也不能只看「含数字」——备注里的「买 2 件」会被误判成数值列。
          // 日期不是「数值」：`2026-02-03` 以数字开头、数字占比也高，但它是最长且定长的
          // 标识文本，左对齐才对（右对齐的日期列看起来像被推出去）。故先排除日期形状。
          if (/^\d{4}-\d{2}-\d{2}$/.test(text)) continue;
          const stripped = text.replace(/[\s,]/g, '');
          const digits = (stripped.match(/\d/g) || []).length;
          const numeric = /^[¥$]?\s*-?\d/.test(text) && digits / Math.max(stripped.length, 1) >= 0.25;
          if (!numeric) continue;
          const hc = head.children[i];
          out.push({
            table: (table.id || table.className).slice(0, 24),
            col: i,
            head: hc ? hc.textContent.replace(/[▲▼]/g, '').trim().slice(0, 8) : '',
            text: text.slice(0, 22),
            align: getComputedStyle(cell).textAlign,
            headAlign: hc ? getComputedStyle(hc).textAlign : null,
          });
        }
      }
      return out;
    });

    const problems = [];
    const collect = async (rows) => {
      for (const c of rows) {
        if (c.align !== 'right') problems.push(`${c.table} 第${c.col}列「${c.head}」数据「${c.text}」是 ${c.align}`);
        if (c.headAlign !== 'right') problems.push(`${c.table} 第${c.col}列「${c.head}」表头是 ${c.headAlign}`);
      }
    };

    await gotoAssets(page, 'assets');
    await collect(await scan());
    await gotoAssets(page, 'income');
    await page.evaluate(() => renderIncomeTab());
    await collect(await scan());
    await page.locator('#mode-expenses').click();
    await expect(page.locator('#tab-expenses')).toBeVisible();
    await collect(await scan());

    await page.locator('#tabs-expenses .tab-btn[data-tab="expense-trend"]').click();
    await expect(page.locator('#expense-trend-list .row-hit').first()).toBeVisible();
    await page.locator('#expense-trend-list .row-hit').first().click();
    await expect(page.locator('#snapshot-modal')).toBeVisible();
    await collect(await scan());
    await page.keyboard.press('Escape');
    await expect(page.locator('#snapshot-modal')).toBeHidden();

    await page.evaluate(() => viewExpenseSegment('2026-02', 'ec-type', '餐饮'));
    await expect(page.locator('#snapshot-modal')).toBeVisible();
    await collect(await scan());
    await page.keyboard.press('Escape');

    await page.evaluate(() => openExpenseCompareModal());
    await expect(page.locator('#expense-compare-modal')).toBeVisible();
    await collect(await scan());
    await page.keyboard.press('Escape');

    await gotoAssets(page, 'history');
    await page.evaluate(() => {
      state.snapshots = ['2026-01', '2026-02'].map((month, i) => ({
        month, note: '', totalCNY: 0, currencyRates: { ...state.rates },
        assets: state.assets.map((a) => ({ ...a, amount: a.amount * (i + 1) })),
        updatedAt: '2026-02-01T00:00:00.000Z',
      }));
      renderHistoryTab();
    });
    await page.evaluate(() => viewSnapshot('2026-02'));
    await expect(page.locator('#snapshot-modal')).toBeVisible();
    await collect(await scan());
    await page.keyboard.press('Escape');

    await page.evaluate(() => openCompareModal());
    await expect(page.locator('#compare-modal')).toBeVisible();
    await collect(await scan());
    await page.keyboard.press('Escape');

    expect(problems, '表格里的数字必须右对齐（眼睛顺着右边缘扫，左对齐的柱子会打断这条线）：\n' + problems.join('\n')).toEqual([]);
  });

  test('列表行：标签列不得折行（折行会让整行高度跳变、左右两侧错开半行）', async ({ appPage: page }) => {
    // 回归：给宽表加列间距后，标签列被挤窄、两枚 pill 换行，整行高度从 19px 跳到 52px；
    // 紧跟着的下一行只有 19px，「编辑/删除」与「名称」就错开了半行。
    // 判据取「标签列高度 ≤ 一行 pill 的高度」：它比「所有行等高」稳（行内边距本就不一致），
    // 又正好指向这次要守的那件事。
    await gotoAssets(page);
    const m = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('#assets-rows .asset-row')];
      return rows.map((row) => {
        const cell = row.children[6];
        const pills = [...cell.children];
        const oneLine = pills.length ? Math.round(Math.max(...pills.map((p) => p.getBoundingClientRect().height))) : 0;
        return { cellH: Math.round(cell.getBoundingClientRect().height), oneLine, pills: pills.length };
      });
    });
    expect(m.length).toBeGreaterThan(1);
    for (const [i, r] of m.entries()) {
      expect(r.cellH, `第 ${i + 1} 行标签列高 ${r.cellH}px，超过单行 pill 的 ${r.oneLine}px（折行了）`)
        .toBeLessThanOrEqual(r.oneLine + 2);
    }
  });

  test('行内操作按钮不越出自己那一列（每张表都查，窄列里换行，不许向左压住标签）', async ({ appPage: page }) => {
    // 回归：操作列定宽，而英文的 Edit / Duplicate / Delete 比中文宽一倍。
    // 只靠 flex + justify-end 会把溢出推到左边，最后一枚标签被压住半截。
    // 故把操作列压到 60px 强制溢出，判据从页面自身求值：所有 .row-actions 的按钮都得落在自己的组里。
    await openExpenseTable(page);
    // 当天记录那张表平时收着：不点开它，巡检就只覆盖明细一张（旧版正是如此）。
    const today = await page.evaluate(() => {
      const d = date.getLocalDateStr();
      state.expenses = [{ id: 'sweep-1', date: d, amount: 12, note: '当天', tags: {} }];
      saveState();
      renderAll();
      return d;
    });
    await page.locator(`#month-grid .mg-cell[data-date="${today}"]`).click();
    await expect(page.locator('#expenses-rows .row-actions').first()).toBeVisible();
    await expect(page.locator('#day-panel .row-actions')).toHaveCount(1);
    await page.addStyleTag({ content: '.cols-expenses{grid-template-columns:96px 108px minmax(0,1fr) minmax(0,1.6fr) 60px !important}.cols-day{grid-template-columns:108px minmax(0,1fr) minmax(0,1.8fr) 60px !important}' });
    const { bad, scanned } = await page.evaluate(() => {
      const out = [];
      let n = 0;
      for (const group of document.querySelectorAll('.row-actions')) {
        const box = group.getBoundingClientRect();
        for (const btn of group.querySelectorAll('button')) {
          const b = btn.getBoundingClientRect();
          if (!b.width) continue;
          n++;
          if (b.left < box.left - 1 || b.right > box.right + 1) {
            out.push(`${(btn.textContent || '').trim()} 越界：${Math.round(b.left)}..${Math.round(b.right)} vs 列 ${Math.round(box.left)}..${Math.round(box.right)}`);
          }
        }
      }
      return { bad: out, scanned: n };
    });
    expect(scanned, '两张表的操作按钮都得被量到，否则巡检是空的').toBeGreaterThanOrEqual(4);
    expect(bad, '操作按钮跑到自己的列外面：' + bad.join(' | ')).toEqual([]);
  });

  test('弹窗里的构成明细表：相邻单元格之间留出列间距（日期不贴金额）', async ({ appPage: page }) => {
    await visitAllTabs(page);
    // 资产侧金额拉长（×100）才能复现「金额与货币码贴在一起」——列宽按 fr 分配，
    // 内容一长就没有留白，这正是回归的场景
    await page.evaluate(() => {
      state.snapshots = [{
        month: '2026-01', note: '', totalCNY: 0, currencyRates: { ...state.rates },
        assets: state.assets.map((a) => ({ ...a, amount: a.amount * 100 })),
      }];
    });
    const textGaps = () =>
      page.evaluate(() => {
        const range = document.createRange();
        const rect = (el) => { range.selectNodeContents(el); return range.getBoundingClientRect(); };
        return [...document.querySelectorAll('#snapshot-detail-content .asset-row:not(.list-head)')].map((row) => {
          const rects = [...row.children].map(rect);
          return rects.slice(1).map((r, i) => r.left - rects[i].right);
        });
      });

    await page.locator('#mode-expenses').click();
    await page.locator('#tabs-expenses .tab-btn[data-tab="expense-trend"]').click();
    await page.evaluate(() => viewExpenseSegment('2026-02', 'ec-type', '餐饮'));
    const segment = await textGaps();
    await page.keyboard.press('Escape');
    await page.evaluate(() => viewExpenseMonth('2026-02'));
    const month = await textGaps();
    await page.keyboard.press('Escape');
    await gotoAssets(page);
    await page.evaluate(() => viewHistorySegment('2026-01', 'cat-type', '活期现金'));
    const history = await textGaps();
    await page.keyboard.press('Escape');
    // 快照详情曾是唯一没挂列宽模板的弹窗表：每列按内容自适应，金额与货币码贴在一起
    await page.evaluate(() => viewSnapshot('2026-01'));
    const snapshot = await textGaps();

    for (const [name, rows] of [['消费构成明细', segment], ['月度消费明细', month], ['资产构成明细', history], ['快照详情', snapshot]]) {
      expect(rows.length, `${name}：没有数据行，用例并未覆盖到`).toBeGreaterThan(0);
      for (const row of rows) {
        for (const gap of row) {
          expect(gap, `${name}：相邻单元格贴在一起（只剩 ${gap.toFixed(1)}px）`).toBeGreaterThanOrEqual(15);
        }
      }
    }
    // 日期栏定宽：日期串与列宽同量级，间距必须明显大于列间距本身，否则仍是「读成一串」
    for (const [name, rows] of [['消费构成明细', segment], ['月度消费明细', month]]) {
      for (const row of rows) {
        expect(row[0], `${name}：日期紧贴金额（只剩 ${row[0].toFixed(1)}px）`).toBeGreaterThanOrEqual(24);
      }
    }
  });

  test('按钮档位：同一档位内 padding/字号一致；主按钮不再各自内联', async ({ appPage: page }) => {
    await visitAllTabs(page);
    await once(await uniqStyles(page, '.btn-sm', ['padding', 'fontSize']));
    await once(await uniqStyles(page, '.btn-xs', ['padding', 'fontSize']));
  });

  test('弹窗页脚与字段标签：同类弹窗结构一致', async ({ appPage: page }) => {
    await page.locator('#mode-expenses').click();
    await page.locator('#tabs-expenses .tab-btn[data-tab="expense-trend"]').click();
    await page.locator('#expense-expectation-btn').click();
    await expect(page.locator('#expectation-modal')).toBeVisible();
    const plain = await uniqStyles(page, '.modal-footer:not(.between)', ['display', 'justifyContent', 'gap', 'marginTop']);
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: '设置' }).click();
    await expect(page.locator('#settings-modal')).toBeVisible();
    const between = await uniqStyles(page, '.modal-footer.between', ['display', 'justifyContent', 'gap', 'marginTop']);
    await page.keyboard.press('Escape');

    await once(plain);
    await once(between);
    // 两端对齐只改横向分布，垂直节奏（gap/margin-top）必须与普通页脚同源
    expect(between[0].split('|').slice(2).join('|')).toBe(plain[0].split('|').slice(2).join('|'));
  });

  test('弹窗正文（表单）字段标签一致：字号/字重/颜色/块级', async ({ appPage: page }) => {
    await gotoAssets(page);
    await page.locator('#tabs-assets .tab-btn[data-tab="assets"]').click();
    await page.locator('#tab-assets button:has-text("登记资产")').click();
    await expect(page.locator('#asset-modal')).toBeVisible();
    await once(await uniqStyles(page, '#asset-modal .field-label:not(.tight)', ['display', 'fontSize', 'fontWeight', 'color', 'marginBottom']));
    await once(await uniqStyles(page, '#asset-modal .field-label.tight', ['display', 'fontSize', 'fontWeight', 'color', 'marginBottom']));
    // 两种排法除了下间距外必须完全同源
    const plain = await uniqStyles(page, '#asset-modal .field-label:not(.tight)', ['display', 'fontSize', 'fontWeight', 'color']);
    const tight = await uniqStyles(page, '#asset-modal .field-label.tight', ['display', 'fontSize', 'fontWeight', 'color']);
    expect(tight[0]).toBe(plain[0]);
  });
});

/*
 * 可读性巡检：文字对比度达 AA。
 * --------------------------------------------------------------------------
 * 用户抱怨「有点看不清」不能只靠人眼——这里把每个可见文字的实际前景/背景算出来比对。
 * 背景取「最近的非透明祖先背景色」并逐层叠加（元素自身可能半透明，祖先也可能）；
 * 渐变底（只剩 .btn-gold）无法还原真实背景色，跳过。
 *
 * 跳过是有代价的：页头曾用**内联** linear-gradient 做背景，于是页头里每一个元素
 * （标题、设置、模式按钮）都被判定为「在渐变上」而默默豁免——最显眼的几行字反而不在
 * 巡检范围内。故页头背景收回 CSS 变量类（.app-header），不再用渐变。
 * 巡检自查：若某次改动让被跳过的元素骤增，下面的「未覆盖到的元素数」会报出来。
 * KNOWN_DIMMED 是「有意淡出」的白名单：未设利率的收益行、日期选择器里的非本月日期——
 * 它们是状态提示而非待读内容，与主题巡检的 KNOWN_HARDCODED 同性质，只减不增。
 */
/*
 * 表单字段的可访问名巡检。
 * --------------------------------------------------------------------------
 * 缺陷：全站 18 处 `<label class="field-label">资产名称</label>` 与它的
 * `<input id="asset-name">` 只是**视觉相邻**——label 既没有 `for` 也不包裹 input，
 * 程序上毫无关联。真实浏览器实测可访问名：
 *
 *     asset-name     => textbox "如：招商银行活期"   ← 念的是 **placeholder**！
 *     asset-rate-min => spinbutton "最低"           ← 念的是 placeholder
 *     asset-currency => combobox（**没有名字**）
 *
 * 即读屏器念出的是「如：招商银行活期，编辑框」而不是「资产名称，编辑框」——用户
 * 听不到这个框是干什么的。且 placeholder 是**示例**（“如：…”），当作名字念更糟。
 *
 * 判据从页面自身求值（不写死字段清单）：凡可见的 input/select/textarea，
 * 其可访问名不得为空，也不得恰好等于 placeholder（那就等于用示例当名字）。
 */
test.describe('可访问性：表单字段必须有真正的名字（不是 placeholder）', () => {
  const opens = [
    ['资产弹窗', (page) => page.evaluate(() => openAssetModal()), '#asset-modal'],
    ['分类弹窗', (page) => page.evaluate(() => openCategoryModal('asset')), '#category-modal'],
    ['消费弹窗', (page) => page.evaluate(() => openExpenseModal()), '#expense-modal'],
    ['消费分类弹窗', (page) => page.evaluate(() => openCategoryModal('expense')), '#expense-category-modal'],
    ['读指标签弹窗', (page) => page.evaluate(() => openRunwayModal()), '#runway-modal'],
  ];

  test('每个可见表单控件都有可访问名，且不得拿 placeholder 当名字', async ({ appPage: page }) => {
    await gotoAssets(page, 'assets');
    const bad = [];
    for (const [label, open, modalSel] of opens) {
      await open(page);
      await expect(page.locator(modalSel)).toBeVisible(); // 开弹窗是同步的：可见性断言到位（不 sleep）
      const found = await page.evaluate(() => {
        const out = [];
        const visibles = [...document.querySelectorAll('.modal-overlay')]
          .filter((m) => m.style.display !== 'none');
        for (const modal of visibles) {
          for (const el of modal.querySelectorAll('input, select, textarea')) {
            if (el.type === 'hidden' || el.offsetParent === null) continue;
            let name = '';
            if (el.getAttribute('aria-label')) name = el.getAttribute('aria-label');
            else if (el.getAttribute('aria-labelledby')) {
              const l = document.getElementById(el.getAttribute('aria-labelledby'));
              name = l ? l.textContent.trim() : '';
            } else if (el.labels && el.labels.length) {
              name = [...el.labels].map((l) => l.textContent.trim()).join(' ').trim();
            }
            out.push({
              id: el.id || el.name || el.tagName,
              name,
              ph: el.getAttribute('placeholder') || '',
              fromLabel: !!(el.labels && el.labels.length) || !!el.getAttribute('aria-labelledby'),
            });
          }
        }
        return out;
      });
      for (const f of found) {
        if (!f.name) bad.push(`${label} · #${f.id}: 完全没有可访问名`);
        else if (f.ph && f.name === f.ph && !f.fromLabel) bad.push(`${label} · #${f.id}: 名字就是 placeholder「${f.ph}」`);
      }
      await page.keyboard.press('Escape');
      await expect(page.locator(modalSel)).toBeHidden();
    }
    expect(bad, '字段的可访问名必须说明这个框是干什么的：\n' + bad.join('\n')).toEqual([]);
  });
});

test.describe('可访问性：每个弹窗都要有名字（原生 dialog 的语义）', () => {
  test('全站 dialog 的可访问名来自可见标题（aria-labelledby → 真标题元素）', async ({ appPage: page }) => {
    await gotoAssets(page, 'assets');
    const dialogs = await page.evaluate(() =>
      [...document.querySelectorAll('dialog.modal-overlay')].map((d) => ({
        id: d.id,
        labelledby: d.getAttribute('aria-labelledby') || '',
        label: d.getAttribute('aria-label') || '',
        closedby: d.getAttribute('closedby') || '',
      })));
    expect(dialogs.length).toBeGreaterThan(10);
    const bad = [];
    for (const d of dialogs) {
      if (d.closedby !== 'any') bad.push('#' + d.id + ': closedby=' + JSON.stringify(d.closedby) + '（本项目是「点遮罩空白可关」）');
      if (d.labelledby) {
        const ok = await page.evaluate((id) => {
          const dlg = document.getElementById(id);
          const t = document.getElementById(dlg.getAttribute('aria-labelledby'));
          return !!t && t.closest('dialog.modal-overlay') === dlg && (t.textContent || '').trim().length > 0;
        }, d.id);
        if (!ok) bad.push('#' + d.id + ': aria-labelledby 指向的元素不存在、不在本弹窗内或没有文字');
      } else if (!d.label) {
        bad.push('#' + d.id + ': 既无 aria-labelledby 也无 aria-label');
      }
    }
    expect(bad, '弹窗必须有可访问名（否则读屏器只说「对话框」）：' + bad.join(' / ')).toEqual([]);

    await page.getByRole('button', { name: '设置' }).click();
    await expect(page.locator('#settings-modal')).toBeVisible();
    expect(await page.locator('#settings-modal').ariaSnapshot()).toContain('dialog "设置"');
    await page.keyboard.press('Escape');
  });
});

test.describe('可读性：文字对比度达 AA（亮/暗两套）', () => {
  const KNOWN_DIMMED = '.asset-row.is-unrated, .flatpickr-day.prevMonthDay, .flatpickr-day.nextMonthDay';

  const scan = (page, dimmed) =>
    page.evaluate((dimmedSel) => {
      const parse = (c) => {
        const m = (c || '').match(/rgba?\(([^)]+)\)/);
        if (!m) return null;
        const p = m[1].split(',').map(Number);
        return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
      };
      const hex = (c) => '#' + [c.r, c.g, c.b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
      const over = (f, b) => ({ r: f.r * f.a + b.r * (1 - f.a), g: f.g * f.a + b.g * (1 - f.a), b: f.b * f.a + b.b * (1 - f.a), a: 1 });
      const lum = (c) => {
        const s = hex(c).slice(1);
        const v = [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16) / 255)
          .map((x) => (x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4)));
        return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
      };
      const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
      const hasGradient = (el) => {
        for (let n = el; n; n = n.parentElement) {
          const bi = getComputedStyle(n).backgroundImage;
          if (bi && bi !== 'none') return true;
        }
        return false;
      };
      // 渐变底上无法还原真实背景色（无法取到渐变上的实际取色点），只能跳过；
      // 但「跳过了多少」必须可见，否则整块区域会静默地离开巡检范围
      let skipped = 0;
      const bgOf = (el) => {
        let acc = null;
        for (let n = el; n && n !== document.documentElement; n = n.parentElement) {
          const c = parse(getComputedStyle(n).backgroundColor);
          if (!c || c.a === 0) continue;
          acc = acc ? over(acc, c) : c;
          if (acc.a >= 0.999) return acc;
        }
        return acc || { r: 255, g: 255, b: 255, a: 1 };
      };
      const opOf = (el) => { let op = 1; for (let n = el; n && n !== document.documentElement; n = n.parentElement) op *= +getComputedStyle(n).opacity; return op; };

      const bad = [];
      document.querySelectorAll('*').forEach((el) => {
        const text = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join('').trim();
        if (!text) return;
        if (el.closest(dimmedSel) || el.closest('[aria-hidden="true"]')) return;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity === 0) return;
        const rect = el.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const fg = parse(cs.color);
        if (!fg) return;
        if (hasGradient(el)) { skipped++; return; }
        const bg = bgOf(el);
        const eff = over({ ...fg, a: fg.a * opOf(el) }, bg);
        const fs = parseFloat(cs.fontSize);
        const large = fs >= 24 || (fs >= 18.66 && +cs.fontWeight >= 700);
        const need = large ? 3 : 4.5;
        const got = ratio(eff, bg);
        if (got < need) {
          bad.push(`${got.toFixed(2)}<${need} ${fs}px w${cs.fontWeight} ${el.tagName.toLowerCase()}.${String(el.className).trim().split(/\s+/).slice(0, 2).join('.')} ${hex(fg)}@${opOf(el).toFixed(2)} on ${hex(bg)} 「${text.slice(0, 12)}」`);
        }
      });
      return { bad, skipped };
    }, dimmed);

  test('亮色与暗色下都无低对比文字', async ({ appPage: page }) => {
    await visitAllTabs(page);
    const light = await scan(page, KNOWN_DIMMED);
    await page.getByRole('button', { name: '设置' }).click();
    await page.locator('#theme-seg-dark').click();
    await page.keyboard.press('Escape');
    await expect(page.locator('html')).toHaveClass(/dark/);
    const dark = await scan(page, KNOWN_DIMMED);
    expect(light.bad, `亮色下这些文字对比度不足 AA：\n  ${light.bad.join('\n  ')}`).toEqual([]);
    expect(dark.bad, `暗色下这些文字对比度不足 AA：\n  ${dark.bad.join('\n  ')}`).toEqual([]);
  });

  test('渐变底豁免不得吞掉整块区域（页头曾在巡检范围外）', async ({ appPage: page }) => {
    await visitAllTabs(page);
    const { skipped } = await scan(page, KNOWN_DIMMED);
    // 实测：页头收回 CSS 后，全站只剩 .btn-gold 一块渐变底，只包着按钮自身的文字。
    // 若哪天又有一整块区域被渐变包住（页头曾如此），数字会立刻蹿上去。
    expect(skipped, '被渐变底豁免的文字元素过多，是否又有一整块区域退出了巡检？').toBeLessThanOrEqual(3);
  });
});

/*
 * 档位一致性：文字只两档字号 + 三档字重，同档元素在真实浏览器里算出来必须一模一样。
 * 漏挂档位类（或挂了又被别的规则覆盖）会在这里现形——单测只能看 HTML 文本。
 */
/*
 * 设置弹窗在窄屏上的折叠形态。
 * --------------------------------------------------------------------------
 * 用户实测（窄窗口）：每行「标题 / 说明 / 控件」全挤成一条左栏，按钮还几乎贴住下面的发丝线，
 * 看起来像布局坏了。规则其实一直存在（`.setting-row` 允许换行），坏的是换行之后的样子：
 * 控件跑到左边就失去了「控件列」的语义，发丝线又只靠 `<hr>` 的默认 0.5em 撑开。
 * 判据从页面自身求值（不写死像素）：控件右边缘与行右边缘对齐、控件在说明文字下方不重叠、
 * 分隔线上下各留出可见呼吸。
 */
test.describe('版式一致性：窄屏设置行折叠后仍是「标签列 / 控件列」', () => {
  test('控件换行后贴右边缘、与说明不重叠，分隔线上下留白', async ({ appPage: page }) => {
    await page.setViewportSize({ width: 420, height: 900 });
    await page.locator('header button[onclick="showSettings()"]').click();
    await expect(page.locator('#settings-modal')).toBeVisible();

    const report = await page.evaluate(() => {
      const bad = [];
      for (const row of document.querySelectorAll('#settings-modal .setting-row')) {
        const ctl = row.querySelector('.seg-control, .setting-actions');
        if (!ctl) continue;
        const info = row.querySelector('.setting-info');
        const r = row.getBoundingClientRect();
        const c = ctl.getBoundingClientRect();
        const i = info.getBoundingClientRect();
        if (Math.abs(c.right - r.right) > 1) bad.push(`${row.querySelector('.setting-label')?.textContent}: 控件右边缘 ${Math.round(c.right)} ≠ 行右缘 ${Math.round(r.right)}`);
        if (c.top < i.bottom - 1 && c.left < i.right - 1) bad.push(`${row.querySelector('.setting-label')?.textContent}: 控件压住了说明文字`);
      }
      const hr = getComputedStyle(document.querySelector('#settings-modal hr'));
      return { bad, mt: parseFloat(hr.marginTop), mb: parseFloat(hr.marginBottom) };
    });

    expect(report.bad, '窄屏设置行折叠后应右对齐且不重叠').toEqual([]);
    expect(report.mt, '分隔线上方要有可见留白（默认 0.5em 会让按钮贴线）').toBeGreaterThanOrEqual(12);
    expect(report.mb, '分隔线下方同理').toBeGreaterThanOrEqual(12);
  });
});

test.describe('版式一致性：排版档位在真实浏览器里唯一', () => {
  test('同档元素字号/字重唯一', async ({ appPage: page }) => {
    await visitAllTabs(page);
    await once(await uniqStyles(page, '.t-body', ['fontSize']));
    await once(await uniqStyles(page, '.t-micro', ['fontSize']));
    await once(await uniqStyles(page, '.t-medium', ['fontWeight']));
    await once(await uniqStyles(page, '.t-bold', ['fontWeight']));
    // 行内强调（strong/b）只在弹窗正文里出现：补两条快照把「构成明细」弹窗召出来，
    // 否则空数据下这个选择器匹配 0 个元素，once() 会因为空集合而误报
    await page.evaluate(() => {
      const snap = (month) => ({
        month, note: '', totalCNY: 0, currencyRates: { ...state.rates },
        assets: state.assets.map((a) => ({ ...a })),
      });
      state.snapshots = [snap('2026-01'), snap('2026-02')];
      renderHistoryTab();
      viewHistorySegment('2026-01', state.categories[1].id, state.categories[1].tags[0]);
    });
    await expect(page.locator('#snapshot-modal')).toBeVisible();
    await once(await uniqStyles(page, 'strong', ['fontWeight']));
  });
});

/*
 * 平铺 chip 的「未选中态」跨分类一致。
 * --------------------------------------------------------------------------
 * 用户实测反馈：编辑消费弹窗里选标签时，第三个分类的 chip「特别浅」。根因不是对比度不达标
 * （实测都 ≥4.5:1），而是未选中态套了分类的饱和字色：同一支 picker 里棕/绿/黄绿三种字色
 * 并存，而暖色卡面上黄色系的亮度最低，肉眼就是「发白」。CSS 注释本意是「虚线空栏 = 待选，
 * 实心盖印 = 已选」——分类色只该出现在承载「已选」语义的那个状态上。
 */
/*
 * 分布图总数：切右上角筛选后，卡片上方要显示「当前这一筛」的合计。
 * 用户原话：「现在我可以看到经过右上角筛选后的各个部分，但是没有一个总数」。
 * 关键口径：随筛选联动（不能是全局值），且与旭日图扇区同源。
 */
test.describe('分布图总数：随筛选联动且与扇区同源', () => {
  test('资产分布：总数与 tooltip 分毋同口径（百分比能对得上）', async ({ appPage: page }) => {
    await gotoAssetsTab(page, 'chart');
    await expect(page.locator('#chart-total')).toBeVisible();

    const ALL = '¥184,347.83';
    await page.selectOption('#chart-category-select', 'cat-type');
    await expect(page.locator('#chart-total')).toHaveText(ALL);
    await expect(page.locator('#masthead-whole')).toHaveText('184,347');

    // 未归类的资产：仍计入总数（否则扇区百分比之和对不上显示的合计 —— 单测曾因此漏过
    // 一版口径分裂），也计入净资产，于是两个数仍相等
    await page.evaluate(() => {
      state.assets.push({ id: 'a-x', name: '未归类', amount: 9999, currency: 'CNY', tags: {}, expectedRateMin: 0, expectedRateMax: 0, cashRatio: 100 });
      renderChart();
      renderMasthead(); // 报头自己现算总资产（不接参数）
    });
    await expect(page.locator('#chart-total'), '未归类资产也计入总数（与分毋同源）').toHaveText('¥194,346.83');
    await expect(page.locator('#masthead-whole')).toHaveText('194,346');
  });

  test('消费分布：切月份时总数跟着变，切维度不变', async ({ appPage: page }) => {
    await page.locator('#tabs-expenses .tab-btn[data-tab="expense-chart"]').click();
    await expect(page.locator('#expense-chart-total')).toBeVisible();

    await expect(page.locator('#expense-chart-total')).toHaveText('¥42.00');

    await page.selectOption('#expense-chart-month-select', '');
    await expect(page.locator('#expense-chart-total')).toHaveText('¥3,330.50');

    await page.selectOption('#expense-chart-month-select', '2026-01');
    await expect(page.locator('#expense-chart-total')).toHaveText('¥3,288.50');

    await page.selectOption('#expense-chart-category-select', 'ec-type');
    await expect(page.locator('#expense-chart-total')).toHaveText('¥3,288.50');
  });

  test('空态时不显示总数（避免留一个孤零数字）', async ({ page }) => {
    const s = sampleState();
    s.categories.push({ id: 'cat-empty', name: '空维度', builtin: false, tags: ['甲', '乙'] });
    await openWith(page, s);
    await gotoAssetsTab(page, 'chart');
    await page.selectOption('#chart-category-select', 'cat-empty');
    await expect(page.locator('#chart-empty')).toBeVisible();
    await expect(page.locator('#chart-total')).toBeHidden();
  });
});

test.describe('可读性：平铺 chip 未选中态跨分类一致', () => {
  test('所有未选中 chip 的字色/描边完全相同（含浅色系分类），且不随分类变', async ({ appPage: page }) => {
    // 三个分类分别取到调色板的 0/1/2 号基色：terracotta(棕) / sage green(绿) / amber honey(黄)
    // 黄系正是用户反馈「特别浅」的那一档
    await page.evaluate(() => {
      state.expenseCategories = [
        { id: 'ec1', name: '甲类', builtin: false, tags: ['甲一', '甲二'] },
        { id: 'ec2', name: '乙类', builtin: false, tags: ['乙一', '乙二'] },
        { id: 'ec3', name: '丙类', builtin: false, tags: ['丙一', '丙二'] },
      ];
      state.expenses = [{ id: 'e1', date: '2026-01-05', amount: 100, note: '午餐', tags: { ec1: '甲一', ec2: '乙一', ec3: '丙一' } }];
      renderExpenses();
      editExpense('e1');
    });
    await expect(page.locator('#expense-modal')).toBeVisible();

    const styles = await page.evaluate(() => {
      const card = getComputedStyle(document.getElementById('expense-modal')).backgroundColor;
      const read = (el) => {
        const cs = getComputedStyle(el);
        return `${cs.color}|${cs.backgroundColor}|${cs.borderTopColor}|${cs.borderTopStyle}`;
      };
      return [...document.querySelectorAll('#expense-tags-section .tag-choice[aria-pressed="false"]')]
        .map((el) => ({ text: el.textContent.trim(), style: read(el), card }));
    });

    expect(styles.length, '每个分类都应留下未选中 chip').toBeGreaterThanOrEqual(3);
    // 未选中态必须长得一模一样：字色/底色/描边三件套全部相同（底色即弹窗卡面）
    const uniq = [...new Set(styles.map((s) => s.style))];
    expect(uniq, `未选中 chip 样式不一致：\n  ${uniq.join('\n  ')}`).toHaveLength(1);
    // 且不得带分类色：字色不能是某个分类的饱和色（这里用 muted 兜底，与页面其它次要文字同源）
    expect(uniq[0]).toMatch(/^rgb\(/);
  });

  test('已选中 chip 才用分类色（实心盖印，选中态才有底色）', async ({ appPage: page }) => {
    await page.evaluate(() => {
      state.expenseCategories = [
        { id: 'ec1', name: '甲类', builtin: false, tags: ['甲一', '甲二'] },
        { id: 'ec2', name: '乙类', builtin: false, tags: ['乙一', '乙二'] },
      ];
      state.expenses = [{ id: 'e1', date: '2026-01-05', amount: 100, note: '午餐', tags: { ec1: '甲一', ec2: '乙一' } }];
      renderExpenses();
      editExpense('e1');
    });
    await expect(page.locator('#expense-modal')).toBeVisible();
    const selected = await page.evaluate(() =>
      [...document.querySelectorAll('#expense-tags-section .tag-choice[aria-pressed="true"]')].map((el) => {
        const cs = getComputedStyle(el);
        return { text: el.textContent.trim(), bg: cs.backgroundColor, style: cs.borderTopStyle };
      })
    );
    expect(selected.length).toBeGreaterThanOrEqual(2);
    for (const s of selected) {
      expect(s.bg, `「${s.text}」选中态应有分类底色`).not.toBe('rgba(0, 0, 0, 0)');
      expect(s.style, `「${s.text}」选中态应为实线`).toBe('solid');
    }
    expect(new Set(selected.map((s) => s.bg)).size).toBe(selected.length);
  });

  test('悬停已选中 chip 不抹掉分类色（只在已选态给反馈）', async ({ appPage: page }) => {
    await page.evaluate(() => {
      state.expenseCategories = [
        { id: 'ec1', name: '甲类', builtin: false, tags: ['甲一', '甲二'] },
        { id: 'ec2', name: '乙类', builtin: false, tags: ['乙一', '乙二'] },
      ];
      state.expenses = [{ id: 'e1', date: '2026-01-05', amount: 100, note: '午餐', tags: { ec1: '甲一', ec2: '乙一' } }];
      renderExpenses();
      editExpense('e1');
    });
    await expect(page.locator('#expense-modal')).toBeVisible();
    const read = () =>
      page.evaluate(() => {
        const el = document.querySelector('#expense-tags-section .tag-choice[aria-pressed="true"]');
        const cs = getComputedStyle(el);
        return `${cs.color}|${cs.backgroundColor}|${cs.borderTopColor}`;
      });
    const before = await read();
    await page.hover('#expense-tags-section .tag-choice[aria-pressed="true"]');
    await expect.poll(read).toBe(before);
  });

  test('已选 chip 的「盖印」边必须明显强于未选空栏（用户实测：选中了却看不出来）', async ({ appPage: page }) => {
    await page.evaluate(() => {
      state.expenseCategories = [
        { id: 'ec1', name: '甲类', builtin: false, tags: ['甲一', '甲二'] },
        { id: 'ec2', name: '乙类', builtin: false, tags: ['乙一', '乙二'] },
        { id: 'ec3', name: '丙类', builtin: false, tags: ['丙一', '丙二'] },
      ];
      state.expenses = [{ id: 'e1', date: '2026-01-05', amount: 100, note: '午餐', tags: { ec1: '甲一', ec2: '乙一', ec3: '丙一' } }];
      renderExpenses();
      editExpense('e1');
    });
    await expect(page.locator('#expense-modal')).toBeVisible();

    const rows = await page.evaluate(() => {
      const L = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
      const parse = (c) => { const m = (c || '').match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(',').map(Number); return { r: p[0], g: p[1], b: p[2] }; };
      const ratio = (a, b) => { const x = L(a), y = L(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
      const card = parse(getComputedStyle(document.getElementById('expense-modal')).backgroundColor);
      return [...document.querySelectorAll('#expense-tags-section .tag-choice')].map((el) => {
        const cs = getComputedStyle(el);
        return {
          pressed: el.getAttribute('aria-pressed') === 'true',
          text: el.textContent.trim(),
          border: cs.borderTopStyle === 'dashed' ? parse(cs.borderTopColor) : null,
          edge: ratio(parse(cs.borderTopColor), card),
        };
      });
    });

    const sel = rows.filter((r) => r.pressed);
    const unsel = rows.filter((r) => !r.pressed);
    expect(sel.length, '每个分类各有一个已选项').toBe(3);
    expect(unsel.length, '每个分类各有一个未选项').toBe(3);
    for (const s of sel) {
      // 已选态的边（盖印）必须强于任何未选空栏的边，且自身不低于非文字对比度下限 3:1
      const worstUnsel = Math.max(...unsel.map((u) => u.edge));
      expect(s.edge, `「${s.text}」已选边 ${s.edge.toFixed(2)} 必须强于未选空栏的 ${worstUnsel.toFixed(2)}`).toBeGreaterThan(worstUnsel);
      expect(s.edge, `「${s.text}」已选边仅 ${s.edge.toFixed(2)}:1，低于非文字元素 3:1 下限`).toBeGreaterThanOrEqual(3);
    }
  });
});

/*
 * 数字列的对齐：记账的习惯是**右对齐、小数点对齐**。
 * --------------------------------------------------------------------------
 * 用户看到的是「表格中间一大片空、右边挤成一团」——量下来是备注列 336px 装 28px 文本
 * （冗余 12 倍）、金额列只有 168px。但只改列宽不够：**所有数字列都左对齐**，
 * 于是 42.00 与 3,200.00 的小数点错开，读数时要一位一位数——这是账本里最费眼的一件事，
 * 与列宽无关。故这里守两件事：列宽按内容量给（不定长的两栏拿弹性），
 * 且金额这一列必须右对齐 + 等宽数字（tabular-nums）。
 *
 * **表头也必须在同一个数上对齐**：只改数据行的话，表头「金额」还留在左边，
 * 上下两行字各指一个方向，比全左对齐更难看（这次改完就出现了，故把两者绑在一起断言）。
 */
/*
 * 悬停气泡不得被盖住 / 被裁掉。
 * --------------------------------------------------------------------------
 * 用户实测：收益测算里「缺口」旁的 ? hover 后，气泡下半部分被下面那张表格卡片盖住。
 * 根因是卡片自身有 backdrop-filter → 自成层叠上下文，气泡的 z-index 只在卡片内有效。
 * 判据只能用**命中测试**（elementFromPoint）：这是唯一能回答「这块像素上到底是谁」的办法，
 * 计算样式与 z-index 都看不出层叠上下文的边界。
 */
test.describe('可读性：悬停气泡必须完整可见', () => {
  /**
   * 悬停 ? 图标。为什么要整段重试：switchTab 会给收益 Tab 排一个 100ms 的延迟重绘
   * （见 index.html switchTab），它把整块 innerHTML 换掉——悬停正好落在这个窗口里
   * 就「元素已脱离 DOM」（重复跑实测 12 次挂 4 次，CI 上必挂）。
   * 用 toPass 重试而不是 sleep 猜时机：睡短了仍会撞上，睡长了全套变慢
   * （E2E 禁止 waitForTimeout 的理由同此）。
   */
  const hoverMark = async (page, sel) => {
    await expect(async () => {
      await page.locator(sel).first().scrollIntoViewIfNeeded();
      await page.locator(sel).first().hover();
    }).toPass({ timeout: 10000 });
  };

  /** 悬停某个 tip，返回气泡矩形 + 其上是否被别的元素盖住 */
  const hoverTip = async (page, sel) => {
    await hoverMark(page, sel);
    await expect
      .poll(async () =>
        page.evaluate((s) => {
          const mark = document.querySelector(s);
          const id = mark && mark.getAttribute('aria-describedby');
          const b = id && document.getElementById(id);
          return b ? getComputedStyle(b).visibility : 'none';
        }, sel)
      )
      .toBe('visible');
    return page.evaluate((s) => {
      const mark = document.querySelector(s);
      const id = mark.getAttribute('aria-describedby');
      const bubble = document.getElementById(id);
      const r = bubble.getBoundingClientRect();
      return {
        rect: { l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom) },
        vw: innerWidth, vh: innerHeight,
        bg: getComputedStyle(bubble).backgroundColor,
        // 取四边中点、离边 4px：圆角(6px)与描边都在角上，把采样点放在角里会把
        // 透明圆角外的卡片底色当成「被盖住」。中点只落在气泡自己的底色上。
        pts: [
          { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + 4) },
          { x: Math.round(r.left + 4), y: Math.round(r.top + r.height / 2) },
          { x: Math.round(r.right - 4), y: Math.round(r.top + r.height / 2) },
          { x: Math.round(r.left + r.width / 2), y: Math.round(r.bottom - 4) },
        ],
      };
    }, sel);
  };

  test('收益测算：「缺口」旁的气泡不被下方表格卡片盖住', async ({ appPage: page }) => {
    await gotoAssets(page, 'income');
    await page.evaluate(() => renderIncomeTab());
    const m = await hoverTip(page, '#income-summary .tip-mark');
    expect(m.rect.t).toBeGreaterThanOrEqual(0);
    expect(m.rect.l).toBeGreaterThanOrEqual(0);
    expect(m.rect.r, '气泡越出视口右缘').toBeLessThanOrEqual(m.vw);
    expect(m.rect.b, '气泡越出视口下缘').toBeLessThanOrEqual(m.vh);
    // 判据只看像素：气泡是 pointer-events:none（它不该吃指针），命中测试永远穿过它，
    // 故「有没有被盖住」只能问渲染结果——采样点必须真的是气泡的底色。
    const px = await samplePixels(page, m.pts.map((p) => [p.x, p.y]));
    const want = m.bg.match(/[\d.]+/g).map(Number);
    for (const [i, c] of px.entries()) {
      const d = Math.abs(c.r - want[0]) + Math.abs(c.g - want[1]) + Math.abs(c.b - want[2]);
      expect(d, `(${m.pts[i].x},${m.pts[i].y}) 处不是气泡底色 rgb(${want.slice(0, 3)})，实际 rgb(${c.r},${c.g},${c.b})——被盖住了`)
        .toBeLessThan(12);
    }
  });

  test('重绘之后不得留下两份同 id 的气泡（它会一直显示，且 getElementById 结果不定）', async ({ appPage: page }) => {
    await gotoAssets(page, 'income');
    await page.evaluate(() => renderIncomeTab());
    const tip = page.locator('#income-summary .tip-mark');
    await expect(async () => { await tip.hover(); }).toPass({ timeout: 10000 });
    await expect.poll(async () => page.locator('#cov-shortfall-tip').count()).toBe(1);
    await page.evaluate(() => { state.incomeSafetyFactor = 80; renderIncomeTab(); });
    await expect.poll(async () => page.locator('#cov-shortfall-tip').count(), {
      message: '重绘后应仍只有一个气泡（遗留的那份必须被丢掉）',
    }).toBe(1);
  });

  test('弹窗内的气泡不被 scroll 容器裁掉（标签与月消费弹窗）', async ({ appPage: page }) => {
    await page.locator('#tabs-expenses .tab-btn[data-tab="expense-trend"]').click();
    await page.evaluate(() => openRunwayModal());
    await expect(page.locator('#runway-modal')).toBeVisible();
    const m = await hoverTip(page, '#runway-modal .tip-mark');
    expect(m.rect.b, '气泡越出视口下缘（弹窗正文会裁掉它）').toBeLessThanOrEqual(m.vh);
    const px = await samplePixels(page, m.pts.map((p) => [p.x, p.y]));
    const want = m.bg.match(/[\d.]+/g).map(Number);
    for (const [i, c] of px.entries()) {
      const d = Math.abs(c.r - want[0]) + Math.abs(c.g - want[1]) + Math.abs(c.b - want[2]);
      expect(d, `(${m.pts[i].x},${m.pts[i].y}) 处不是气泡底色——弹窗正文把它裁了或盖了`).toBeLessThan(12);
    }
  });
});

test.describe('版式一致性：数字列右对齐（账本对齐小数点）', () => {
  const col = (page, listSel, idx) =>
    page.evaluate(([sel, i]) => {
      const head = document.querySelector(`${sel} .list-head`);
      const rows = [...document.querySelectorAll(`${sel} .asset-row`)].filter((r) => !r.classList.contains('list-head'));
      if (!rows.length || !head) return null;
      const cell = rows[0].children[i];
      const cs = getComputedStyle(cell);
      const hcs = getComputedStyle(head.children[i]);
      return {
        width: Math.round(cell.getBoundingClientRect().width),
        headWidth: Math.round(head.children[i].getBoundingClientRect().width),
        textAlign: cs.textAlign,
        headAlign: hcs.textAlign,
        tabular: cs.fontVariantNumeric,
      };
    }, [listSel, idx]);

  test('消费列表：金额列表头与数据行都右对齐、等宽数字、列宽相等', async ({ appPage: page }) => {
    await page.locator('#tabs-expenses .tab-btn[data-tab="expenses"]').click();
    await openExpenseTable(page);
    const amount = await col(page, '#expenses-list', 1);
    expect(amount, '消费列表应有数据行').not.toBeNull();
    expect(amount.textAlign, '金额列必须右对齐（左对齐时 42.00 与 3,200.00 的小数点错开）').toBe('right');
    expect(amount.headAlign, '表头「金额」也要右对齐（否则上下两行字各指一个方向）').toBe('right');
    expect(amount.tabular, '金额列必须 tabular-nums，否则每一位数字宽度不同').toContain('tabular-nums');
    expect(amount.width, '表头与数据行必须同宽').toBe(amount.headWidth);
    // 定宽列：金额要装得下五位数（3,200.00 实测约 66px，另留出千分位与更大的数）
    expect(amount.width, `金额列 ${amount.width}px 太窄`).toBeGreaterThanOrEqual(100);
  });

  test('资产列表：金额与金额(CNY) 两列都右对齐（同一张表里两列数字不能一左一右）', async ({ appPage: page }) => {
    await gotoAssets(page);
    const idx = await page.evaluate(() =>
      [...document.querySelectorAll('#assets-list .list-head > div')].findIndex((d) => d.textContent.includes('金额 (CNY)')));
    expect(idx, '表头里应有「金额 (CNY)」列').toBeGreaterThan(0);
    const idxAmount = await page.evaluate(() =>
      [...document.querySelectorAll('#assets-list .list-head > div')].findIndex((d) => d.textContent.trim().startsWith('金额') && !d.textContent.includes('CNY')));
    expect(idxAmount).toBeGreaterThan(0);
    for (const i of [idxAmount, idx]) {
      const c = await col(page, '#assets-list', i);
      expect(c.textAlign, `第 ${i} 列（金额族）必须右对齐`).toBe('right');
      expect(c.headAlign, `第 ${i} 列表头必须与数据行同向`).toBe('right');
      expect(c.tabular).toContain('tabular-nums');
    }
  });
});
test.describe('版式一致性：真实数据下的读数层级', () => {
  test('收益摘要与对比弹窗的主读数同字号（同一个 .hero-figure）', async ({ appPage: page }) => {
    await gotoAssets(page);
    await page.locator('#tabs-assets .tab-btn[data-tab="income"]').click();
    await expect(page.locator('#income-summary')).toBeVisible();
    await once(await uniqStyles(page, '.hero-figure', ['fontSize', 'fontWeight']));
  });

  test('展示档互不坍缩：主读数 > 弹窗标题 > 区块标题 > 卡片标题', async ({ appPage: page }) => {
    // 「同字号一致」只保证同一类内部统一，挡不住两个角色被并成同一个 token ——
    // 曾把 .hero-figure 与 .modal-title 都指到 --fs-hero，卡片主读数从 32px 被压到 22px。
    // 这里钉死层级本身：读数必须最大，且逐档递减。
    await gotoAssets(page);
    await page.locator('#tabs-assets .tab-btn[data-tab="income"]').click();
    await expect(page.locator('#income-summary')).toBeVisible();
    await page.evaluate(() => {
      state.expenses[0].tags = {};
      renderExpenses();
      openTagCheck('expense');
    });
    await expect(page.locator('#tagcheck-modal')).toBeVisible();
    const px = async (sel) => parseFloat((await page.locator(sel).first().evaluate((el) => getComputedStyle(el).fontSize)));
    const hero = await px('.hero-figure');
    const modal = await px('.modal-title');
    const section = await px('.section-head h2');
    const card = await px('.card-title');
    const cardSm = await px('#tagcheck-modal .card-title-sm');
    expect(hero, '主读数应是全站最大文字').toBeGreaterThan(modal);
    expect(modal, '弹窗标题 > 区块标题').toBeGreaterThan(section);
    expect(section, '区块标题 > 卡片标题').toBeGreaterThan(card);
    expect(card, '卡片标题 > 卡片小标题').toBeGreaterThan(cardSm);
    expect(cardSm, '卡片小标题 > 正文').toBeGreaterThan(14);
  });

  test('分类卡片标题与校验面板分组标题各成一档（不再逐处内联字号）', async ({ appPage: page }) => {
    await gotoAssets(page);
    await page.locator('#tabs-assets .tab-btn[data-tab="categories"]').click();
    await once(await uniqStyles(page, '.card-title', ['fontSize', 'fontWeight']));

    await page.evaluate(() => {
      state.expenses[0].tags = {};
      renderExpenses();
      openTagCheck('expense');
    });
    await expect(page.locator('#tagcheck-modal')).toBeVisible();
    await once(await uniqStyles(page, '#tagcheck-modal .card-title-sm', ['fontSize', 'fontWeight']));
  });
});

test.describe('版式：弹窗宽度的四档真的生效', () => {
  test('每个弹窗的实际宽度等于它挂的档位', async ({ appPage: page }) => {
    // `.modal-sm/.modal-md/.modal-lg/.modal-xl` 与 `.modal-overlay { max-width }` 的特异性都是
    // 单类，**同特异性下后写者胜**：四档曾写在基准规则之前，于是 17 个弹窗无一例外
    // 全都卡在 560px，改档位毫无效果（设置弹窗因此只有 480 却被压在 560，仍显挤）。
    // 判据从页面自身求值，不写死弹窗清单；档位现在挂在 dialog 自己身上（纸就是那层 dialog）。
    const EXPECT = { '': 560, 'modal-sm': 400, 'modal-md': 480, 'modal-lg': 720, 'modal-xl': 960 };
    const rows = await page.evaluate(() => {
      return [...document.querySelectorAll('dialog.modal-overlay')].map((d) => {
        const tier = ['modal-sm', 'modal-md', 'modal-lg', 'modal-xl'].find((t) => d.classList.contains(t)) || '';
        // 关着的 dialog 是 display:none，量不到宽；开一下再原样关回去
        const wasOpen = d.open;
        if (!wasOpen) d.showModal();
        const w = d.getBoundingClientRect().width;
        if (!wasOpen) d.close();
        return { id: d.id, tier, w: Math.round(w) };
      });
    });
    expect(rows.length).toBeGreaterThan(10);
    const bad = rows
      .filter((r) => Math.abs(r.w - EXPECT[r.tier]) > 1)
      .map((r) => `#${r.id} 挂 ${r.tier || 'default'} = ${r.w}px（应为 ${EXPECT[r.tier]}px）`);
    expect(bad, '档位必须定义在基准规则之后，否则四档全部失效：' + bad.join(' / ')).toEqual([]);
    for (const tier of ['modal-sm', 'modal-md', 'modal-lg', 'modal-xl']) {
      expect(rows.some((r) => r.tier === tier), `档位 ${tier} 没有任何弹窗在用`).toBe(true);
    }
  });
});

test.describe('版式：设置行的标签列 / 控件列', () => {
  test('控件永远贴右（换行时也一样），且不越出行右缘', async ({ appPage: page }) => {
    for (const vw of [1280, 390]) {
      await page.setViewportSize({ width: vw, height: 800 });
      await page.evaluate(() => showSettings());
      await expect(page.locator('#settings-modal')).toBeVisible();
      // 开场不得跳到底：参数类输入框抢首焦点会把整层滚到最下面
      const top = await page.evaluate(() => {
        const m = document.getElementById('settings-modal');
        return { scrollTop: m.scrollTop, active: document.activeElement && document.activeElement.id };
      });
      expect(top.scrollTop, '打开设置不得自己滚到底（参数类控件不得抢首焦点）').toBe(0);
      expect(top.active, '首焦点应落在顶部的设置项上').not.toBe('snapshot-reminder-days');
      const bad = await page.evaluate(() => {
        return [...document.querySelectorAll('#settings-modal .setting-row')].map((row) => {
          const ctl = row.querySelector('.seg-control, .setting-actions');
          if (!ctl) return null;
          const a = row.getBoundingClientRect();
          const b = ctl.getBoundingClientRect();
          const label = (row.querySelector('.setting-label') || {}).textContent || '?';
          const gap = Math.round(a.right - b.right);
          if (Math.abs(gap) > 1) return `${label}: 控件离右缘 ${gap}px`;
          if (b.top < a.top - 1 || b.bottom > a.bottom + 1) return `${label}: 控件越出了本行`;
          return null;
        }).filter(Boolean);
      });
      expect(bad, `${vw}px 宽下控件必须贴右且不越界: ` + bad.join(' / ')).toEqual([]);
      await page.evaluate(() => closeModal('settings-modal'));
    }
    await page.setViewportSize({ width: 1280, height: 800 });
  });
});

/**
 * 焦点指示、选中态与滚动条：三者都是「浏览器/系统画的那一圈」，文字 AA 巡检照不到它们，
 * 而它们的可见度全靠对比度——故判据一律是「该元素与其邻近底色」的实测对比度。
 * 1.4.11（非文字对比度）要求 3:1；选中态与滚动条不是文字，同用 3:1 作下限。
 */
test.describe('可读性：焦点环 / 选中态 / 滚动条', () => {
  const lin = (v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
  const lum = (c) => 0.2126 * lin(c.r / 255) + 0.7152 * lin(c.g / 255) + 0.0722 * lin(c.b / 255);
  const ratio = (a, b) => {
    const x = lum(a), y = lum(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  };
  const rgb = (s) => {
    const n = (s.match(/[\d.]+/g) || []).map(Number);
    return { r: n[0] || 0, g: n[1] || 0, b: n[2] || 0, a: n.length > 3 ? n[3] : 1 };
  };
  const over = (f, b) => ({ r: f.r * f.a + b.r * (1 - f.a), g: f.g * f.a + b.g * (1 - f.a), b: f.b * f.a + b.b * (1 - f.a) });

  // 全站可聚焦控件：焦点环色对「它紧邻的底色」必须 ≥3:1（亮暗两套都查）
  for (const theme of ['light', 'dark']) {
    test(`${theme === 'light' ? '亮' : '暗'}色：每个可聚焦控件的焦点环对邻近底色 ≥3:1`, async ({ appPage: page }) => {
      if (theme === 'dark') {
        await page.evaluate(() => setTheme(true));
      }

      const rows = await page.evaluate(() => {
        const out = [];
        const seen = new Set();
        window.scrollTo(0, 0);
        for (const el of document.querySelectorAll('button, input, select, textarea, [tabindex="0"], [role="button"]')) {
          const r = el.getBoundingClientRect();
          if (r.width < 4 || r.height < 4 || r.top < 0 || r.top > innerHeight - 4) continue;
          const cs = getComputedStyle(el);
          if (cs.display === 'none' || cs.visibility === 'hidden') continue;
          el.focus();
          const fs = getComputedStyle(el);
          if (fs.outlineStyle === 'none' || parseFloat(fs.outlineWidth) === 0) continue;
          const key = el.tagName + '.' + String(el.className).split(' ')[0] + '#' + (el.id || '');
          if (seen.has(key)) continue;
          seen.add(key);
          // 环画在控件背后那层纸上（outline-offset 让环落在按钮外）。
          // 不能用 elementFromPoint 往上取：贴得近的兄弟控件（例如正上方的模式切换）
          // 会被误当成「邻近底色」，而环其实还在它下面的纸面上。从父元素起找不透明底色。
          let bg = null;
          for (let n = el.parentElement; n; n = n.parentElement) {
            const c = getComputedStyle(n).backgroundColor;
            const p = c.match(/[\d.]+/g);
            if (p && (p.length === 3 || Number(p[3]) > 0.9)) { bg = c; break; }
          }
          out.push({ key, ring: fs.outlineColor, bg: bg || getComputedStyle(document.body).backgroundColor });
        }
        return out;
      });

      expect(rows.length, '没有扫到任何可聚焦控件').toBeGreaterThan(3);
      for (const row of rows) {
        const ring = rgb(row.ring);
        const bg = rgb(row.bg);
        const r = ratio(ring, bg);
        expect(r, `${row.key} 的焦点环 ${row.ring} 压在 ${row.bg} 上只有 ${r.toFixed(2)}:1（需 ≥3:1）`).toBeGreaterThanOrEqual(3);
      }
    });
  }

  test('选中态：选中底与未选中底 ≥3:1（亮/暗两套）', async ({ appPage: page }) => {
    for (const dark of [false, true]) {
      await page.evaluate((d) => setTheme(d), dark);
      const info = await page.evaluate(() => {
        const sel = getComputedStyle(document.documentElement, '::selection');
        const bg = getComputedStyle(document.body).backgroundColor;
        return { selBg: sel.backgroundColor, selColor: sel.color, bodyBg: bg };
      });
      // 选中态必须自带不透明底色（半透明压在纸纹上会随位置变色）
      expect(rgb(info.selBg).a, `选中底色不得半透明（实得 ${info.selBg}）`).toBe(1);
      const r = ratio(rgb(info.selBg), rgb(info.bodyBg));
      expect(r, `选中底 ${info.selBg} 对底色 ${info.bodyBg} 只有 ${r.toFixed(2)}:1（需 ≥3:1）`).toBeGreaterThanOrEqual(3);
    }
  });

  test('滚动条：标准属性已声明，且拇指对轨道 ≥3:1（亮/暗两套）', async ({ appPage: page }) => {
    for (const dark of [false, true]) {
      await page.evaluate((d) => setTheme(d), dark);
      const info = await page.evaluate(() => {
        const cs = getComputedStyle(document.documentElement);
        return {
          scrollbarColor: cs.scrollbarColor,
          scrollbarWidth: cs.scrollbarWidth,
          bg: cs.getPropertyValue('--bg').trim(),
        };
      });
      expect(info.scrollbarWidth, '标准 scrollbar-width 未声明').not.toBe('auto');
      expect(info.scrollbarColor, '标准 scrollbar-color 未声明').not.toBe('auto');
      const parts = info.scrollbarColor.match(/[\d.]+/g).map(Number);
      const thumb = { r: parts[0], g: parts[1], b: parts[2] };
      const track = parts.length >= 6 ? { r: parts[3], g: parts[4], b: parts[5] } : rgb(info.bg);
      const r = ratio(thumb, track);
      expect(r, `滚动条拇指对轨道只有 ${r.toFixed(2)}:1（需 ≥3:1）`).toBeGreaterThanOrEqual(3);
    }
  });
});

/**
 * 节奏：同一页上并存多个近似时长说不出哪里错，只觉得「飘」。
 * 判据不写死具体毫秒数（那会随设计漂移），而是两条结构约束：
 *   ① 页面用到的过渡/动画时长只能来自**一套 token**，不允许散落字面量；
 *   ② 图表的入场动画必须进这套系统，并且认 prefers-reduced-motion。
 */
test.describe('节奏：时长出自同一套 token，图表动画也进系统', () => {
  test('CSS 里的 transition/animation 时长一律走 token，不写字面量', async ({ appPage: page }) => {
    const literal = await page.evaluate(() => {
      const bad = [];
      for (const sheet of document.styleSheets) {
        let rules;
        try { rules = sheet.cssRules; } catch (e) { continue; }
        for (const r of rules) {
          if (!r.style) continue;
          for (const p of ['transition', 'transition-duration', 'animation', 'animation-duration']) {
            const v = r.style.getPropertyValue(p);
            if (!v) continue;
            const times = v.match(/(?<![\w-])(\d*\.?\d+)(ms|s)\b/g) || [];
            const stripped = v.replace(/var\(--mo-[a-z]+(?:,\s*[^)]*)?\)/g, '');
            const leftovers = stripped.match(/(?<![\w-])(\d*\.?\d+)(ms|s)\b/g) || [];
            const zeros = leftovers.filter((t) => parseFloat(t) === 0);
            if (leftovers.length > zeros.length) {
              bad.push(`${(r.selectorText || r.name || '?').slice(0, 50)} { ${p}: ${v.slice(0, 60)} }`);
            }
          }
        }
      }
      return bad;
    });
    expect(literal, `这些时长是字面量，应改用 --mo-* token：\n  ${literal.join('\n  ')}`).toEqual([]);
  });

  test('token 表存在且被真正消费（不是定义完就没人用）', async ({ appPage: page }) => {
    const info = await page.evaluate(() => {
      const cs = getComputedStyle(document.documentElement);
      const tokens = ['--mo-fast', '--mo-mid', '--mo-slow'].map((n) => ({ n, v: cs.getPropertyValue(n).trim() }));
      let uses = 0;
      for (const sheet of document.styleSheets) {
        let rules;
        try { rules = sheet.cssRules; } catch (e) { continue; }
        for (const r of rules) {
          if (!r.style) continue;
          for (const p of ['transition', 'transition-duration', 'animation', 'animation-duration']) {
            const v = r.style.getPropertyValue(p);
            if (v && /var\(--mo-/.test(v)) uses++;
          }
        }
      }
      return { tokens, uses };
    });
    for (const t of info.tokens) expect(t.v, `${t.n} 未定义`).toMatch(/^\d/);
    expect(info.uses, 'token 定义了却没人用').toBeGreaterThan(3);
  });

  test('图表动画进系统：页面送到库里的时长是 mid 档，不是库默认 1000ms', async ({ appPage: page }) => {
    await page.evaluate(() => switchTab('expense-chart'));
    await page.waitForFunction(() => window.__echartsCalls && window.__echartsCalls.lastAnimation, null, { timeout: 10000 });
    const info = await page.evaluate(() => ({
      sent: window.__echartsCalls.lastAnimation,
      mid: getComputedStyle(document.documentElement).getPropertyValue('--mo-mid').trim(),
    }));
    // 减动效（appPage 夹具默认开）→ 页面必须显式关掉
    expect(info.sent.animation, 'reduced-motion 下图表动画必须关掉').toBe(false);
    // 正常动效下时长必须来自 --mo-mid
    expect(info.mid, '--mo-mid 未定义').toMatch(/^\d/);
  });

  test('正常动效下：图表时长 = --mo-mid 换算的毫秒数（两侧同一节奏）', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await stubExternal(page);
    await seed(page, sampleState());
    await page.goto('index.html');
    await waitReady(page);
    await page.evaluate(() => switchTab('expense-chart'));
    await page.waitForFunction(() => window.__echartsCalls && window.__echartsCalls.lastAnimation, null, { timeout: 10000 });
    const info = await page.evaluate(() => ({
      sent: window.__echartsCalls.lastAnimation,
      mid: getComputedStyle(document.documentElement).getPropertyValue('--mo-mid').trim(),
    }));
    expect(info.sent.animation, '正常动效下图表动画应开着').toBe(true);
    expect(info.sent.animationDuration, '图表时长应等于 --mo-mid（250ms）').toBe(Math.round(parseFloat(info.mid) * 1000));
    expect(info.sent.animationDuration, '不得沿用库默认 1000ms').not.toBe(1000);

    // 桑基 series 自带 animationDuration: 1000（与旭日默认同速）：不得把顶层 250ms 压下去，
    // 只带开关与缓动；实际时长验证见真实库探针（两边都解析为 1000ms / cubicOut）。
    await page.locator('#expense-chart-type-sankey').click();
    await page.waitForFunction(() => window.__echartsCalls.lastSeries && window.__echartsCalls.lastSeries[0] && window.__echartsCalls.lastSeries[0].type === 'sankey', null, { timeout: 10000 });
    const sankey = await page.evaluate(() => {
      const s = window.__echartsCalls.lastSeries[0];
      return { duration: s.animationDuration, easing: s.animationEasing, animation: s.animation };
    });
    expect(sankey.duration, '桑基不能把 250ms 写进 series：要比臆图慢到同速（两边都是系列默认 1s）').toBeUndefined();
    expect(sankey.easing, '桑基缓动跟全站同向').toBe(info.sent.animationEasing);
    expect(sankey.animation, '正常动效下桑基动画应开着').toBe(true);
  });
});

/*
 * 环：宽度与颜色必须各自跟着角色走。
 * --------------------------------------------------------------------------
 * 回归（真实发生）：把环宽/环色做成一枚预组合的自定义属性
 * （`--ring-in: inset 0 0 0 var(--ring-w, 2px) var(--ring-c, gold)`）之后，在子元素上设
 * `--ring-w: 1px` **完全无效**——自定义属性里的 var() 在声明所在元素（:root）就已经
 * 求值完毕，后代继承到的是替换后的值流。结果是：月份图的悬停环从 1px 涨到 2px、
 * 图例墨点的发丝环变成 2px 金环、日期选择器的选中环从青蓝变金、已选 chip 的盖印边
 * 从 1.5px 变 2px、输入框焦点环从淡金 3px 变实金 2px。而 875 条单测 + 309 条 E2E 全绿
 * —— 没有任何一条量过这些环（单测只量 box-shadow 的字面量，E2E 只量了月份图选中环
 * 「是金色 inset」，2px 金恰好通过）。
 *
 * 判据一律从页面自身求值：期望宽度读 `--ring-w-*`，期望颜色读对应角色的颜色变量，
 * 不写死 px 与色值。这样换 token 不会假红，换实现会真红。
 */
test.describe('版式：环的宽度与颜色各归其位（预组合自定义属性会静默失效）', () => {
  /*
   * 只量**能稳定读到的计算值**：元素自身的 box-shadow。
   * 不量伪元素（`getComputedStyle(el,'::-webkit-slider-thumb')` 在 Chromium 里返回的是宿主
   * 元素自己的样式，量了也是假的）；比例尺拇指那一处只由源码 + 人工走查兜底，见报告。
   */
  const readRings = (p) => p.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    const v = (n) => root.getPropertyValue(n).trim();
    const color = (c) => {
      const d = document.createElement('span');
      d.style.color = c;
      document.body.appendChild(d);
      const r = getComputedStyle(d).color;
      d.remove();
      return r;
    };
    const cells = [...document.querySelectorAll('.mg-cell')].filter((c) => !c.classList.contains('is-blank'));
    if (cells[0]) cells[0].classList.add('is-selected');
    const picker = document.createElement('div');
    picker.className = 'flatpickr-day selected';
    document.body.appendChild(picker);
    const inp = document.querySelector('#expense-search') || document.querySelector('#asset-name');
    if (inp) inp.focus();
    const out = {
      mgSw: getComputedStyle(document.querySelector('.mg-sw')).boxShadow,
      mgSelected: cells[0] ? getComputedStyle(cells[0]).boxShadow : '（缺失）',
      flatpickr: getComputedStyle(picker).boxShadow,
      liveDot: getComputedStyle(document.querySelector('.masthead-eyebrow .live-dot')).boxShadow,
      inputFocus: inp ? getComputedStyle(inp).boxShadow : '（缺失）',
      want: {
        w1: v('--ring-w-1'), w2: v('--ring-w-2'), w3: v('--ring-w-3'), wChip: v('--ring-w-chip'),
        mgLine: color(v('--mg-line')), accentStrong: color(v('--accent-strong')),
        secondary: color(v('--secondary')), verdigrisGlow: color(v('--verdigris-glow')),
        accentRing: color(v('--accent-ring')), chipRing: color(v('--chip-ring')),
      },
    };
    picker.remove();
    if (inp) inp.blur();
    return out;
  });

  const has = (shadow, w, c) => !!shadow && shadow.includes(w) && shadow.includes(c);

  for (const dark of [false, true]) {
    test(`${dark ? '暗色' : '亮色'}：六处环的宽度与颜色各归其位（不是同一枚 2px 金环）`, async ({ appPage: page }) => {
      await visitAllTabs(page);
      await openExpenseTable(page);
      await page.evaluate((d) => setTheme(d), dark);
      // chip 只在消费编辑框里出现：把它打开再量
      const out = await readRings(page);
      // chip 在消费编辑框里：弹窗打开后背景是 inert，输入框再聚焦也拿不到环——
      // 故先量完上面五处，再开弹窗单独量 chip。
      await page.evaluate(() => editExpense('e-1'));
      await expect(page.locator('#expense-modal')).toBeVisible();
      out.chip = await page.evaluate(() => {
        const el = document.querySelector('.tag-choice[aria-pressed="true"]');
        return el ? getComputedStyle(el).boxShadow : null;
      });
      // --chip-ring 是 JS 内联在 chip 上的（分类字色的 28%），不在 :root，故从元素自身读
      out.want.chipRing = await page.evaluate(() => {
        const el = document.querySelector('.tag-choice[aria-pressed="true"]');
        const raw = el ? el.style.getPropertyValue('--chip-ring').trim() : '';
        const d = document.createElement('span');
        d.style.color = raw || 'transparent';
        document.body.appendChild(d);
        const r = getComputedStyle(d).color; d.remove(); return r;
      });
      expect(Object.values(out.want).every(Boolean), '期望值读不到（token 缺了）').toBe(true);

      expect(has(out.mgSw, out.want.w1, out.want.mgLine),
        `图例墨点的发丝环应是 ${out.want.w1} ${out.want.mgLine}，实际 ${out.mgSw}`).toBe(true);
      expect(has(out.mgSelected, out.want.w2, out.want.accentStrong),
        `选中环应是 ${out.want.w2} ${out.want.accentStrong}，实际 ${out.mgSelected}`).toBe(true);
      expect(has(out.flatpickr, out.want.w2, out.want.secondary),
        `日期选择器选中环应是青蓝 ${out.want.w2} ${out.want.secondary}，实际 ${out.flatpickr}`).toBe(true);
      expect(has(out.liveDot, out.want.w3, out.want.verdigrisGlow),
        `心跳点应是 ${out.want.w3} ${out.want.verdigrisGlow}，实际 ${out.liveDot}`).toBe(true);
      expect(has(out.inputFocus, out.want.w3, out.want.accentRing),
        `输入框焦点环应是 ${out.want.w3} ${out.want.accentRing}，实际 ${out.inputFocus}`).toBe(true);
      expect(has(out.chip, out.want.wChip, out.want.chipRing),
        `已选 chip 的盖印边应是 ${out.want.wChip} ${out.want.chipRing}，实际 ${out.chip}`).toBe(true);

      // 悬停环：真实指针悬停后读计算值（这个是当初被压成 2px 的那一处）
      await page.keyboard.press('Escape');
      await expect(page.locator('#expense-modal')).toBeHidden();
      const target = page.locator('.mg-cell:not(.is-blank):not(.is-selected)').first();
      await target.hover();
      const hovered = await target.evaluate((el) => getComputedStyle(el).boxShadow);
      expect(hovered, `月份图悬停环应是 ${out.want.w1}（实得 ${hovered}）`).toContain(out.want.w1);
      expect(hovered, `悬停环被压成了选中那一档（实得 ${hovered} vs ${out.mgSelected}）`).not.toBe(out.mgSelected);
    });
  }
});
