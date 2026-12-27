// ========== RENDER ==========
// 全量重绘：四个列表各刷一遍，收尾只重算一次派生读数。
// 不括起来的话两个列表渲染器各收尾一次，同一张图会被画两遍（setOption ×2）。
function renderAll() {
  _renderBatch++;
  try {
    renderAssets();
    renderCategories();
    renderHistoryTab();
    renderExpenses();
    renderCategoryCards('expense');
  } finally {
    _renderBatch--;
  }
  syncDerivedReads();
}

function renderAssets() {
  commitInlineEdit(false); // 重绘前收尾未提交的行内编辑（不触发递归重绘）
  const rows = document.getElementById('assets-rows');
  const empty = document.getElementById('assets-empty');
  const list = document.getElementById('assets-list');

  if (state.assets.length === 0) {
    empty.style.display = '';
    list.style.display = 'none';
  } else {
    empty.style.display = 'none';
    list.style.display = '';
    let sorted = [...state.assets];
    if (sortBy) {
      const getVal = sortBy === 'cny' ? (x) => money.toCNY(x.amount, x.currency) : null;
      sorted.sort((a, b) => compareBy(a, b, sortBy, sortDir, getVal));
    }
    updateSortIndicators('sort-', ['name', 'amount', 'currency', 'cny'], sortBy, sortDir);
    rows.innerHTML = sorted.map(a => {
      // 跳过 currency 分类: 货币列已单独显示, 避免重复 pill 挤占标签列
      const tagHtml = state.categories.filter(cat => cat.id !== 'currency').map(cat => {
        const tagVal = a.tags[cat.id];
        return tagVal ? tagPillHtml(cat, tagVal, catColor) : '';
      }).join(' ');
      const rateText = rateLabelText(a);
      const rateLabel = rateText || '<span class="muted hint-xs">' + i18n.t('未设置') + '</span>';
      const cashTag = rateText
        ? `<span class="ink-accent hint-xs">${i18n.t(' · 现金 ')}${income.cashRatioPct(a)}%</span>`
        : '';
      const cnyVal = money.toCNY(a.amount, a.currency);
      return `<div class="asset-row grid-wide" data-id="${text.esc(a.id)}">
        <div class="drag-handle" role="button" tabindex="0" aria-label="${i18n.t('调整排序，按上移或下移')}"
          title="${i18n.t('拖动排序（键盘：聚焦后按 ↑/↓）')}" draggable="true"
          ondragstart="onAssetDragStart(event)" ondragend="onAssetDragEnd(event)"
          onkeydown="if(event.key==='ArrowUp'){event.preventDefault();moveAsset('${text.jsAttr(a.id)}',-1);}else if(event.key==='ArrowDown'){event.preventDefault();moveAsset('${text.jsAttr(a.id)}',1);}">⠿</div>
        <div class="t-medium t-body">${text.esc(a.name)}</div>
        <div class="t-body tabular num amount-cell" data-id="${text.esc(a.id)}" role="button" tabindex="0" title="${i18n.t('点击快速更新金额')}" onclick="startInlineEdit('${text.jsAttr(a.id)}')" onkeydown="if(event.key==='Enter')startInlineEdit('${text.jsAttr(a.id)}')">
          <svg class="edit-pencil" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 3l1 1-9 9-2.5.5.5-2.5L13 3z"/><path d="M10.7 5.3l1 1"/></svg>
          <span>${money.money2(a.amount)}</span>
        </div>
        <div class="t-body muted">${a.currency}</div>
        <div class="t-micro tabular num muted">${money.formatCNY(cnyVal)}</div>
        <div class="t-body tabular num">${rateLabel}${cashTag}</div>
        <div class="tag-row">${tagHtml}</div>
        <div class="row-actions">
          <button onclick="editAsset('${text.jsAttr(a.id)}')" class="row-btn edit">${i18n.t('编辑')}</button>
          <button onclick="deleteAsset('${text.jsAttr(a.id)}')" class="row-btn danger">${i18n.t('删除')}</button>
        </div>
      </div>`;
    }).join('');
  }

  // 数据校验条跟随资产/分类变化（全局口径，不随排序变化）
  renderTagCheckBar('asset');
  syncDerivedReads(); // 收尾：报头/压测指示器/可见图表一起重算
}

// ===== Masthead / net-worth hero =====
let _mastheadRaf = null;
let _mastheadPrev = 0;
// 当前应有的目标值：相等就不重启动画（列表重绘很频繁，否则计数动画会被拽回起点）
let _mastheadTarget = null;
// _reduceMotion 定义在台灯一节（文件顶部）：两处都读同一个信号，此处不得再声明一次

// 报头是唯一写入点，总资产也在这里现算：调用方传数就是「谁算的谁负责」的漏更新口子。
function renderMasthead() {
  const total = totalAssetsCNY();
  const wholeEl = document.getElementById('masthead-whole');
  const centsEl = document.getElementById('masthead-cents');
  const dateEl = document.getElementById('masthead-date');
  const ruleEl = document.getElementById('composition-rule');
  const legendEl = document.getElementById('composition-legend');
  const subEl = document.getElementById('masthead-sub');

  const paintAmount = (v) => {
    const [whole, cents] = v.toFixed(2).split('.');
    wholeEl.textContent = (parseInt(whole, 10) || 0).toLocaleString('zh-CN');
    centsEl.textContent = '.' + cents;
  };

  if (_reduceMotion) {
    paintAmount(total);
    _mastheadPrev = total;
    _mastheadTarget = total;
  } else if (total !== _mastheadTarget) {
    cancelAnimationFrame(_mastheadRaf);
    const from = _mastheadPrev;
    const dur = 650;
    const t0 = performance.now();
    const step = (now) => {
      const p = Math.min(1, (now - t0) / dur);
      const eased = 1 - Math.pow(1 - p, 3);
      paintAmount(from + (total - from) * eased);
      if (p < 1) _mastheadRaf = requestAnimationFrame(step);
      else _mastheadPrev = total;
    };
    _mastheadTarget = total;
    _mastheadRaf = requestAnimationFrame(step);
  }

  dateEl.textContent = date.getLocalDateStr().replace(/-/g, '/');

  const byCur = { CNY: 0, HKD: 0, USD: 0 };
  assetsInView().forEach(a => { byCur[a.currency] = (byCur[a.currency] || 0) + money.toCNY(a.amount, a.currency); });
  const segs = [
    { key: 'CNY', cls: 'seg-cny' },
    { key: 'HKD', cls: 'seg-hkd' },
    { key: 'USD', cls: 'seg-usd' },
  ];
  const parts = segs.map(s => ({ ...s, val: byCur[s.key] })).filter(s => s.val > 0);
  ruleEl.innerHTML = parts.map(p =>
    `<span class="${p.cls}" style="flex-grow:${Math.max(p.val, 1)}" title="${p.key}"></span>`
  ).join('') || '<span class="seg-other" style="flex-grow:1"></span>';
  legendEl.innerHTML = segs.map(s => {
    const v = byCur[s.key];
    return `<span><span class="dot ${s.cls}"></span>${s.key} <span class="tabular text-value">${money.pctStr(v, total)}%</span></span>`;
  }).join('');

  // 目标净资产进度（独立面板与货币构成条区分；总资产为 0 时不显示避免误报达成）
  const targetEl = document.getElementById('net-worth-target');
  const target = state.netWorthTarget || 0;
  if (target > 0 && total > 0) {
    targetEl.style.display = '';
    const pct = Math.min(100, total / target * 100);
    const achieved = total >= target;
    const fillColor = achieved ? 'var(--verdigris)' : (pct >= 90 ? 'var(--accent)' : 'var(--accent-soft)');
    const gap = achieved
      ? '<span class="mo-badge up">' + i18n.t('目标已达成') + '</span>'
      : `<span class="tabular ink-accent">${i18n.t('还差 ')}${money.formatCNY(target - total)}</span>`;
    targetEl.innerHTML = `
      <div class="target-panel">
        <div class="target-head t-micro mb-1.5 muted">
          <span>${i18n.t('目标净资产 · ')}<span class="tabular text-value">${pct.toFixed(0)}%</span></span>
          <span class="row-start">
            <span class="tabular text-value">${money.formatCNY(total)} / ${money.formatCNY(target)}</span>
            ${gap}
            <button onclick="openTargetModal()" class="btn-ghost btn-xs">${i18n.t('修改')}</button>
          </span>
        </div>
        <div class="target-progress"><div class="target-progress-fill" style="width:${pct}%;background:${fillColor};"></div></div>
      </div>`;
  } else if (target > 0) {
    targetEl.style.display = 'none';
  } else {
    targetEl.style.display = '';
    targetEl.innerHTML = `<div class="target-panel target-panel-empty">
      <span class="t-micro muted">${i18n.t('目标净资产')}</span>
      <button onclick="openTargetModal()" class="btn-ghost btn-xs">${i18n.t('设定目标')}</button>
    </div>`;
  }

  // sub line: 资产数 + 月收益/现金 双口径平齐展示（任一资产设置利率后出现）
  // 覆盖率差额叙述已完整收归覆盖标尺, 报头只保留收入金额与预期锚点, 不再重复叙述
  const count = state.assets.length;
  const hasRate = income.hasAnyRatedAsset(assetsInView()); // 纯函数在 logic.js（与收益 Tab 共用同一判定）
  const expectation = state.expenseExpectation || 0;
  let subText = `<span>${i18n.t('{p1} 项资产', { p1: count })}</span>`;
  if (hasRate) {
    // 两口径合计单一来源（logic.js income.sumAssetIncomes, 与收益摘要/覆盖标尺共用）
    const { monthly, cashMonthly } = income.sumAssetIncomes(assetsInView());
    if (expectation > 0) {
      subText += ` · <span class="muted">${i18n.t('预期月消费 ')}<span class="tabular t-medium text-value">${money.formatCNY(expectation)}</span></span>`;
    }
    subText += ` · <span>${i18n.t('预估月收益 ')}<span class="tabular t-medium ink-up">${money.formatCNY(monthly)}</span></span>`;
    subText += ` · <span>${i18n.t('现金收益 ')}<span class="tabular t-medium ink-accent">${money.formatCNY(cashMonthly)}</span></span>`;
  }
  if (stress.stressActive(state.stress)) {
    const origTotal = money.sumAmountCNY(ledgerAssets(), state.rates);
    const drop = stress.weightedDrop(ledgerAssets(), state.stress, state.categories);
    subText += ' · <span class="ink-accent">' +
      i18n.t('压测 {p1}', { p1: '-' + drop.toFixed(1) + '%' }) +
      i18n.t(' · 原值 ') + money.formatCNY(origTotal) + '</span>';
  }
  subEl.innerHTML = subText;
}

// ========== NET WORTH TARGET ==========
function openTargetModal() {
  document.getElementById('target-input').value = money.moneyStr(state.netWorthTarget);
  openModal('target-modal');
}
function saveTarget() {
  const v = money.parseMoneyInput(document.getElementById('target-input').value);
  if (!v || v <= 0) { toast(i18n.t('请输入有效的目标金额'), 'error'); return; }
  const hadTarget = (state.netWorthTarget || 0) > 0;
  state.netWorthTarget = v;
  saveState();
  closeModal('target-modal');
  renderAssets(); // 刷新 masthead 进度
  toast(hadTarget ? i18n.t('目标已更新') : i18n.t('目标已设置'), 'success');
}
function clearTarget() {
  showConfirm(i18n.t('确认清除目标净资产？'), () => {
    state.netWorthTarget = 0;
    saveState();
    closeModal('target-modal');
    renderAssets();
    toast(i18n.t('目标已清除'), 'success');
  });
}

function renderCategories() {
  renderCategoryCards('asset');
}

// ========== 平铺标签选择器（资产/消费表单 + 数据校验面板共用）==========
// 标签 chip 单一来源: 录入表单/校验面板的单选 picker 与读数区的多选 picker 共用同一视觉与选中态,
// 差异只在 attrs（各自的 data-* 与 onclick）与颜色函数（资产 catColor / 消费 expenseCatColor）
function tagChipHtml(catId, tag, pressed, attrs, colorFn) {
  const c = colorFn(catId, tag);
  return `<button type="button" class="tag-choice" aria-pressed="${pressed}" ${attrs}
    style="--chip-bg:${c.bg};--chip-fg:${c.fg};--chip-ring:${color.hexToRgba(c.fg, 0.28)};">${text.esc(tag)}</button>`;
}

function tagPickerHtml(cats, selectedFor, idPrefix, colorFn, opts) {
  const withLabel = !(opts && opts.hideLabel);
  return cats.map(cat => {
    const selected = selectedFor(cat) || '';
    const chips = cat.tags.map(t => tagChipHtml(
      cat.id, t, t === selected,
      `data-val="${text.esc(t)}" onclick="selectTagChoice(this)"`, colorFn)).join('');
    // id 与 data-target 由**调用方拼好的前缀 + cat.id** 组成，两者都可能来自存档（导入的 JSON）：
    // 不转义时 id 里一个双引号就截断属性并插进新标签（实测 data-eid 那条路径能执行脚本），
    // 而「前缀里的记录 id」正是最脏的那一段（记录 id 不经用户手，出问题时也最难查）。
    // 写入与查找两端都走同一个转义后的串，getElementById 才对得上。
    const hidId = text.esc(idPrefix + cat.id);
    return `<div>
      ${withLabel ? `<label class="field-label">${text.esc(cat.name)}</label>` : ''}
      <input type="hidden" id="${hidId}" value="${text.esc(selected)}">
      <div class="tag-picker" data-target="${hidId}">${chips}</div>
    </div>`;
  }).join('');
}

function selectTagChoice(btn) {
  const picker = btn.closest('.tag-picker');
  const input = picker && document.getElementById(picker.dataset.target);
  if (!input) return;
  if (input.value === btn.dataset.val) {
    input.value = '';
    picker.querySelectorAll('.tag-choice').forEach(b => b.setAttribute('aria-pressed', 'false'));
    return;
  }
  input.value = btn.dataset.val;
  picker.querySelectorAll('.tag-choice').forEach(b => b.setAttribute('aria-pressed', b === btn));
}

// 读取平铺 picker 的选中值（资产/消费两侧表单共用）：任一分类没选 → complete=false，
// 表单据此提示「请为每个分类选择标签」，不各自再写一遍收集循环。
function collectPickedTags(cats, idPrefix) {
  const tags = {};
  let complete = true;
  cats.forEach(cat => {
    const el = document.getElementById(idPrefix + cat.id);
    const val = el ? el.value : '';
    if (val) tags[cat.id] = val;
    else complete = false;
  });
  return { tags, complete };
}


// ========== ASSET CRUD ==========

// 行内金额快速编辑（免开弹窗）: 点击金额单元格 → input 替换 → Enter 提交 / Esc 取消 / 失焦提交。
// 编辑态为单例（_inlineEditId）; renderAssets 重绘前统一收尾, 避免 input 被销毁后未提交的改动丢失。
let _inlineEditId = null;

function startInlineEdit(id) {
  if (_inlineEditId === id) return; // 已在编辑该行: 点击 input 移动光标时忽略冒泡, 不触发提交
  commitInlineEdit(true); // 先收尾上一个编辑行
  const a = state.assets.find(x => x.id === id);
  // 选择器里的 id 也要转义：存档里的 id 可能带引号/尖括号（导入的 JSON），
  // 直接插进属性选择器会抛 SyntaxError 或匹配错行
  const cell = document.querySelector(`#assets-rows .asset-row[data-id="${CSS.escape(id)}"] .amount-cell`);
  if (!a || !cell) return;
  _inlineEditId = id;
  const row = cell.closest('.asset-row');
  if (row) row.classList.add('editing');
  cell.dataset.title = cell.title;
  cell.title = i18n.t('Enter 保存 · 小键盘 Enter/Tab 下一行 · Esc 取消');
  cell.innerHTML = `<input type="text" class="inline-edit-input" value="${money.moneyStr(a.amount)}" inputmode="decimal" autocomplete="off" oninput="formatMoneyInput(this)" onkeydown="onInlineEditKey(event,'${text.jsAttr(id)}')" onblur="commitInlineEdit()">`;
  const inp = cell.querySelector('input');
  if (inp) { inp.focus(); inp.select(); }
}

// 提交行内编辑。doRender=false 时仅更新 state 不重绘（renderAssets 开头调用, 重绘正在进行）;
// 值非法/不变时恢复单元格文本, 不写 storage。返回 true=可继续（成功提交或无需提交）, false=值非法中止。
function commitInlineEdit(doRender) {
  doRender = doRender !== false;
  if (!_inlineEditId) return true;
  const id = _inlineEditId;
  _inlineEditId = null; // 先清标记: Esc 取消或 input 被销毁时, 后续 onblur 不再生效
  const a = state.assets.find(x => x.id === id);
  const cell = document.querySelector(`#assets-rows .asset-row[data-id="${CSS.escape(id)}"] .amount-cell`);
  if (!a || !cell) return true;
  const row = cell.closest('.asset-row');
  if (row) row.classList.remove('editing');
  if (cell.dataset.title != null) { cell.title = cell.dataset.title; delete cell.dataset.title; }
  const inp = cell.querySelector('input');
  if (!inp) { cell.innerHTML = money.money2(a.amount); return true; } // input 已销毁（重绘前收尾）, 直接恢复
  const val = money.parseMoneyInput(inp.value);
  if (isNaN(val) || val < 0) {
    toast(i18n.t('金额无效，已恢复原值'), 'error');
    cell.innerHTML = money.money2(a.amount);
    return false;
  }
  if (val === a.amount) { cell.innerHTML = money.money2(a.amount); return true; }
  a.amount = val;
  saveState();
  if (doRender) {
    if (sortBy) {
      // 排序激活: 行位置需重排, 走完整重绘（blur 后立即点按钮的 click 可能丢失, 排序状态下少见）
      renderAssets();
    } else {
      // 用户主动提交（blur/Enter/Tab）: 不整表重绘, 只同步该格与全部派生读数
      // ——压测条/页头副行/可见图表都靠 syncDerivedReads 一处跟上，不再在这里挑几处补
      cell.innerHTML = money.money2(a.amount);
      syncDerivedReads();
    }
  }
  return true;
}

// 行内编辑键盘: 主键盘 Enter 仅保存（blur 触发保存）; 小键盘 Enter 与 Tab/Shift+Tab 同义, 保存并跳到下一/上一行;
// Esc 取消并恢复原值。键位判定下沉 logic.js 纯函数, 不在此内联区分主/副键盘分支。
function onInlineEditKey(e, id) {
  const action = ui.inlineEditKeyAction(e.key, e.code);
  if (action === 'commit') {
    e.preventDefault();
    e.stopPropagation(); // 阻止 keydown 冒泡到 cell 的 onkeydown（Enter 会 startInlineEdit, 且此时 _inlineEditId 已被 commit 清空、守卫失效, 会导致提交后立即重新进入编辑态）
    e.target.blur(); // 触发 onblur → commitInlineEdit
  } else if (action === 'cancel') {
    e.preventDefault();
    _inlineEditId = null; // 取消: 阻止 onblur 提交
    const a = state.assets.find(x => x.id === id);
    const cell = e.target.closest('.amount-cell');
    if (cell && a) {
      cell.innerHTML = money.money2(a.amount);
      const row = cell.closest('.asset-row');
      if (row) row.classList.remove('editing');
      if (cell.dataset.title != null) { cell.title = cell.dataset.title; delete cell.dataset.title; }
      cell.focus(); // 焦点还给单元格（tabindex=0）, Enter 可重新编辑 / Tab 继续
    }
  } else if (action === 'jump') {
    e.preventDefault();
    // 小键盘 Enter 的 key 同样是 'Enter'，不阻止冒泡会触发 cell 的 onkeydown → startInlineEdit(原行)，
    // 把刚跳到的下一行撤销、重进原行。Tab 一并阻止无副作用（document 层标签导航本就不处理输入框）
    e.stopPropagation();
    // 值非法时 commit 已恢复原值并返回 false: 立即重回编辑态, 不打断流式录入
    if (!commitInlineEdit(true)) { startInlineEdit(id); return; }
    const rows = document.querySelectorAll('#assets-rows .asset-row');
    let cur = null;
    for (const r of rows) { if (r.dataset.id === id) { cur = r; break; } }
    const next = cur && (e.shiftKey ? cur.previousElementSibling : cur.nextElementSibling);
    if (next && next.dataset.id) startInlineEdit(next.dataset.id);
  }
}

function openAssetModal(editId) {
  const modal = document.getElementById('asset-modal');
  const title = document.getElementById('asset-modal-title');
  const form = document.getElementById('asset-form');
  form.reset();
  document.getElementById('asset-edit-id').value = editId || '';

  if (editId) {
    title.textContent = i18n.t('编辑资产');
    const a = state.assets.find(x => x.id === editId);
    if (a) {
      document.getElementById('asset-name').value = a.name;
      document.getElementById('asset-amount').value = money.moneyStr(a.amount);
      document.getElementById('asset-currency').value = a.currency;
      document.getElementById('asset-rate-min').value = a.expectedRateMin ?? 0;
      document.getElementById('asset-rate-max').value = a.expectedRateMax ?? 0;
      document.getElementById('asset-cash-ratio').value = a.cashRatio ?? 100;
    }
  } else {
    title.textContent = i18n.t('登记资产');
  }

  const asset = editId ? state.assets.find(x => x.id === editId) : null;
  document.getElementById('asset-tags-section').innerHTML = tagPickerHtml(
    state.categories.filter(cat => cat.id !== 'currency'),
    cat => asset ? (asset.tags[cat.id] || '') : '',
    'asset-tag-', catColor);

  setScaleValue(document.getElementById('asset-cash-ratio'), 'asset-cash-ratio-readout');

  openModal('asset-modal');
}

function saveAsset(e) {
  e.preventDefault();
  const editId = document.getElementById('asset-edit-id').value;
  const name = document.getElementById('asset-name').value.trim();
  const amount = money.parseMoneyInput(document.getElementById('asset-amount').value);
  if (isNaN(amount) || amount < 0) { toast(i18n.t('请输入有效的金额'), 'error'); return; }
  const currency = document.getElementById('asset-currency').value;

  // 利率: 只有输入框真正为空才用另一值补齐; 0 是合法的利率下限, 不能当空值吞掉
  // （否则 0-5% 会被折叠成 5-5%，且「只填 min 留空 max」会先被校验拒绝）
  const minStr = document.getElementById('asset-rate-min').value.trim();
  const maxStr = document.getElementById('asset-rate-max').value.trim();
  const rateMin = minStr === '' ? NaN : parseFloat(minStr);
  const rateMax = maxStr === '' ? NaN : parseFloat(maxStr);
  let finalMin = isNaN(rateMin) ? rateMax : rateMin;
  let finalMax = isNaN(rateMax) ? rateMin : rateMax;
  if (isNaN(finalMin)) finalMin = 0;
  if (isNaN(finalMax)) finalMax = 0;

  if (finalMin > finalMax) {
    toast(i18n.t('最低利率不能高于最高利率'), 'error');
    return;
  }

  const cashRatioStr = document.getElementById('asset-cash-ratio').value.trim();
  let cashRatio = cashRatioStr === '' ? 100 : parseFloat(cashRatioStr);
  if (!isFinite(cashRatio)) cashRatio = 100;
  cashRatio = Math.min(100, Math.max(0, cashRatio));

  const tags = { currency };
  const picked = collectPickedTags(
    state.categories.filter(cat => cat.id !== 'currency'), 'asset-tag-');
  Object.assign(tags, picked.tags);

  if (!picked.complete) {
    toast(i18n.t('请为每个分类选择标签'), 'error');
    return;
  }

  if (editId) {
    const idx = state.assets.findIndex(a => a.id === editId);
    if (idx >= 0) {
      const updated = { ...state.assets[idx], name, amount, currency, tags, expectedRateMin: finalMin, expectedRateMax: finalMax, cashRatio };
      delete updated.expectedRate;
      state.assets[idx] = updated;
    }
  } else {
    state.assets.push({ id: genId(), name, amount, currency, tags, expectedRateMin: finalMin, expectedRateMax: finalMax, cashRatio });
  }

  saveState();
  renderAssets();
  closeModal('asset-modal');
  toast(editId ? i18n.t('资产已更新') : i18n.t('资产已登记'), 'success');
}

function editAsset(id) {
  openAssetModal(id);
}

function setCashRatioPreset(v) {
  const el = document.getElementById('asset-cash-ratio');
  el.value = String(v);
  setScaleValue(el, 'asset-cash-ratio-readout');
}

function onCashRatioInput() {
  setScaleValue(document.getElementById('asset-cash-ratio'), 'asset-cash-ratio-readout');
}

function deleteAsset(id) {
  showConfirm(i18n.t('确认删除该资产？'), () => {
    state.assets = state.assets.filter(a => a.id !== id);
    saveState();
    renderAssets();
    toast(i18n.t('已删除'), 'success');
  });
}


// 图表文字/线条随主题取色（ECharts canvas 不识别 CSS 变量, 需读取计算后的值）
// 注：color.CATEGORY_PALETTE（旭日图 / 堆叠柱调色板）已迁移至 logic.js，浏览器下由全局注入，逻辑与单测共用同一份。
const TOOLTIP_CSS = 'border-radius:6px;padding:10px 14px;box-shadow:0 6px 18px var(--shadow-lift);';
// ECharts canvas 不认 CSS 变量，字体族只能以字面量传给各图；集中一处，改字族只改这里。
const CHART_FONT = '"IBM Plex Mono", monospace';

// ECharts 按需加载：默认（消费）页不画图，首屏不必解析执行整包图表库。
// 脚本随仓分发（vendor/echarts.min.js），不再走外部 CDN——慢网/离线也能渲染，
// 首次进图表 Tab 不再卡在 1MB 下载上。失败只提示一次并允许下次重试。
// 容器可见性由 chartApply 在 await 之后判定：加载期间可能已经切走，隐藏容器不得 init。
let echartsLoading = null;
function ensureEChartsReady() {
  if (window.echarts) return Promise.resolve(true);
  if (!echartsLoading) {
    echartsLoading = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'vendor/echarts.min.js';
      s.onload = () => (window.echarts ? resolve() : reject(new Error('echarts-missing')));
      s.onerror = () => reject(new Error('echarts-load-failed'));
      document.head.appendChild(s);
    }).then(() => true, () => {
      echartsLoading = null; // 失败允许下次重试（并发调用共用同一次提示）
      toast(i18n.t('图表组件加载失败'), 'error');
      return false;
    });
  }
  return echartsLoading;
}
// ========== 图表宿主：五张图共用同一段生命周期 ==========
// 宿主守四条：按需加载 / 容器不可见不 init / init 后立刻登记尺寸 / 换数据前清强调态；监听器只在 init 注册一次。
function chartSlot(get, set) {
  return { get: get, set: set };
}

// 桑基图只在**首次**绘制播揭幕动画：ECharts 5 的 SankeyView 靠 `!this._data` 决定要不要挂
// 揭示用的 clipPath，下钻/返回复用同一个视图（notMerge=true 也不重建它），于是「点右边构成 /
// 返回」没有动画。清一次实例（监听与尺寸观察都留在实例上）再 setOption 会重建视图，每次都重放。
function isSankeyOption(option) {
  return ((option && option.series) || []).some(s => s && s.type === 'sankey');
}

// 桑基明细全列出来时图纸要长高（见 logic.js sankeyHeight）；切回旭日恢复 1:1 方图。
function syncChartCanvasHeight(chartEl, sankey) {
  const canvas = chartEl && chartEl.closest ? chartEl.closest('.chart-canvas') : null;
  if (!canvas) return;
  if (!sankey) { canvas.style.removeProperty('height'); return; }
  const w = chartEl.clientWidth || canvas.clientWidth || 520;
  canvas.style.height = chartData.sankeyHeight(sankey, w) + 'px';
}

async function chartApply(spec) {
  const hadChart = !!spec.slot.get();
  let chart = spec.slot.get();
  if (!chart) {
    if (!(await ensureEChartsReady())) return null;
    // 等库期间可能已切走：隐藏/未布局容器不得 init（0 尺寸实例做废）；
    // 回来时 switchTab 会重新渲染。
    if (!spec.el.clientWidth || !spec.el.clientHeight) return null;
    chart = spec.slot.get(); // 并发调用可能已经建好
    if (!chart) {
      chart = echarts.init(spec.el);
      observeChartSize(chart);
      spec.slot.set(chart);
      if (spec.wire) spec.wire(chart);
    }
  }
  chart.dispatchAction({ type: 'downplay' });
  if (hadChart && isSankeyOption(spec.option)) chart.clear();
  // 容器刚被换过高度（桑基/旭日互换）时先同步 resize：ResizeObserver 晚一帧，
  // 迟了这一步 setOption 仍按旧高度布局，下一帧又要重排一次。
  if (chart.getWidth && chart.getHeight && spec.el.clientWidth && spec.el.clientHeight &&
      (chart.getWidth() !== spec.el.clientWidth || chart.getHeight() !== spec.el.clientHeight)) chart.resize();
  // 图表动画也进节奏系统（真库不认 prefers-reduced-motion）；判据在 logic.js chart.motion，这里只喂 CSS token。
  // 不能写 chart.motion：本函数的局部 chart 是 ECharts 实例（实翻过：整页图表全灭）。
  const mo = motion.chartMotion(
    parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--mo-mid')) || 0.25,
    _reduceMotion
  );
  // 桑基 series 自带 animationDuration: 1000 / easing linear（会盖过顶层 mo）。
  // 只把「开/关」与缓动写进 series：旭日实际跑的也是 series 默认的 1000ms（顶层 mo 的 250ms
  // 被 series 默认盖住），桑基若改成 250ms 会明显比臆图快一截（用户实测）。两边同为 1s + cubicOut。
  const option = Object.assign({}, spec.option, mo);
  if (isSankeyOption(spec.option)) {
    const over = {};
    if ('animation' in mo) over.animation = mo.animation;
    if ('animationEasing' in mo) over.animationEasing = mo.animationEasing;
    option.series = (spec.option.series || []).map(s => (s && s.type === 'sankey') ? Object.assign({}, s, over) : s);
  }
  chart.setOption(option, true);
  return chart;
}


function showChartOrEmpty(chartEl, emptyEl, show) {
  const stage = chartEl.closest ? chartEl.closest('.chart-stage') : null;
  chartEl.style.display = show ? '' : 'none';
  if (stage) stage.style.display = show ? '' : 'none';
  emptyEl.style.display = show ? 'none' : '';
}

// 分布图右侧构成清单（旭日与桑基共用）：数据与占比口径在 logic.js，这里只管 DOM。
// total 必须与 tooltip 是同一个变量；悬停清单行高亮对应扇区/节点——两栏是同一张量表。
// sankey 非空时悬停高亮用桑基节点下标（index 在 sankey.nodes 里），不再走旭日的扁树下标。
function renderSunburstLegend(elId, data, total, chartObj, sankey) {
  const el = document.getElementById(elId);
  if (!el) return;
  const selected = sunburstLegendSel[elId] || null;
  const rows = chartData.sunburstLegendRows(data, total, selected);
  // 选中态在当前数据里已不存在（换了分类维度/月份，或那个分类被删）→ 顺势清掉。
  // 只靠 chartData.sunburstLegendRows 回落是不够的：状态会一直卡着，等用户切回一个恰好含同名分类的
  // 维度时就会莫名其妙地「又是下钻态」（像见了鬼）。
  // 不在当前数据里就归零（一行写完：两个分支各写一次会让「选中态写入点」难以数清）
  const atTop = !selected || !data.some(n => n && n.name === selected);
  sunburstLegendSel[elId] = atTop ? null : selected;
  if (rows.length === 0) {
    el.innerHTML = '';
    return;
  }
  // 色块直接取数据节点自带的 itemStyle.color——那就是扇区的颜色（chartData.buildSunburstData 一处写入）。
  // **不能**按「分类在 data 里的下标」重算色板：下钻时 data 已被裁成单个分类，
  // 下标恒为 0，于是 HKD（绿）的色块会变成 CNY 的红色（真实浏览器实测）。
  const nodeOf = (r) => {
    if (atTop) return data[r.idx];
    const parent = data.find(n => n && n.name === r.path[0]);
    const kids = parent && Array.isArray(parent.children) ? parent.children : [];
    return kids[r.idx];
  };
  const swatchOf = (r) => {
    const n = nodeOf(r);
    return (n && n.itemStyle && n.itemStyle.color) || 'transparent';
  };
  // 悬停高亮的 dataIndex：旭日是扁树下标；桑基是节点在 sankey.nodes 里的下标
  // （根=0、分类=c{idx}、明细=c0-{idx}——与 buildSankeyData 的命名同一口径）。
  const hoverIndexOf = (r) => {
    if (!sankey) {
      return chartData.sunburstNodePath(data, atTop ? r.idx : data.findIndex(n => n && n.name === r.path[0]), atTop ? null : r.idx);
    }
    const key = atTop ? 'c' + r.idx : 'c0-' + r.idx;
    const i = (sankey.nodes || []).findIndex(n => n && n.name === key);
    return i >= 0 ? i : null;
  };
  el.innerHTML = rows.map((r) => {
    const flat = hoverIndexOf(r);
    // 只有顶层行会带你去别处（下钻），故只有它给可点语义。
    // 明细行随鼠标高亮扇区是「看着这里」而不是导航，不必占 Tab 序——
    // 可点就要键盘可达，不可点就不该抢焦点。
    const hit = atTop
      ? ` class="chart-legend-row row-hit" tabindex="0" role="button"` +
        ` onkeydown="if(ui.activateKeyAction(event.key)){event.preventDefault();drillSunburst('${elId}','${text.jsAttr(r.name)}');}"`
      : ' class="chart-legend-row"';
    return `<div${hit} data-idx="${r.idx}" data-flat="${flat === null ? '' : flat}" data-top="${atTop ? '1' : ''}"` +
      ` data-name="${text.esc(r.name)}" title="${text.esc(r.name)}">` +
      `<span class="chart-legend-swatch" style="background:${swatchOf(r)}"></span>` +
      `<span class="chart-legend-name">${text.esc(r.name)}</span>` +
      `<span class="chart-legend-amt tabular">${money.formatCNY(r.value)}</span>` +
      `<span class="chart-legend-pct tabular">${r.pct}%</span></div>`;
  }).join('');
  // 顶部标题：选中后换成一个返回条，否则用户不知道自己在哪一层、也回不去
  const head = document.getElementById(elId + '-head');
  if (head) {
    head.innerHTML = atTop
      ? '<span class="meta-label muted">' + i18n.t('构成') + '</span>'
      : `<button type="button" class="legend-back" data-back="1">${i18n.t('‹ 全部分类')}</button>` +
        `<span class="legend-scope">${text.esc(selected)}</span>`;
  }
  // 悬停联动用事件委派挂在容器上（行数随分类变，逐行挂监听会随重绘越积越多）
  const at = (e) => {
    const row = e.target.closest ? e.target.closest('.chart-legend-row') : null;
    return row ? { flat: row.dataset.flat === '' ? null : +row.dataset.flat } : null;
  };
  el.onmouseover = (e) => { const a = at(e); if (a && a.flat !== null && chartObj) chartObj.dispatchAction({ type: 'highlight', seriesIndex: 0, dataIndex: a.flat }); };
  el.onmouseout = (e) => { const a = at(e); if (a && a.flat !== null && chartObj) chartObj.dispatchAction({ type: 'downplay', seriesIndex: 0, dataIndex: a.flat }); };
  // 点击行：顶层行 → 下钻到该分类；明细行 → 只高亮（不再往下，sunburst 只有两层）
  el.onclick = (e) => {
    const row = e.target.closest ? e.target.closest('.chart-legend-row') : null;
    if (!row) return;
    drillSunburst(elId, row.dataset.top ? row.dataset.name : (sunburstLegendSel[elId] || null));
  };
  if (head) head.onclick = (e) => { if (e.target.dataset && e.target.dataset.back) drillSunburst(elId, null); };
}

// 旭日图「选中分类」状态：按清单容器各存一份，存名字不存下标（换维度后下标会指向别的分类）。
// 这是图的唯一视图状态——不让 ECharts 用 nodeClick 自己维护 viewRoot（两套状态 = 「返回了但图没回来」）。
let sunburstLegendSel = {};

// 选中某分类（null = 回到全部分类）。唯一入口：图上扇区点击与清单行点击都走这里。
// 选中既改清单内容、也改图的数据——两者都由渲染函数从选中态派生，不存在「只改一边」。
// 重绘回调按清单容器登记（三个图各一份）：用一个全局回调会被后注册的那张图覆盖掉，
// 点 A 图的清单却刷了 C 图。回调是**整个渲染函数**（清单 + setOption），否则图不会跟着下钻。
const sunburstRerender = {};

function drillSunburst(elId, catName) {
  const next = catName || null;
  if ((sunburstLegendSel[elId] || null) === next) return;
  sunburstLegendSel[elId] = next;
  const fn = sunburstRerender[elId];
  if (typeof fn === 'function') fn();
}

// 扇区点击 → 选中该分类（点内环分类即返回全部）；三张旭日图共用这一处接线，只在 init 时注册一次。
// 判层级用 treePathInfo，不拿 dataIndex 反推（它是扁平树下标，会差一）。
function wireSunburstDrill(chartObj, elId) {
  if (!chartObj) return;
  chartObj.on('click', (p) => {
    // 桑基：点中间列分类节点下钻，再点一次返回全景（与旭日扇区同一口径）；
    // 根节点（100%）与最右列明细都不进——旭日也只有内/外环那一层可点。
    if (p && p.seriesType === 'sankey' && p.dataType === 'node') {
      const d = p.data || {};
      if (d.depth !== 1 || !d.display) return;
      drillSunburst(elId, d.display === (sunburstLegendSel[elId] || null) ? null : d.display);
      return;
    }
    const path = p.treePathInfo || [];
    const node = path[1];
    if (path.length !== 2 || !node) return;
    drillSunburst(elId, node.name === sunburstLegendSel[elId] ? null : node.name);
  });
}

// 分布图总数（资产/消费旭日图共用）：旭日图只给各部分占比，这里补一个「当前筛选」的合计。
// 与 showChartOrEmpty 同判据——空态时一并收起，否则会留下一个孤零零的数字压在空态提示上。
function renderChartTotal(el, value) {
  if (!el) return;
  el.textContent = money.formatCNY(value);
  el.style.display = '';
}

function hideChartTotal(el) {
  if (el) el.style.display = 'none';
}

function chartMoneyLabel(value, el) {
  if (!el || el.clientWidth >= 560) return money.formatCNY(Number(value) || 0);
  return (monthGrid.shortCNY(value) || '¥0').replace('¥', '');
}

function chartTheme() {
  const cs = getComputedStyle(document.documentElement);
  const v = n => (cs.getPropertyValue(n) || '').trim();
  return {
    fg: v('--fg') || '#211b10',
    muted: v('--muted') || '#786a46',
    line: v('--rule') || '#d8cbab',
    split: v('--bg-2') || '#efe8d6',
    card: v('--card') || '#fffcf3',
    accent: v('--accent') || '#b4841a',
    down: v('--down') || '#982f3a',
  };
}

function chartTooltipBase(th) {
  return {
    trigger: 'item',
    backgroundColor: th.card,
    borderColor: th.line,
    borderWidth: 1,
    textStyle: { color: th.fg, fontFamily: CHART_FONT, fontSize: 12 },
    extraCssText: TOOLTIP_CSS,
  };
}

// 堆叠柱底座（历史净值/消费趋势共用）：mode='percent' 时 y 轴固定 0~100。
// legendData 控图例顺序，legendSelected 回灌隐藏态——切模式/主题/汇率刷新不丢用户的图例选择。
function barChartBase(th, dates, mode, legendData, legendSelected) {
  return {
    backgroundColor: 'transparent',
    legend: Object.assign(
      {
        show: true, type: 'scroll', bottom: 0,
        textStyle: { color: th.fg },
        pageTextStyle: { color: th.muted, fontFamily: CHART_FONT, fontSize: 11 },
        pageIconColor: th.fg,
        pageIconInactiveColor: th.line,
        pageIconSize: 11,
      },
      legendData ? { data: legendData } : {},
      legendSelected && Object.keys(legendSelected).length ? { selected: legendSelected } : {}),
    grid: { left: '3%', right: '4%', bottom: '22%', top: '10%', containLabel: true },
    xAxis: { type: 'category', data: dates, axisLine: { lineStyle: { color: th.line } }, axisLabel: { color: th.muted, fontFamily: CHART_FONT, fontSize: 11 } },
    yAxis: mode === 'percent'
      ? { type: 'value', max: 100, axisLabel: { color: th.muted, fontFamily: CHART_FONT, fontSize: 11, formatter: '{value}%' }, splitLine: { lineStyle: { color: th.split } } }
      : { type: 'value', axisLabel: { color: th.muted, fontFamily: CHART_FONT, fontSize: 11, formatter: v => v.toLocaleString('zh-CN', {minimumFractionDigits:0, maximumFractionDigits:0}) }, splitLine: { lineStyle: { color: th.split } } },
  };
}

// 堆叠柱系列样式（历史净值 / 消费趋势共用，原先两处逐字重复）：
// 颜色按标签在分类中的原始下标取色，保持稳定不随排序变化；focus/blur 也同一套。
function barSeriesStyle(cat, tag) {
  const pal = color.categoryPalette(cat, tag);
  return {
    name: tag, type: 'bar', stack: 'total',
    itemStyle: { color: pal.base },
    emphasis: { focus: 'self' },
    blur: { itemStyle: { opacity: 0.2 } },
  };
}

// 堆叠柱点击下钻接线单一来源（历史净值/消费趋势共用，原先两处内联 handler 各自漂移）：
// metaGetter() 返回当前渲染上下文 { catId, months, tags }（图表未就绪/早退时返回 null）；
// 点击色块按 seriesIndex→标签、dataIndex→月份 反查后回调 openSegment(month, catId, tag)。
// TOTAL_SERIES_NAME 为消费趋势透明合计承载系列（其 markLine 点击同源），统一忽略；历史图无此系列，无害
const TOTAL_SERIES_NAME = '__total__';
function wireStackedBarDrill(chartObj, metaGetter, openSegment) {
  chartObj.on('click', p => {
    if (p.seriesName === TOTAL_SERIES_NAME) return;
    const meta = metaGetter();
    if (!meta) return;
    const tag = meta.tags[p.seriesIndex];
    const month = meta.months[p.dataIndex];
    if (tag == null || !month) return;
    openSegment(month, meta.catId, tag);
  });
}

// 对比弹窗顶部「总变动」hero + 上下文行（资产快照对比 / 消费月对比共用，原先两段逐字重复）。
// goodWhenUp=true 时上涨绿（资产净值），false 时上涨红（消费支出），与 compareColor/momCompareHtml 同语义
function renderCompareHero(heroEl, ctxEl, diff, baseTotal, compTotal, baseLabel, compLabel, goodWhenUp) {
  const up = diff >= 0;
  const sign = up ? '+' : '-';
  if (diff === 0) {
    heroEl.style.color = 'var(--muted)';
    heroEl.innerHTML = `±${money.formatCNY(0)} (0.00%)`;
  } else {
    const pct = baseTotal > 0
      ? `<span class="muted" style="font-family:'IBM Plex Mono',monospace;font-size:14px;font-weight:400;"> (${sign}${(Math.abs(diff) / baseTotal * 100).toFixed(2)}%)</span>`
      : '';
    heroEl.style.color = compareColor(diff, goodWhenUp);
    heroEl.innerHTML = `${up ? '▲' : '▼'} ${sign}${money.formatCNY(Math.abs(diff))}${pct}`;
  }
  ctxEl.textContent = `${baseLabel} ${money.formatCNY(baseTotal)} → ${compLabel} ${money.formatCNY(compTotal)}`;
}

// 对比表「变动 %」单元格（资产快照对比 / 消费月对比共用）：无基数 —、零变动 0.00%、否则带符号着色
function cmpPctCell(d, p, colorFn) {
  const s = d >= 0 ? '+' : '';
  return p == null ? '<span class="muted">—</span>'
    : d === 0 ? '<span class="muted">0.00%</span>'
    : `<span class="tabular" style="color:${colorFn(d)};">${s}${p.toFixed(1)}%</span>`;
}

// 对比差额条：零线在正中间，涨往右、跌往左，一眼看出方向。半宽口径走 logic.js 单一来源；
// 精确 ±¥ 仍由骨架写在条上方，条只负责相对关系，不替代读数。
function cmpBar(d, maxAbs, colorFn) {
  const m = ui.cmpDeltaBarModel(d, maxAbs);
  if (m.side === 'none') return '';
  return `<div class="cmp-bar-track"><div class="cmp-bar cmp-bar-${m.side}" style="width:${m.width}%;background:${colorFn(d)};"></div><span class="cmp-bar-axis"></span></div>`;
}

// 趋势列表/历史净值行的「带符号小条」：同一零轴语言缩到一行里，精确金额仍在旁边文字中。
// 与 cmpBar 共用 cmpDeltaBarModel，不另算符号与宽度。
function cmpMiniBar(d, maxAbs, colorFn) {
  const m = ui.cmpDeltaBarModel(d, maxAbs);
  if (m.side === 'none') return '';
  return `<span class="cmp-mini-track"><span class="cmp-mini cmp-mini-${m.side}" style="width:${m.width}%;background:${colorFn(d)};"></span><span class="cmp-bar-axis"></span></span>`;
}

// ========== 弹窗：原生 <dialog> 的开关与收尾 ==========
// 平台给：顶层叠放、背景 inert、Tab 关在弹窗里、Esc 与返回手势、关闭后把焦点还给打开它的控件。
// 页面给：打开时焦点落在哪个框（data-autofocus / 跳过日期框，见 openModal）、
// 关闭后的收尾（台灯重判、便条容器回家）、以及「撤销式关闭」要跑的取消语义（见 onModalDismiss）。
// 弹窗内可聚焦元素：只为了「打开时把焦点放到第一个该填的框」。
// 为什么过滤 offsetParent：被 CSS 隐藏/折叠的控件仍在 DOM 里，focus() 上去等于把焦点丢出弹窗。
function modalFocusables(modal) {
  if (!modal) return [];
  const sel = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  return [...modal.querySelectorAll(sel)].filter(el => el.offsetParent !== null || el === document.activeElement);
}

// 「最上层弹窗」的唯一判据：顶层（top layer）的叠放次序就是 showModal() 的次序，
// 与 DOM 次序无关——故打开次序自己记，它就是「还有几层开着」的唯一真相。
const OPEN_MODALS = [];
function openModalStack() {
  return OPEN_MODALS.filter((m) => m.open);
}
function topModal() {
  const open = openModalStack();
  return open[open.length - 1] || null;
}

function openModal(id) {
  const modal = document.getElementById(id);
  // 已经开着就只再放一次焦点，不入第二次次序表：重复入表会让「最上层」指错。
  if (!modal.open) {
    OPEN_MODALS.push(modal);
    // showModal() 自带一次初始聚焦：它落在「树序最前的可聚焦元素」上。每个弹窗的标题都带了
    // tabindex="-1"，于是那一次落在标题（顶部）——不滚动、也不碰日期框的「聚焦即展开」。
    // 真正的落点由下面那段决定。
    modal.showModal();
    __modalOpenedAt = performance.now();
  }
  syncModalLayer();
  // 焦点必须搬进弹窗：留在背后的话读屏器还在读背景内容。
  // 优先落在第一个表单控件上——弹窗多半是「填个表」（焦点直接放到可输入处最省一步）；
  // 没有表单控件时退到第一个可聚焦元素（如设置弹窗的分段按钮）。
  const list = modalFocusables(modal);
  // 跳过被日期选择器接管的输入框（`_flatpickr` 是它挂上去的实例）：flatpickr 默认
  // **聚焦即展开**，把焦点放到日期框上会让日历自己弹出来。用户点「复制」时想要的是
  // 「表单打开、日期默认今天」，不是「先弹一个日历给我」。日期框仍然可点、可键盘进入。
  const isPickerHost = (el) => !!el._flatpickr;
  // 参数类控件挂 data-no-autofocus：它们不是「打开这层弹窗要填的东西」，抢走焦点会把
  // 整层滚到底部（实测：设置里多一个天数输入框后，一按「设置」就跳到最下面，
  // 顶部的语言/外观被顶出视口）。表单弹窗的文本框不受影响。
  const isAutoFocusable = (el) => !isPickerHost(el) && !el.hasAttribute('data-no-autofocus');
  // 标题挂 data-autofocus 的弹窗（设置）：打开时焦点落在标题上，不落进任何输入框。
  // 设置里第一个输入框是「导出密钥」，一开面板就进密码框既容易误输入，焦点环也在页面中部；
  // 键盘用户从标题按一次 Tab 就到第一个控件（语言），顺序仍然清楚。
  const preferred = modal.querySelector('[data-autofocus]');
  const firstField = list.find(el => el.matches('input, select, textarea') && isAutoFocusable(el));
  const target = preferred || firstField || list.find(isAutoFocusable) || list[0];
  // preventScroll 是必需的：弹窗正文自带 overflow-y:auto，焦点落到最底部的「关闭」会把长表滚到最后一行。
  if (target) target.focus({ preventScroll: true });
}

// 日期选择器的日历是库自己挂到 body 下的绝对定位层。原生弹窗把 body 的其余部分挡在模态之外
// （实测：连顶层里的 popover 也点不到、渲染在遮罩之下），所以日历必须挂进当前这层 dialog。
// 代价是它的定位基准从文档原点变成了视口原点（dialog 是 fixed）：库写的是文档坐标，
// 要减掉当前滚动量（弹窗开着时页面不会滚，减一次就够）。库每次重定位前都发
// onPreCalendarPosition，在那里排一帧修正——打开与窗口缩放两条路都盖到。
function pickerInDialog(modalId) {
  const fix = (inst) => {
    const c = inst && inst.calendarContainer;
    if (!c || !c.style.top) return;
    c.style.top = parseFloat(c.style.top) - window.pageYOffset + 'px';
    if (c.style.left) c.style.left = parseFloat(c.style.left) - window.pageXOffset + 'px';
  };
  return {
    appendTo: document.getElementById(modalId),
    onPreCalendarPosition: (dates, str, inst) => requestAnimationFrame(() => fix(inst)),
  };
}

function closeModal(id) {
  const modal = document.getElementById(id);
  // 关一个本来就关着的：不重复跑收尾（close 事件不会发，清了叠层次序表就错位）
  if (!modal || !modal.open) return;
  modal.close();
}

// 每一层关闭后都走这里（包括平台自己关的 Esc / 点遮罩空白），故只有一个同步点。
// 便条容器必须跟着顶层走：留在 body 下会被遮罩压住——弹窗里校验失败的提示会变成
// 「隔着磨砂的一行字」（实测：原生弹窗把其余一切挡在它下面，连顶层里的 popover 也点不到）。
function syncModalLayer() {
  if (!openModalStack().length) OPEN_MODALS.length = 0; // 全关了就不留过期引用
  const area = document.getElementById('toast-area');
  const host = topModal() || document.body;
  if (area && area.parentElement !== host) host.appendChild(area);
  syncLamp();
}

// 「这次按下的手势是不是打开弹窗的那一次」：用按下时刻比弹窗打开时刻，不用时间窗口。
// 指针抬起前的收尾（click / 点遮罩）于是不会被当成「用户要关它」——不管按了多久。
// 平台的顺序是 pointerdown → cancel → pointerup，故 cancel 到达时这次按下还在（没被清掉）。
let __modalOpenedAt = 0;
let __pressAt = null;
document.addEventListener('pointerdown', () => { __pressAt = performance.now(); }, true);
document.addEventListener('pointerup', () => { __pressAt = null; }, true);
document.addEventListener('pointercancel', () => { __pressAt = null; }, true);

// 撤销式关闭的唯一出口。cancel = 平台在关之前先问一句（Esc / 点遮罩空白 / 手机返回手势都走这条），
// 我们在这里接上本项目的「取消」语义；preventDefault 后再显式关闭，让「关」只有一条路。
function onModalDismiss(e) {
  e.preventDefault();
  // 自动弹窗守卫窗内的关窗是长按抬手的余波（pointerup 变成 click 打在遮罩上），不算用户要关
  if (__autoOpenedAt !== null && !ui.autoOpenGuard(performance.now() - __autoOpenedAt)) return;
  // 弹窗是在**这次按下期间**冒出来的：抬手指的那一下不是「点了遮罩」（用户可能还在按着）
  if (__pressAt !== null && __pressAt <= __modalOpenedAt) return;
  const id = e.target.id;
  if (id === 'confirm-modal') confirmCancel(); // 统一走 confirmCancel：关闭 + 清空 _confirmCallback
  else if (id === 'asset-gate-modal') cancelAssetGate(); // 点遮罩 = 放弃本次（与 Esc 同一条出口）
  else if (id === 'pass-modal') cancelPassImport();
  else closeModal(id);
}

// closedby 在 Safari 缺失（属渐进增强，不 polyfill）：那里只丢「点遮罩空白」这一条。
// 指南给的兜底：按下与抬起都必须在盒子外——从弹窗里按下、拖到外面松手不算点了遮罩。
// 判据看坐标而不是 event.target：dialog 自己的内边距与子元素间隙也是它自己的 target。
if (!('closedBy' in HTMLDialogElement.prototype)) {
  const outside = (e, d) => {
    const r = d.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  document.querySelectorAll('dialog[closedby="any"]').forEach((d) => {
    let pressedOutside = false;
    d.addEventListener('pointerdown', (e) => { pressedOutside = outside(e, d); });
    d.addEventListener('pointerup', (e) => {
      if (pressedOutside && outside(e, d)) onModalDismiss({ target: d, preventDefault() {} });
    });
  });
}

// cancel / close 都不冒泡：加载期给每个弹窗各挂一次（弹窗是静态骨架，不会后加）。
document.querySelectorAll('dialog.modal-overlay').forEach((d) => {
  d.addEventListener('cancel', onModalDismiss);
  d.addEventListener('close', syncModalLayer);
});

// ========== SHARED HELPERS ==========
// 旭日图 tooltip 内容单一来源（三图共用）：名称与标签路径来自用户输入，必须 text.esc（renderMode 是 html）。
function sunburstTooltipContent(p, th, total, opts) {
  opts = opts || {};
  const pct = money.pctStr(p.value, total);
  const arrow = p.treePathInfo && p.treePathInfo.length > 2
    ? text.esc(p.treePathInfo[1].name) + ' › '
    : '';
  const amount = (opts.prefix ? opts.prefix + ' ' : '') + money.formatCNY(p.value);
  return `<b>${arrow}${text.esc(p.name)}</b><br/><span style="color:${th.muted}">${amount} · ${opts.pctLabel || ''}${pct}%</span>`;
}

function sankeyTooltipContent(p, th, sankey) {
  const node = sankey && Array.isArray(sankey.nodes) ? sankey.nodes.find(n => n && n.name === (p && p.name)) : null;
  if (!node) return '';
  const name = node.depth === 0 ? i18n.t('合计') : text.esc(node.display);
  const head = node.depth === 2 && node.parent ? text.esc(node.parent) + ' › ' + name : name;
  const pct = node.depth === 0 ? '100' : node.pct;
  return `<b>${head}</b><br/><span style="color:${th.muted}">${money.formatCNY(node.value)} · ${i18n.t('占比 ')}${pct}%</span>`;
}

function buildSankeyOption(sankey, tooltipFormatter, chartW) {
  const th = chartTheme();
  const meta = {};
  (sankey.nodes || []).forEach(n => { meta[n.name] = n; });
  // 名称格宽按图纸宽度算：中列标签到右列节点只剩 plot/2 - nodeWidth，
  // 留给序号最长「100.0%」约 40px 与两段间隙，否则窄屏上中列与右列标签会贴到一起
  const w = Number(chartW) > 0 ? Number(chartW) : 520;
  const labelFont = w < 480 ? 9 : 11;
  const labelWidth = Math.max(28, Math.min(80, Math.round(w * 0.32 - labelFont * 5.7)));
  // 每个节点都要写名称 + 占比（再小的项也不藏，用户要求）；节点间距留出一行字高，
  // 小节点标签才不会叠在一起（图纸高度由 syncChartCanvasHeight → sankeyHeight 按节点数拉长）。
  const nodeGap = labelFont + 4;
  const labelOf = (p) => {
    const n = meta[p && p.name];
    if (!n) return (p && p.name) || '';
    if (n.depth === 0) return n.display;
    // 最右列后面没有下一列压着，可比中列多占用约一个字宽
    const width = n.depth === 2 ? Math.min(80, labelWidth + Math.round(labelFont * 1.3)) : labelWidth;
    return text.truncateLabel(n.display, labelFont, width) + ' ' + n.pct + '%';
  };
  return {
    backgroundColor: 'transparent',
    tooltip: { ...chartTooltipBase(th), formatter: tooltipFormatter },
    series: [{
      type: 'sankey',
      left: '4%', right: '32%', top: '4%', bottom: '4%',
      nodeWidth: 12, nodeGap, layoutIterations: 0,
      emphasis: { focus: 'adjacency' },
      label: { position: 'right', color: th.fg, fontFamily: CHART_FONT, fontSize: labelFont, formatter: labelOf },
      lineStyle: { color: 'gradient', opacity: 0.24, curveness: 0.5 },
      data: (sankey.nodes || []).map(n => ({
        // display 随节点带进 ECharts：点击事件里的 p.data 只有原始数据项，没有它就只能拿到 c1 这种 id
        name: n.name, display: n.display, depth: n.depth, value: n.value,
        itemStyle: { color: n.color || (n.depth === 0 ? th.fg : th.muted), borderWidth: 0 },
      })),
      links: sankey.links || [],
    }],
  };
}

function buildSunburstOption(data, tooltipFormatter) {
  const th = chartTheme();
  return {
    backgroundColor: 'transparent',
    series: [{
      type: 'sunburst',
      data: data,
      radius: ['12%', '97%'],
      sort: null,
      // 关掉 ECharts 原生下钻（默认 'rootToNode'）：它会维护自己的 viewRoot，
      // 与清单的选中态构成两套视图状态——「‹ 全部分类」只清了清单、图仍停在下钻层
      // （用户实测：返回全景后图上还是某个分类的值）。下钻改由选中态派生数据（chartData.sunburstDrillView）。
      nodeClick: false,
      emphasis: { focus: 'ancestor' },
      // 字色**不在这一层写**：层级 label 的函数型 color 在 ECharts 5 的 sunburst 上
      // 不保证逐节点求值（实测内环退回默认黑字，HKD 深底黑字只有 2.15:1）。
      // 改由 chartData.buildSunburstData 写在节点 label.color 上——确定生效，且色与字同表可单测。
      levels: [
        {},
        {
          r0: '12%', r: '50%',
          itemStyle: { borderWidth: 2, borderColor: th.card },
          label: { rotate: 'tangential', fontSize: 13, fontWeight: 600, fontFamily: CHART_FONT,
            minAngle: 12, // 扇区小于 12°(≈3.3%) 时隐藏标签
            formatter: function(p) { return text.truncateLabel(p.name, 13, 132); }
          }
        },
        {
          r0: '50%', r: '88%',
          itemStyle: { borderWidth: 1, borderColor: th.card },
          label: { rotate: 'radial', fontSize: 11, fontFamily: CHART_FONT,
            minAngle: 8, // 扇区小于 8°(≈2.2%) 时隐藏标签
            formatter: function(p) { return text.truncateLabel(p.name, 11, 96); }
          }
        }
      ]
    }],
    tooltip: { ...chartTooltipBase(th), formatter: tooltipFormatter }
  };
}

// 分类基础色（pill 配色）：数据源在 logic.js color.CATEGORY_COLORS——「配色 × 插值点都达 AA」要能单测（曾在这里翻车）。

// 分类 pill 配色：资产/消费共用同一套逻辑, 仅分类集合不同
function catColorImpl(cats, catId, tagName) {
  const idx = cats.findIndex(c => c.id === catId);
  const base = color.CATEGORY_COLORS[idx % color.CATEGORY_COLORS.length];
  const dark = document.documentElement.classList.contains('dark');
  const cat = cats[idx];
  const ti = cat && tagName ? cat.tags.indexOf(tagName) : -1;
  if (ti < 0 || cat.tags.length <= 1) return color.basePill(base, dark);
  return color.pillColors(base, ti / (cat.tags.length - 1), dark);
}

function rateLabelText(a, digits) {
  digits = digits || 0;
  const min = a.expectedRateMin || 0;
  const max = a.expectedRateMax || 0;
  if (min <= 0 && max <= 0) return null;
  const f = n => Number(n).toFixed(digits);
  return min === max ? `${f(min)}%` : `${f(min)}-${f(max)}%`;
}


// 压测叠加后「当前视图里的资产」（派生读数的唯一入口）；账本原值走 ledgerAssets()，名字就是判据。
function ledgerAssets() {
  return state.assets;
}

function assetsInView() {
  return stress.effectiveAssets(state.assets, state.stress);
}

// 总资产折算 CNY（资产/收益/报头多处复用同一公式，集中避免漂移）
function totalAssetsCNY() {
  return money.sumAmountCNY(assetsInView(), state.rates);
}

// 统一的分类标签 pill 渲染（资产/消费/快照列表共用），避免六处重复的内联 HTML 漂移
// opts: { showKey:false 不显示分类名, keyHtml/valHtml 自定义内部 HTML（如搜索高亮）,
//        removeFn: 'removeTag' 渲染删除按钮, renameFn: 'renameTag' 渲染重命名按钮 }
//（removeFn/renameFn 传的是函数名，除 tagPillHtml 外还有分类卡片一处开启重命名）
function tagPillHtml(cat, tagVal, colorFn, opts) {
  opts = opts || {};
  const c = colorFn(cat.id, tagVal);
  const key = opts.showKey === false ? '' : `<span class="tag-key">${opts.keyHtml != null ? opts.keyHtml : text.esc(cat.name)}</span>`;
  const val = `<span class="tag-val">${opts.valHtml != null ? opts.valHtml : text.esc(tagVal)}</span>`;
  // 改名入口 = 长按整枚胶囊（可聚焦 + Enter 直达）；长按是手势不是权限，行为由事件委托接（startTagPress → startTagRename）。
  const ren = opts.renameSide
    ? ` data-rename="${text.jsAttr(opts.renameSide || '')}" data-cat="${text.jsAttr(cat.id)}" data-tag="${text.jsAttr(tagVal)}" tabindex="0" role="button" title="${i18n.t('长按可改名')}" aria-label="${i18n.t('标签 {p1}，长按或按回车改名', { p1: tagVal })}" onkeydown="if(event.key==='Enter')renameTagFromKey(event)"`
    : '';
  const del = opts.removeSide ? ` <button class="pill-del" onclick="removeTag('${text.jsAttr(opts.removeSide)}', '${text.jsAttr(cat.id)}','${text.jsAttr(tagVal)}')" aria-label="${i18n.t('移除标签')}">✕</button>` : '';
  return `<span class="tag-pill"${ren} style="background:${c.bg};color:${c.fg};border-left-color:${c.border};">${key}${val}${del}</span>`;
}

function setScaleValue(el, readoutId) {
  el.style.setProperty('--fill', el.value + '%');
  const readout = document.getElementById(readoutId);
  if (readout) readout.textContent = el.value + '%';
}

