const { test, describe, beforeEach } = require('node:test');
const assert = require('node:assert');
const L = require('../logic.js');

function freshState(overrides = {}) {
  return Object.assign({
    rates: { CNY: 1, HKD: 0.9, USD: 7.2, fetchedAt: null },
    snapshots: [],
    categories: [],
    assets: [],
    expenses: [],
    expenseCategories: [],
    expenseExpectation: 0,
    netWorthTarget: 0,
    incomeSafetyFactor: 100,
    lang: 'zh',
  }, overrides);
}

beforeEach(() => {
  globalThis.state = freshState();
  globalThis.incomeMode = 'max';
});

const approx = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

// ========== 货币换算 ==========
describe('货币换算 toCNY / formatCNY', () => {
  test('toCNY 按汇率相乘', () => {
    assert.strictEqual(L.money.toCNY(100, 'CNY'), 100);
    assert.strictEqual(L.money.toCNY(100, 'HKD'), 90);
    assert.strictEqual(L.money.toCNY(100, 'USD'), 720);
  });
  test('toCNY 未知货币按 1 兜底', () => {
    assert.strictEqual(L.money.toCNY(100, 'XYZ'), 100);
  });
  test('formatCNY 输出 ¥ + 千分位 + 两位小数', () => {
    assert.strictEqual(L.money.formatCNY(100), '¥100.00');
    assert.strictEqual(L.money.formatCNY(1234.5), '¥1,234.50');
  });
});

// ========== 月份 / 日期 ==========
describe('月份与日期', () => {
  test('addMonths 跨年', () => {
    assert.strictEqual(L.date.addMonths('2024-12', 1), '2025-01');
    assert.strictEqual(L.date.addMonths('2024-01', 12), '2025-01');
  });
  test('addMonths 正负偏移与零', () => {
    assert.strictEqual(L.date.addMonths('2024-03', -1), '2024-02');
    assert.strictEqual(L.date.addMonths('2024-02', 0), '2024-02');
  });
  test('monthLabel 中文年月', () => {
    assert.strictEqual(L.date.monthLabel('2024-01'), '2024年1月');
    assert.strictEqual(L.date.monthLabel('2024-12'), '2024年12月');
    assert.strictEqual(L.date.monthLabel(''), '');
  });
  test('getLocalMonthStr / getLocalDateStr / getCurrentMonth 格式', () => {
    assert.match(L.date.getLocalDateStr(), /^\d{4}-\d{2}-\d{2}$/);
    assert.match(L.date.getLocalMonthStr(), /^\d{4}-\d{2}$/);
    assert.strictEqual(L.date.getCurrentMonth(), L.date.getLocalMonthStr());
    assert.strictEqual(L.date.getLocalMonthStr().slice(0, 7), L.date.getLocalDateStr().slice(0, 7));
  });
});

// ========== 快照查询 ==========
describe('快照查询', () => {
  beforeEach(() => {
    globalThis.state = freshState({
      snapshots: [
        { month: '2024-01', totalCNY: 100 },
        { month: '2024-02', totalCNY: 200 },
        { month: '2024-03', totalCNY: 300 },
      ],
    });
  });
  test('findMonthSnapshot 按月份精确查找', () => {
    assert.strictEqual(L.snapshot.findMonthSnapshot('2024-02').month, '2024-02');
    assert.strictEqual(L.snapshot.findMonthSnapshot('2024-05'), undefined);
  });
  test('getPrevSnapshot 取上一月', () => {
    assert.strictEqual(L.snapshot.getPrevSnapshot('2024-03').month, '2024-02');
    assert.strictEqual(L.snapshot.getPrevSnapshot('2024-02').month, '2024-01');
    assert.strictEqual(L.snapshot.getPrevSnapshot('2024-01'), null);
  });
});

// ========== 月度快照提醒 ==========
describe('月度快照提醒 shouldRemindSnapshot（窗口 / 已在档 / 当天已提醒）', () => {
  const withAssets = (extra = {}) =>
    freshState(Object.assign({ assets: [{ amount: 100, currency: 'CNY' }] }, extra));

  test('默认窗口：月末前 5 天（31 天月 = 27 日起）', () => {
    const s = withAssets();
    assert.strictEqual(L.snapshot.shouldRemindSnapshot(s, '2024-01-26'), false, '26 日离月末还有 5 天');
    assert.strictEqual(L.snapshot.shouldRemindSnapshot(s, '2024-01-27'), true, '27 日起就是最后 5 天');
    assert.strictEqual(L.snapshot.shouldRemindSnapshot(s, '2024-01-31'), true);
  });

  test('月初后 N 天：日号大于 N 才提醒', () => {
    const s = withAssets({ snapshotReminder: { window: 'start', days: 20 } });
    assert.strictEqual(L.snapshot.shouldRemindSnapshot(s, '2024-01-20'), false);
    assert.strictEqual(L.snapshot.shouldRemindSnapshot(s, '2024-01-21'), true);
  });

  test('短月按当月实际天数算（2023 年 2 月 28 天 → 24 日起；闰年 2 月 29 天 → 25 日起）', () => {
    const s = withAssets({ snapshotReminder: { window: 'end', days: 5 } });
    assert.strictEqual(L.snapshot.shouldRemindSnapshot(s, '2023-02-23'), false);
    assert.strictEqual(L.snapshot.shouldRemindSnapshot(s, '2023-02-24'), true);
    assert.strictEqual(L.snapshot.shouldRemindSnapshot(s, '2024-02-24'), false, '闰年 2 月多一天，边界跟着推');
    assert.strictEqual(L.snapshot.shouldRemindSnapshot(s, '2024-02-25'), true);
  });

  test('N=1 只提醒最后一天', () => {
    const s = withAssets({ snapshotReminder: { window: 'end', days: 1 } });
    assert.strictEqual(L.snapshot.shouldRemindSnapshot(s, '2024-01-30'), false);
    assert.strictEqual(L.snapshot.shouldRemindSnapshot(s, '2024-01-31'), true);
  });

  test('关闭 / 无资产 / 本月已有快照 → 都不提醒', () => {
    assert.strictEqual(
      L.snapshot.shouldRemindSnapshot(withAssets({ snapshotReminder: { window: 'off', days: 5 } }), '2024-01-31'),
      false, '关掉就是关掉');
    assert.strictEqual(L.snapshot.shouldRemindSnapshot(freshState(), '2024-01-31'), false, '无资产不催');
    const done = withAssets({ snapshots: [{ month: '2024-01' }] });
    assert.strictEqual(L.snapshot.shouldRemindSnapshot(done, '2024-01-31'), false);
    const prev = withAssets({ snapshots: [{ month: '2023-12' }] });
    assert.strictEqual(L.snapshot.shouldRemindSnapshot(prev, '2024-01-31'), true, '上个月的快照不顶用');
  });

  test('当天已提醒过就不再弹，隔天恢复；脏日期不阻塞', () => {
    const s = withAssets({ snapshotReminderLastPrompted: '2024-01-28' });
    assert.strictEqual(L.snapshot.shouldRemindSnapshot(s, '2024-01-28'), false);
    assert.strictEqual(L.snapshot.shouldRemindSnapshot(s, '2024-01-29'), true);
    assert.strictEqual(
      L.snapshot.shouldRemindSnapshot(withAssets({ snapshotReminderLastPrompted: 'garbage' }), '2024-01-31'),
      true);
  });

  test('normalizeSnapshotReminder：非法窗口归 end，天数钳 1~28，非法归 5', () => {
    assert.deepStrictEqual(L.snapshot.normalizeSnapshotReminder(), { window: 'end', days: 5 });
    assert.deepStrictEqual(L.snapshot.normalizeSnapshotReminder({ window: 'monthly', days: 'x' }), { window: 'end', days: 5 });
    assert.deepStrictEqual(L.snapshot.normalizeSnapshotReminder({ window: 'start', days: '0' }), { window: 'start', days: 1 });
    assert.deepStrictEqual(L.snapshot.normalizeSnapshotReminder({ window: 'start', days: 99 }), { window: 'start', days: 28 });
    assert.deepStrictEqual(L.snapshot.normalizeSnapshotReminder({ window: 'off', days: 7 }), { window: 'off', days: 7 });
  });
});

describe('快照提醒文案 snapshotReminderText（报上次快照月份）', () => {
  const withAssets = (extra = {}) => freshState(Object.assign({ assets: [{ amount: 1 }] }, extra));

  test('带最近一次快照月份；从未记录时另说一句', () => {
    const a = L.snapshot.snapshotReminderText(
      withAssets({ snapshots: [{ month: '2024-01' }, { month: '2023-11' }] }));
    assert.match(a.msg, /2024年1月/, '取最近一次（按月份排序，不靠数组次序）');
    const b = L.snapshot.snapshotReminderText(withAssets());
    assert.match(b.msg, /还没有/);
    for (const x of [a, b]) {
      assert.match(x.msg, /本月快照还没记/);
      assert.match(x.msg, /历史净值/, '文案要告诉用户去哪儿记');
      assert.doesNotMatch(x.msg, /undefined|NaN|\{p1\}/);
    }
  });
});

describe('快照提醒设置迁移兜底（migrateState）', () => {
  test('缺失 → 默认（月末前 5 天）+ 无提醒日', () => {
    globalThis.state = freshState({ assets: [{ amount: 1 }] });
    L.migrate.migrateState();
    assert.deepStrictEqual(globalThis.state.snapshotReminder, { window: 'end', days: 5 });
    assert.strictEqual(globalThis.state.snapshotReminderLastPrompted, null);
  });

  test('非法窗口 / 越界天数 / 脏提醒日归位', () => {
    globalThis.state = freshState({ snapshotReminder: { window: 'weekly', days: 400 }, snapshotReminderLastPrompted: '2024/01/01' });
    L.migrate.migrateState();
    assert.deepStrictEqual(globalThis.state.snapshotReminder, { window: 'end', days: 28 });
    assert.strictEqual(globalThis.state.snapshotReminderLastPrompted, null);
  });

  test('合法值原样保留', () => {
    globalThis.state = freshState({ snapshotReminder: { window: 'start', days: 20 }, snapshotReminderLastPrompted: '2024-01-05' });
    L.migrate.migrateState();
    assert.deepStrictEqual(globalThis.state.snapshotReminder, { window: 'start', days: 20 });
    assert.strictEqual(globalThis.state.snapshotReminderLastPrompted, '2024-01-05');
  });
});

describe('消费月度聚合 / 环比', () => {
  const expenses = [
    { date: '2024-01-15', amount: 100 },
    { date: '2024-01-20', amount: 50 },
    { date: '2024-03-05', amount: 300 }, // 2 月无记录（空月份）
    { date: '2024-03-10', amount: 100 },
    { date: '2024-04-01', amount: 250 },
  ];

  test('monthlyExpenseTotals 按月聚合并升序', () => {
    assert.deepStrictEqual(L.expense.monthlyExpenseTotals(expenses), [
      { month: '2024-01', total: 150, count: 2 },
      { month: '2024-03', total: 400, count: 2 },
      { month: '2024-04', total: 250, count: 1 },
    ]);
  });

  test('monthlyExpenseTotals 空输入返回 []', () => {
    assert.deepStrictEqual(L.expense.monthlyExpenseTotals([]), []);
    assert.deepStrictEqual(L.expense.monthlyExpenseTotals(null), []);
  });

  test('prevExpenseMonthOf 跳过空月份', () => {
    const months = L.expense.monthlyExpenseTotals(expenses);
    assert.strictEqual(L.expense.prevExpenseMonthOf('2024-03', months), '2024-01');
    assert.strictEqual(L.expense.prevExpenseMonthOf('2024-04', months), '2024-03');
    assert.strictEqual(L.expense.prevExpenseMonthOf('2024-01', months), null);
  });

  test('expenseMoM 环比涨跌与百分比', () => {
    const a = L.expense.expenseMoM(400, 150);
    assert.strictEqual(a.diff, 250);
    assert.ok(approx(a.pct, 250 / 150 * 100));
    assert.strictEqual(a.up, true);

    const b = L.expense.expenseMoM(250, 400);
    assert.strictEqual(b.diff, -150);
    assert.strictEqual(b.pct, -37.5);
    assert.strictEqual(b.up, false);

    assert.deepStrictEqual(L.expense.expenseMoM(200, 200), { diff: 0, pct: 0, up: true });
    // 上月为 0：pct 归 0 避免 Infinity
    assert.deepStrictEqual(L.expense.expenseMoM(100, 0), { diff: 100, pct: 0, up: true });
  });
});

describe('expenseMonthTagTotals 按标签聚合', () => {
  const expenses = [
    { date: '2024-03-05', amount: 100, tags: { c1: '餐饮' } },
    { date: '2024-03-10', amount: 50, tags: { c1: '交通' } },
    { date: '2024-03-12', amount: 200, tags: { c1: '餐饮' } },
    { date: '2024-04-01', amount: 80, tags: { c1: '餐饮' } },
    { date: '2024-04-02', amount: 30, tags: { c2: '微信' } }, // 不同维度
    { date: '2024-05-01', amount: 10, tags: { c1: '餐饮' } }, // 不同月
  ];
  test('按维度+标签聚合指定月', () => {
    assert.deepStrictEqual(L.expense.expenseMonthTagTotals('2024-03', 'c1', expenses), { '餐饮': 300, '交通': 50 });
  });
  test('忽略其他月/其他维度', () => {
    assert.deepStrictEqual(L.expense.expenseMonthTagTotals('2024-04', 'c1', expenses), { '餐饮': 80 });
    assert.deepStrictEqual(L.expense.expenseMonthTagTotals('2024-03', 'c2', expenses), {});
  });
  test('无数据返回 {}', () => {
    assert.deepStrictEqual(L.expense.expenseMonthTagTotals('2099-01', 'c1', expenses), {});
    assert.deepStrictEqual(L.expense.expenseMonthTagTotals('2024-03', 'cX', expenses), {});
  });
});

// ========== 消费「平常」基线（近 12 个月同长度窗口）==========
describe('消费「平常」基线（近 12 个月同长度窗口）', () => {
  const catId = 'ec-type';
  const monthsOf = (from, n) => Array.from({ length: n }, (_, i) => L.date.addMonths(from, i));
  const ledger = (list, extra = {}) => list.flatMap((m, i) => [
    { id: 'h' + i, date: m + '-01', amount: extra[m] && extra[m].rent != null ? extra[m].rent : 1000, tags: { [catId]: '住房' } },
    { id: 'f' + i, date: m + '-15', amount: extra[m] && extra[m].food != null ? extra[m].food : 200, tags: { [catId]: '餐饮' } },
  ]);
  const year = ledger(monthsOf('2025-01', 14)); // 2025-01 .. 2026-02

  test('完整月：平常是前 12 个自然月的月均，逐标签与合计同源', () => {
    assert.strictEqual(L.expense.expenseNormalTotals(year, '2026-02', '2026-03-10').baselineMonths, 12);
    const r = L.expense.expenseNormalTagRows(year, '2026-02', '2026-03-10', catId, ['住房', '餐饮']);
    assert.strictEqual(r.available, true);
    assert.strictEqual(r.normal, 1200);
    assert.strictEqual(r.total, 1200);
    assert.strictEqual(r.diff, 0);
    const food = r.rows.find(x => x.tag === '餐饮');
    assert.strictEqual(food.av, 200);
    assert.strictEqual(food.bv, 200);
    assert.strictEqual(food.d, 0);
    assert.strictEqual(r.rows.reduce((s, x) => s + x.bv, 0), r.total, '逐标签合计应等于整体合计');
  });

  test('某类多花时，整体差额与该类差额对得上', () => {
    const data = ledger(monthsOf('2025-01', 14), { '2026-02': { food: 700 } });
    const r = L.expense.expenseNormalTagRows(data, '2026-02', '2026-03-10', catId, ['住房', '餐饮']);
    assert.strictEqual(r.normal, 1200);
    assert.strictEqual(r.total, 1700);
    assert.strictEqual(r.diff, 500);
    const food = r.rows.find(x => x.tag === '餐饮');
    assert.strictEqual(food.av, 200);
    assert.strictEqual(food.bv, 700);
    assert.strictEqual(food.d, 500);
    assert.ok(Math.abs(food.p - 250) < 1e-9);
  });

  test('未完成月对齐同样已过天数：1 号入账的固定支出不被判暴增', () => {
    // 每个基线月另有一笔 20 号支出：按「已过 5 天」对齐时它不该进基准，
    // 取了整月就会把「平常」抬成 1500、把 1 号的房租误判成 -500。
    const rentOnly = monthsOf('2025-01', 12).flatMap((m, i) => [
      { id: 'r' + i, date: m + '-01', amount: 1000, tags: { [catId]: '住房' } },
      { id: 'x' + i, date: m + '-20', amount: 500, tags: { [catId]: '餐饮' } },
    ]).concat({ id: 'now', date: '2026-01-01', amount: 1000, tags: { [catId]: '住房' } });
    const r = L.expense.expenseNormalTotals(rentOnly, '2026-01', '2026-01-05');
    assert.strictEqual(r.available, true);
    assert.strictEqual(r.elapsed, 5);
    assert.strictEqual(r.normal, 1000, '按整月折算会把 1000 压成约 161，月初房租天天暴增');
    assert.strictEqual(r.total, 1000);
    assert.strictEqual(r.diff, 0);
  });

  test('历史不足 28 天：没有「平常」，不拿空账当基准', () => {
    const tiny = [
      { date: '2026-01-01', amount: 100, tags: { [catId]: '住房' } },
      { date: '2026-01-10', amount: 50, tags: { [catId]: '餐饮' } },
    ];
    const r = L.expense.expenseNormalTotals(tiny, '2026-01', '2026-01-20');
    assert.strictEqual(r.available, false);
    assert.strictEqual(r.normal, 0);
    const tagged = L.expense.expenseNormalTagRows(tiny, '2026-01', '2026-01-20', catId, ['住房', '餐饮']);
    assert.deepStrictEqual(tagged.rows, [], '无「平常」时不给逐标签差额表');
  });

  test('开户前的空月不进分母（短历史自动缩短基准）', () => {
    const short = ledger(monthsOf('2025-11', 4)); // 2025-11 .. 2026-02
    const r = L.expense.expenseNormalTotals(short, '2026-02', '2026-03-10');
    assert.strictEqual(r.available, true);
    assert.strictEqual(r.baselineMonths, 3, '2025-02..2025-10 早于首笔，不该把平均拉成 400');
    assert.strictEqual(r.normal, 1200);
  });

  test('未来日期不进目标窗口', () => {
    const data = year.concat({ id: 'future', date: '2026-03-01', amount: 99999, tags: { [catId]: '住房' } });
    const r = L.expense.expenseNormalTotals(data, '2026-02', '2026-02-28');
    assert.strictEqual(r.total, 1200, '目标月之后的记录不算进本月');
    assert.strictEqual(r.normal, 1200);
  });

  test('当月未过完时，目标窗口截到今天；差额与逐标签同源', () => {
    const data = monthsOf('2025-03', 12).flatMap((m, i) => [
      { id: 'r' + i, date: m + '-01', amount: 1000, tags: { [catId]: '住房' } },
      { id: 'x' + i, date: m + '-20', amount: 500, tags: { [catId]: '餐饮' } },
    ]).concat(
      { id: 'now', date: '2026-03-01', amount: 1000, tags: { [catId]: '住房' } },
      { id: 'later', date: '2026-03-22', amount: 99999, tags: { [catId]: '餐饮' } }
    );
    const tot = L.expense.expenseNormalTotals(data, '2026-03', '2026-03-05');
    const rows = L.expense.expenseNormalTagRows(data, '2026-03', '2026-03-05', catId, ['住房', '餐饮']);
    assert.strictEqual(tot.total, 1000, '22 号那笔还没发生，不进目标窗口');
    assert.strictEqual(tot.normal, 1000, '同样已过 5 天：20 号那笔也不进基准窗口');
    assert.strictEqual(tot.diff, 0);
    assert.deepStrictEqual(rows.rows.map(x => x.d), [0, 0], '逐标签差额与整体差额同源');
  });

  test('涨跌榜按绝对变动降序，同幅度按名称稳定，且不改动原数组', () => {
    const rows = [
      { tag: '住房', av: 1000, bv: 1000, d: 0, p: 0 },
      { tag: '餐饮', av: 200, bv: 700, d: 500, p: 250 },
      { tag: '交通', av: 100, bv: 0, d: -100, p: -100 },
    ];
    assert.deepStrictEqual(L.expense.expenseNormalChanges(rows).map(x => x.tag), ['餐饮', '交通', '住房']);
    assert.strictEqual(rows[0].tag, '住房', '原数组不被改动');
    assert.deepStrictEqual(L.expense.expenseNormalChanges([]), []);
  });

  test('脏数据（空日期 / NaN 金额 / 非法月）不炸，也不产出「平常」', () => {
    assert.strictEqual(L.expense.expenseNormalTotals([{ date: '', amount: NaN }, { date: 'bad', amount: 'x' }], '2026-01', '2026-01-20').available, false);
    assert.strictEqual(L.expense.expenseNormalTotals([], '不是月份', '2026-01-20').available, false);
  });
});

// ========== 收益测算 ==========
describe('收益测算', () => {
  const asset = () => ({
    amount: 1000, currency: 'CNY',
    expectedRateMin: 5, expectedRateMax: 10, cashRatio: 100,
  });

  test('getAssetRate 取 min/max', () => {
    assert.strictEqual(L.income.getAssetRate(asset(), 'min'), 5);
    assert.strictEqual(L.income.getAssetRate(asset(), 'max'), 10);
  });
  test('getAssetRate 默认跟随 incomeMode', () => {
    globalThis.incomeMode = 'min';
    assert.strictEqual(L.income.getAssetRate(asset()), 5);
    globalThis.incomeMode = 'max';
    assert.strictEqual(L.income.getAssetRate(asset()), 10);
  });
  test('getCashRatio 比例与钳制', () => {
    assert.strictEqual(L.income.getCashRatio({ cashRatio: 100 }), 1);
    assert.strictEqual(L.income.getCashRatio({ cashRatio: 20 }), 0.2);
    assert.strictEqual(L.income.getCashRatio({ cashRatio: 150 }), 1);
    assert.strictEqual(L.income.getCashRatio({ cashRatio: -5 }), 0);
    assert.strictEqual(L.income.getCashRatio({}), 1); // 缺失默认 100%
    // 「没设」有四种写法，行为必须一致：null / '' 与缺失同义（Number(null) 与 Number('') 都是 0，
    // 原先它们被当成「0% 现金」——与缺失默认 100% 正好相反，一个没设过的值反被算成纯权益）
    for (const v of [null, undefined, '']) {
      assert.strictEqual(L.income.getCashRatio({ cashRatio: v }), 1, `cashRatio=${JSON.stringify(v)} 应按缺失处理`);
      assert.strictEqual(L.income.getCashRatio({ cashRatio: v }), L.income.getCashRatio({}), '与缺失同义');
    }
    // 但 0 是合法值（纯权益，没有现金流），不得被当成缺失
    assert.strictEqual(L.income.getCashRatio({ cashRatio: 0 }), 0);
    assert.strictEqual(L.income.getCashRatio({ cashRatio: '0' }), 0);
    assert.strictEqual(L.income.getCashRatio({ cashRatio: 'abc' }), 1);
  });
  test('getSafetyFactor 百分比折算与钳制', () => {
    globalThis.state = freshState({ incomeSafetyFactor: 100 });
    assert.strictEqual(L.income.getSafetyFactor(), 1);
    globalThis.state = freshState({ incomeSafetyFactor: 50 });
    assert.strictEqual(L.income.getSafetyFactor(), 0.5);
    globalThis.state = freshState({ incomeSafetyFactor: 200 });
    assert.strictEqual(L.income.getSafetyFactor(), 1);
    globalThis.state = freshState({ incomeSafetyFactor: 0 });
    assert.strictEqual(L.income.getSafetyFactor(), 1);
  });
  test('calcAssetIncome max 口径', () => {
    const r = L.income.calcAssetIncome(asset(), 'max');
    assert.ok(approx(r.cny, 1000));
    assert.ok(approx(r.annual, 100));
    assert.ok(approx(r.monthly, 100 / 12));
    assert.ok(approx(r.daily, 100 / 365));
    assert.ok(approx(r.cashAnnual, 100));
    assert.ok(approx(r.cashMonthly, 100 / 12));
  });
  test('calcAssetIncome min 口径与现金拆分', () => {
    const r = L.income.calcAssetIncome({ amount: 1000, currency: 'CNY', expectedRateMin: 5, expectedRateMax: 10, cashRatio: 20 }, 'min');
    assert.ok(approx(r.annual, 50));
    assert.ok(approx(r.cashAnnual, 10)); // 50 * 0.2
  });
  test('calcAssetIncome 含汇率换算与安全边际', () => {
    globalThis.state = freshState({ incomeSafetyFactor: 50, rates: { CNY: 1, HKD: 0.9, USD: 7.2, fetchedAt: null } });
    const usd = { amount: 100, currency: 'USD', expectedRateMin: 10, expectedRateMax: 10, cashRatio: 100 };
    const r = L.income.calcAssetIncome(usd, 'max');
    assert.ok(approx(r.cny, 720));
    assert.ok(approx(r.annual, 36)); // 720 * 10% * 0.5
    assert.ok(approx(r.cashAnnual, 36));
  });
});

// ========== 数据迁移 / 兜底 ==========
describe('migrateState 迁移与兜底', () => {
  test('旧快照 {id,date} 迁移为月度格式', () => {
    globalThis.state = freshState({
      snapshots: [{ id: 's1', date: '2024-01-15', note: 'n', totalCNY: 50, currencyRates: null, assets: [{ amount: 50, currency: 'CNY' }], updatedAt: null }],
    });
    L.migrate.migrateState();
    assert.strictEqual(state.snapshots.length, 1);
    assert.strictEqual(state.snapshots[0].month, '2024-01');
    assert.strictEqual(state.snapshots[0].updatedAt, '2024-01-15');
    assert.strictEqual(state.snapshots[0].note, 'n');
  });
  test('同月旧快照取最新一条', () => {
    globalThis.state = freshState({
      snapshots: [
        { id: 'a', date: '2024-01-10', assets: [] },
        { id: 'b', date: '2024-01-20', assets: [] },
      ],
    });
    L.migrate.migrateState();
    assert.strictEqual(state.snapshots.length, 1);
    assert.strictEqual(state.snapshots[0].updatedAt, '2024-01-20');
  });
  test('缺失 totalCNY 按当时汇率重算', () => {
    globalThis.state = freshState({
      snapshots: [{ month: '2024-02', totalCNY: null, currencyRates: { CNY: 1, USD: 7 }, assets: [{ amount: 100, currency: 'CNY' }, { amount: 50, currency: 'USD' }] }],
    });
    L.migrate.migrateState();
    assert.strictEqual(state.snapshots[0].totalCNY, 100 * 1 + 50 * 7);
  });
  test('自动创建 currency 内置分类（不重复）', () => {
    globalThis.state = freshState({ categories: [] });
    L.migrate.migrateState();
    assert.strictEqual(state.categories[0].id, 'currency');
    const before = state.categories.length;
    L.migrate.migrateState();
    assert.strictEqual(state.categories.length, before);
  });
  test('expectedRate -> Min/Max 并删除旧字段, 字符串 amount 转数字', () => {
    globalThis.state = freshState({ assets: [{ name: 'x', amount: '200', currency: 'CNY', expectedRate: 8 }] });
    L.migrate.migrateState();
    const a = state.assets[0];
    assert.strictEqual(a.expectedRateMin, 8);
    assert.strictEqual(a.expectedRateMax, 8);
    assert.strictEqual(a.expectedRate, undefined);
    assert.strictEqual(a.amount, 200);
    assert.strictEqual(typeof a.amount, 'number');
  });
  test('cashRatio 缺失默认 100, 越界钳制 0~100', () => {
    globalThis.state = freshState({ assets: [
      { amount: 1, currency: 'CNY', cashRatio: null },
      { amount: 1, currency: 'CNY', cashRatio: 150 },
      { amount: 1, currency: 'CNY', cashRatio: -5 },
    ] });
    L.migrate.migrateState();
    assert.strictEqual(state.assets[0].cashRatio, 100);
    assert.strictEqual(state.assets[1].cashRatio, 100);
    assert.strictEqual(state.assets[2].cashRatio, 0);
  });
  test('rates 缺失/损坏时重置与补全', () => {
    globalThis.state = freshState({ rates: undefined });
    L.migrate.migrateState();
    assert.deepStrictEqual(state.rates, { CNY: 1, HKD: 1, USD: 1, fetchedAt: null });
    globalThis.state = freshState({ rates: { CNY: 1 } });
    L.migrate.migrateState();
    assert.strictEqual(state.rates.HKD, 1);
    assert.strictEqual(state.rates.USD, 1);
  });
  test('incomeSafetyFactor 缺失/越界钳制 1~100', () => {
    globalThis.state = freshState({ incomeSafetyFactor: null });
    L.migrate.migrateState();
    assert.strictEqual(state.incomeSafetyFactor, 100);
    globalThis.state = freshState({ incomeSafetyFactor: 250 });
    L.migrate.migrateState();
    assert.strictEqual(state.incomeSafetyFactor, 100);
    globalThis.state = freshState({ incomeSafetyFactor: 0 });
    L.migrate.migrateState();
    // 注意：实现用 Number(x) || 100，0 被当作「未设置」→ 默认 100（而非下限 1）。
    // 这是当前真实行为，测试如实锁定；如需 0→1 的下限语义需改 migrateState。
    assert.strictEqual(state.incomeSafetyFactor, 100);
  });
  test('移除旧 expense-type 分类并清理孤立标签引用', () => {
    globalThis.state = freshState({
      expenseCategories: [
        { id: 'expense-type', builtin: true, tags: ['a'] },
        { id: 'cat1', tags: ['t1'] },
      ],
      expenses: [{ amount: 10, tags: { cat1: 't1', 'expense-type': 'a', orphan: 'x' } }],
    });
    L.migrate.migrateState();
    assert.deepStrictEqual(state.expenseCategories.map(c => c.id), ['cat1']);
    assert.deepStrictEqual(Object.keys(state.expenses[0].tags), ['cat1']);
  });
  test('snapshots 非数组时兜底为 []', () => {
    globalThis.state = freshState({ snapshots: 'garbage' });
    L.migrate.migrateState();
    assert.deepStrictEqual(state.snapshots, []);
  });
  test('expenseExpectation/netWorthTarget 字符串归一为数字，非法值归 0', () => {
    globalThis.state = freshState({ expenseExpectation: '1000', netWorthTarget: '5000' });
    L.migrate.migrateState();
    assert.strictEqual(state.expenseExpectation, 1000);
    assert.strictEqual(state.netWorthTarget, 5000);
    globalThis.state = freshState({ expenseExpectation: 'abc', netWorthTarget: NaN });
    L.migrate.migrateState();
    assert.strictEqual(state.expenseExpectation, 0);
    assert.strictEqual(state.netWorthTarget, 0);
  });
  test('消费记录 date/tags 归一：缺 date 补空串、缺 tags 补空对象（防 DOM 侧 slice/下标崩溃）', () => {
    globalThis.state = freshState({
      expenseCategories: [{ id: 'cat1', name: 'c', builtin: false, tags: ['t'] }],
      expenses: [
        { amount: '12', note: 'x' },
        { amount: 3, date: null, tags: null },
        { amount: 4, date: '2024-05-01', tags: { cat1: 't' } },
      ],
    });
    L.migrate.migrateState();
    for (const e of state.expenses) {
      assert.strictEqual(typeof e.date, 'string', 'date 应归一为字符串');
      assert.ok(e.tags && typeof e.tags === 'object', 'tags 应归一为对象');
    }
    assert.strictEqual(state.expenses[0].date, '');
    assert.deepStrictEqual(state.expenses[0].tags, {});
    assert.strictEqual(state.expenses[0].amount, 12);
    assert.strictEqual(state.expenses[2].date, '2024-05-01');
    assert.deepStrictEqual(state.expenses[2].tags, { cat1: 't' });
  });
  test('资产 tags 缺失归一为空对象，防 tags[catId] 崩溃', () => {
    globalThis.state = freshState({ assets: [
      { amount: 1, currency: 'CNY' },
      { amount: 2, currency: 'CNY', tags: null },
      { amount: 3, currency: 'CNY', tags: { currency: 'CNY' } },
    ] });
    L.migrate.migrateState();
    assert.deepStrictEqual(state.assets[0].tags, {});
    assert.deepStrictEqual(state.assets[1].tags, {});
    assert.deepStrictEqual(state.assets[2].tags, { currency: 'CNY' });
  });
});

// ========== 分类 / 记录的结构兜底 ==========
// 这一组全是「形状」而不是「值」：页面按 cat.tags.map / a.tags[catId] 直接取值，
// 导入一份手改过的 JSON（分类缺 tags、数组里混进 null）就够让首屏渲染抛错——
// 而 importData 在渲染之前已经落盘，于是刷新也回不来，只能开发者工具清存档。
describe('migrateState：脏分类 / 脏记录不得把整页渲染弄死', () => {
  test('分类缺 tags 兜底为 []（页面 cat.tags.map 才不抛）', () => {
    globalThis.state = freshState({
      categories: [{ id: 'c1', name: '股票' }],
      expenseCategories: [{ id: 'e1', name: '餐饮' }],
    });
    L.migrate.migrateState();
    const cat = state.categories.find(c => c.id === 'c1');
    assert.deepStrictEqual(cat.tags, []);
    assert.deepStrictEqual(state.expenseCategories[0].tags, []);
  });

  test('标签去重、丢弃非字符串与空串，保序', () => {
    globalThis.state = freshState({
      categories: [{ id: 'c1', name: 'x', builtin: false, tags: ['甲', '甲', '', null, 3, '乙', '甲'] }],
    });
    L.migrate.migrateState();
    assert.deepStrictEqual(state.categories.find(c => c.id === 'c1').tags, ['甲', '乙']);
  });

  test('数组里的非对象项丢弃（含快照），数字 id 归一为字符串', () => {
    globalThis.state = freshState({
      categories: [null, 'garbage', { id: 5, name: 'n', tags: ['t'] }],
      assets: [null, 42, { id: 'a1', name: 'A', amount: 100, currency: 'CNY', tags: {} }],
      expenses: ['x', null, { id: 'e1', date: '2024-05-01', amount: 10, tags: {} }],
      snapshots: [null, { month: '2024-05', assets: [], currencyRates: { CNY: 1 } }],
    });
    L.migrate.migrateState();
    assert.deepStrictEqual(state.categories.filter(c => !c.builtin).map(c => c.id), ['5']);
    assert.deepStrictEqual(state.assets.filter(a => a.id === 'a1').map(a => a.amount), [100]);
    assert.strictEqual(state.expenses.length, 1);
    assert.strictEqual(state.snapshots.length, 1);
  });

  test('分类缺 id 丢弃（没有 id 的分类无法被引用，也无法编辑/删除）', () => {
    globalThis.state = freshState({
      categories: [{ name: '无 id', tags: ['t'] }],
      assets: [{ id: 'a1', amount: 1, currency: 'CNY', tags: {} }],
    });
    L.migrate.migrateState();
    assert.deepStrictEqual(state.categories.map(c => c.id), ['currency']);
    assert.strictEqual(state.assets.length, 1, '丢弃分类不该连带丢资产');
  });

  test('分类名非字符串归一为空串（渲染不会出现 undefined）', () => {
    globalThis.state = freshState({ categories: [{ id: 'c1', name: null, tags: ['t'] }] });
    L.migrate.migrateState();
    assert.strictEqual(state.categories.find(c => c.id === 'c1').name, '');
  });

  test('资产币种缺失/非法归为 CNY（否则汇率按 1 兜底，外币被当成人民币）', () => {
    globalThis.state = freshState({ assets: [
      { id: 'a1', amount: 100, tags: {} },
      { id: 'a2', amount: 100, currency: 123, tags: {} },
      { id: 'a3', amount: 100, currency: 'USD', tags: {} },
    ] });
    L.migrate.migrateState();
    assert.deepStrictEqual(state.assets.map(a => a.currency), ['CNY', 'CNY', 'USD']);
  });

  test('再跑一次不改形状（幂等）', () => {
    globalThis.state = freshState({
      categories: [{ id: 'c1', name: 'x', tags: ['甲', '甲'] }, null],
      assets: [null, { id: 'a1', amount: 1, tags: {} }],
    });
    L.migrate.migrateState();
    const once = JSON.stringify({ c: state.categories, a: state.assets });
    L.migrate.migrateState();
    assert.strictEqual(JSON.stringify({ c: state.categories, a: state.assets }), once);
  });
});

// ========== 分类编辑框的标签输入（逗号分隔）==========
// 输入串 → 标签数组的唯一解析处：原先内联在 saveCategory，两个问题都在那里发生——
// 「甲, 甲」原样存进分类（列表里两枚同名胶囊、图表里两份同名分组），
// 删掉其中一个还会被「另一个同名项」挡住（改名判重用的是 includes）。
describe('标签输入解析 parseTagInput', () => {
  test('中英文逗号都认，去空白', () => {
    assert.deepStrictEqual(L.category.parseTagInput('现金, 股票，债权'), ['现金', '股票', '债权']);
    assert.deepStrictEqual(L.category.parseTagInput('  甲  ,乙  '), ['甲', '乙']);
  });
  test('去重保序（重复标签会让同名胶囊与同名分组各出现两份）', () => {
    assert.deepStrictEqual(L.category.parseTagInput('甲, 乙, 甲'), ['甲', '乙']);
  });
  test('空项与空串 → []', () => {
    assert.deepStrictEqual(L.category.parseTagInput('甲,,  ,乙'), ['甲', '乙']);
    assert.deepStrictEqual(L.category.parseTagInput(''), []);
    assert.deepStrictEqual(L.category.parseTagInput(null), []);
    assert.deepStrictEqual(L.category.parseTagInput(' , ，'), []);
  });
});

// ========== 文本 / 金额工具 ==========
describe('文本与金额工具', () => {
  test('esc 转义 & < > " \'', () => {
    assert.strictEqual(L.text.esc('<a>&'), '&lt;a&gt;&amp;');
    assert.strictEqual(L.text.esc(`x'y"z`), 'x&#39;y&quot;z');
    assert.strictEqual(L.text.esc('plain'), 'plain');
    assert.strictEqual(L.text.esc(''), '');
    assert.strictEqual(L.text.esc(null), '');
  });
  test('escRegExp 转义正则元字符', () => {
    assert.strictEqual(L.text.escRegExp('a.b*c'), 'a\\.b\\*c');
    assert.strictEqual(L.text.escRegExp('hello'), 'hello');
  });
  test('highlightMatch 不区分大小写保留原大小写 + 命中高亮', () => {
    assert.strictEqual(L.text.highlightMatch('Hello World', 'world'), 'Hello <mark class="search-hit">World</mark>');
    assert.strictEqual(L.text.highlightMatch('a<b', '<'), 'a<mark class="search-hit">&lt;</mark>b');
    assert.strictEqual(L.text.highlightMatch('text', ''), 'text');
    assert.strictEqual(L.text.highlightMatch('NoMatch', 'xyz'), 'NoMatch');
  });
  test('moneyStr 千分位与空值', () => {
    assert.strictEqual(L.money.moneyStr(1234567), '1,234,567');
    assert.strictEqual(L.money.moneyStr(1234.5), '1,234.5');
    assert.strictEqual(L.money.moneyStr('1,234'), '1,234');
    assert.strictEqual(L.money.moneyStr(1000000.99), '1,000,000.99');
    assert.strictEqual(L.money.moneyStr(''), '');
    assert.strictEqual(L.money.moneyStr(null), '');
    assert.strictEqual(L.money.moneyStr('abc'), '');
  });
  test('parseMoneyInput 金额输入串解析（千分位剥离，空/非法 → NaN）', () => {
    assert.strictEqual(L.money.parseMoneyInput('1,234.5'), 1234.5);
    assert.strictEqual(L.money.parseMoneyInput(' 9000 '), 9000);
    assert.strictEqual(L.money.parseMoneyInput(9000), 9000);
    assert.ok(isNaN(L.money.parseMoneyInput('')));
    assert.ok(isNaN(L.money.parseMoneyInput('abc')));
    assert.ok(isNaN(L.money.parseMoneyInput(null)));
  });
  test('jsAttr JS + HTML 属性转义', () => {
    assert.strictEqual(L.text.jsAttr('a&b'), 'a&amp;b');
    assert.strictEqual(L.text.jsAttr("a'b"), "a\\'b");
    assert.strictEqual(L.text.jsAttr('a"b'), 'a&quot;b');
    assert.strictEqual(L.text.jsAttr('a\\b'), 'a\\\\b');
  });
  test('truncateLabel 中英文截断与省略号', () => {
    assert.strictEqual(L.text.truncateLabel('', 12, 100), '');
    assert.strictEqual(L.text.truncateLabel('短', 12, 100), '短');
    assert.strictEqual(L.text.truncateLabel('abcdefghijklmnop', 12, 60), 'abcdef…');
    assert.strictEqual(L.text.truncateLabel('中文测试中文测试', 12, 50), '中文测…');
  });
});

// ========== 颜色数学 ==========
describe('颜色数学', () => {
  test('hexToHsl 基础色', () => {
    assert.deepStrictEqual(L.color.hexToHsl('#ffffff'), { h: 0, s: 0, l: 100 });
    assert.deepStrictEqual(L.color.hexToHsl('#000000'), { h: 0, s: 0, l: 0 });
    assert.deepStrictEqual(L.color.hexToHsl('#ff0000'), { h: 0, s: 100, l: 50 });
  });
  test('hslToHex 与 hexToHsl 互逆', () => {
    assert.strictEqual(L.color.hslToHex(0, 100, 50), '#ff0000');
    assert.strictEqual(L.color.hslToHex(0, 0, 100), '#ffffff');
    assert.strictEqual(L.color.hslToHex(0, 0, 0), '#000000');
  });
  test('pillColors 亮/暗分支结构', () => {
    const base = { bg: '#ff0000', fg: '#111111', border: '#cccccc' };
    const light = L.color.pillColors(base, 0, false);
    const dark = L.color.pillColors(base, 0, true);
    for (const c of [light, dark]) {
      assert.ok(c.bg.startsWith('#'));
      assert.ok(c.fg.startsWith('#'));
      assert.ok(c.border.startsWith('#'));
    }
    assert.ok(L.color.hexToHsl(light.bg).l > L.color.hexToHsl(dark.bg).l);
    assert.notStrictEqual(L.color.pillColors(base, 0, false).bg, L.color.pillColors(base, 1, false).bg);
  });
  test('basePill 亮色返回基色副本, 暗色返回深底', () => {
    const base = { bg: '#ff0000', fg: '#111111', border: '#cccccc' };
    assert.deepStrictEqual(L.color.basePill(base, false), { ...base });
    assert.notStrictEqual(L.color.basePill(base, true).bg, base.bg);
  });
});

// ========== 分类 pill 可读性：对比度不达标就是「看不清」 ==========
// 曾出现的真实缺陷：亮色分支按色相公式重算底/字，t=1 时底色被压深到 70% 明度而字只有
// 38%，实测对比 2.4:1 —— 标签 pill 是资产/消费列表里信息密度最高的元素，用户第一眼
// 就看它。口径：pillColors 的每个插值点 + 基色本身，亮/暗两套都必须达 WCAG AA（4.5:1）。
describe('分类 pill 配色对比度（AA 4.5:1，亮/暗 × 每个插值点）', () => {
  const lum = (hex) => {
    const s = hex.replace('#', '');
    const c = [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16) / 255)
      .map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const ratio = (a, b) => {
    const x = lum(a), y = lum(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  };

  test('CATEGORY_COLORS 是十组 {bg,fg,border}（pill 与图表共用同一份数据源）', () => {
    assert.ok(Array.isArray(L.color.CATEGORY_COLORS), 'CATEGORY_COLORS 应从 logic.js 导出');
    assert.strictEqual(L.color.CATEGORY_COLORS.length, 10);
    for (const c of L.color.CATEGORY_COLORS) {
      assert.match(c.bg, /^#[0-9a-f]{6}$/i);
      assert.match(c.fg, /^#[0-9a-f]{6}$/i);
      assert.match(c.border, /^#[0-9a-f]{6}$/i);
    }
  });

  test('亮色：基色 + 每个插值点都达 AA', () => {
    const bad = [];
    for (const base of L.color.CATEGORY_COLORS) {
      const r0 = ratio(base.fg, base.bg);
      if (r0 < 4.5) bad.push(`基色 ${base.bg}→${base.fg} = ${r0.toFixed(2)}`);
      for (const t of [0, 0.25, 0.5, 0.75, 1]) {
        const c = L.color.pillColors(base, t, false);
        const r = ratio(c.fg, c.bg);
        if (r < 4.5) bad.push(`亮色 t=${t} ${c.bg}→${c.fg} = ${r.toFixed(2)}`);
      }
    }
    assert.deepStrictEqual(bad, []);
  });

  test('暗色：基色 + 每个插值点都达 AA', () => {
    const bad = [];
    for (const base of L.color.CATEGORY_COLORS) {
      for (const t of [0, 0.25, 0.5, 0.75, 1]) {
        const c = L.color.pillColors(base, t, true);
        const r = ratio(c.fg, c.bg);
        if (r < 4.5) bad.push(`暗色 t=${t} ${c.bg}→${c.fg} = ${r.toFixed(2)}`);
      }
    }
    assert.deepStrictEqual(bad, []);
  });

  test('插值仍有区分度：t=0 与 t=1 底色不同（序数可辨）', () => {
    for (const base of L.color.CATEGORY_COLORS) {
      assert.notStrictEqual(L.color.pillColors(base, 0, false).bg, L.color.pillColors(base, 1, false).bg);
      assert.notStrictEqual(L.color.pillColors(base, 0, true).bg, L.color.pillColors(base, 1, true).bg);
    }
  });

  /*
   * 图表色板的文字对比度（旭日图/堆叠柱把标签印在色块上）。
   * 为什么需要：pill 那套有 assert，图表这套一直只靠「看着还行」——实测 10 个基色里
   * **7 个**的白字低于 4.5:1（最差 2.27，来自琥珀色），而标签色一度写死在
   * buildSunburstOption 里（`color: '#fff'`），改色板也不会有人发现。
   * 不变量：每个基色自带一个达标的字色（label），外环三阶也都有达标字色。
   */
  test('CATEGORY_PALETTE 每个条目都带达标字色（内环基色 / 外环三阶各自一个）', () => {
    // 内外环的字色**分开给**：内环是饱和深底（白字），外环是同色相浅底（墨字）。
    // 早先只有写死的白字，外环浅底上白字实测只有 2.0~3.7:1——这张表此前根本没人查。
    assert.ok(L.color.CHART_INK, '外环浅阶的字色（墨）应为具名常量，供三图共用');
    const bad = [];
    for (const [i, p] of L.color.CATEGORY_PALETTE.entries()) {
      assert.match(p.base, /^#[0-9a-f]{6}$/i, `#${i} 基色格式`);
      assert.match(p.label, /^#[0-9a-f]{6}$/i, `#${i} 内环字色必须显式给出（不得靠调用方写死白色）`);
      const rb = ratio(p.label, p.base);
      if (rb < 4.5) bad.push(`#${i} 内环 ${p.base}←${p.label} = ${rb.toFixed(2)}`);
      for (const s of p.shades) {
        const rs = ratio(L.color.CHART_INK, s);
        if (rs < 4.5) bad.push(`#${i} 外环 ${s}←${L.color.CHART_INK} = ${rs.toFixed(2)}`);
      }
    }
    assert.deepStrictEqual(bad, []);
  });

  test('外环三阶彼此可分辨（同分类下的兄弟条目靠它区分）', () => {
    for (const [i, p] of L.color.CATEGORY_PALETTE.entries()) {
      assert.strictEqual(p.shades.length, 3, `#${i} 外环阶数`);
      const ls = p.shades.map(s => L.color.hexToHsl(s).l);
      for (const [a, b] of [[0, 1], [1, 2]]) {
        assert.ok(ls[b] - ls[a] >= 5,
          `#${i} 外环第 ${a}/${b} 阶明度只差 ${(ls[b] - ls[a]).toFixed(1)}%，挤在一起看不出是两个条目`);
      }
    }
  });
});

// ========== 图表数据构造（旭日图 / 占比）==========
describe('图表数据构造 buildSunburstData / pctStr / percentSeriesData', () => {
  const cat = { id: 'c1', name: '分类', tags: ['T1', 'T2', 'T3'] };

  test('buildSunburstData 按标签原始下标套用 CATEGORY_PALETTE 配色, 跳过空分组', () => {
    const groups = {
      T1: [{ name: 'A', value: 100 }, { name: 'B', value: 50 }],
      T2: [],
      T3: [{ name: 'C', value: 7 }],
    };
    const data = L.chartData.buildSunburstData(cat, groups, c => c.value);
    assert.strictEqual(data.length, 2); // T2 空分组被跳过
    assert.strictEqual(data[0].name, 'T1');
    assert.strictEqual(data[0].itemStyle.color, L.color.CATEGORY_PALETTE[0].base);
    assert.strictEqual(data[1].name, 'T3');
    assert.strictEqual(data[1].itemStyle.color, L.color.CATEGORY_PALETTE[2].base);
    assert.strictEqual(data[0].children.length, 2);
    assert.strictEqual(data[0].children[0].value, 100);
    assert.strictEqual(data[0].children[0].itemStyle.color, L.color.CATEGORY_PALETTE[0].shades[0]);
    assert.strictEqual(data[0].children[1].itemStyle.color, L.color.CATEGORY_PALETTE[0].shades[1]);
  });

  test('categoryPalette 用标签在分类中的原始下标取色（空分组不改变其他标签颜色）', () => {
    const cat = { id: 'c1', name: '分类', tags: ['T1', 'T2', 'T3'] };
    assert.strictEqual(L.color.categoryPalette(cat, 'T1'), L.color.CATEGORY_PALETTE[0]);
    assert.strictEqual(L.color.categoryPalette(cat, 'T2'), L.color.CATEGORY_PALETTE[1]);
    assert.strictEqual(L.color.categoryPalette(cat, 'T3'), L.color.CATEGORY_PALETTE[2]);
    assert.strictEqual(L.color.categoryPalette(cat, '不存在'), L.color.CATEGORY_PALETTE[0]);
  });

  test('buildSunburstData childValue 决定数值, extra 透传, 四舍五入两位', () => {
    const groups = { T1: [{ name: 'A', k: 3, extra: { _assetId: 'x' } }] };
    const data = L.chartData.buildSunburstData(cat, groups, c => c.k * 1.23456); // 3.70368 → 3.7
    assert.strictEqual(data[0].children[0].value, 3.7);
    assert.strictEqual(data[0].children[0].name, 'A');
    assert.strictEqual(data[0].children[0]._assetId, 'x');
  });

  test('buildSunburstData 把字色写在节点上（实测 levels 回调不生效）', () => {
    // 回归：字色一度写成 levels[].label.color 的函数，ECharts 5 在真实图上不逐节点求值，
    // 内环退回默认黑字——HKD 深绿底上的黑字实测只有 2.15:1（像素级量出来的）。
    // 写在节点上确定生效，且能被这条断言直接钉住。
    const data = L.chartData.buildSunburstData(
      { id: 'c', name: '分类', tags: ['T1'] },
      { T1: [{ name: 'A', value: 1 }, { name: 'B', value: 1 }] },
      x => x.value,
    );
    const pal = L.color.CATEGORY_PALETTE[0];
    assert.strictEqual(data[0].label.color, pal.label, '内环用色板自带的 label');
    assert.strictEqual(data[0].children[0].label.color, L.color.CHART_INK, '外环浅阶一律墨字');
    assert.strictEqual(data[0].children[1].label.color, L.color.CHART_INK);
    // 字色必须与底色同源（同一份色板），否则改了色板忘了改字就是隐形回归
    assert.strictEqual(data[0].itemStyle.color, pal.base);
    assert.strictEqual(data[0].children[0].itemStyle.color, L.color.shadeAt(pal, 0));
    assert.strictEqual(data[0].children[1].itemStyle.color, L.color.shadeAt(pal, 1));
  });

  test('buildSunburstData 空 groups 返回空数组', () => {
    assert.deepStrictEqual(L.chartData.buildSunburstData(cat, {}, c => c.value), []);
  });

  test('CATEGORY_PALETTE 每项含 base、label 与 3 档 shades', () => {
    assert.strictEqual(L.color.CATEGORY_PALETTE.length, 10);
    L.color.CATEGORY_PALETTE.forEach(p => {
      assert.match(p.base, /^#[0-9a-fA-F]{6}$/);
      assert.match(p.label, /^#[0-9a-fA-F]{6}$/, '内环字色随色板给，不得由调用方写死');
      assert.strictEqual(p.shades.length, 3);
    });
  });

  test('shadeAt 按序轮转外环色阶（三阶用完回第一阶）', () => {
    const pal = { base: '#000000', label: '#FFFFFF', shades: ['a', 'b', 'c'] };
    assert.strictEqual(L.color.shadeAt(pal, 0), 'a');
    assert.strictEqual(L.color.shadeAt(pal, 2), 'c');
    assert.strictEqual(L.color.shadeAt(pal, 3), 'a', '第四个条目回到第一阶（条目多于色阶是常态）');
    assert.strictEqual(L.color.shadeAt(pal, 7), 'b');
  });

  /*
   * 旭日图右侧的构成清单：图的左右各有近 1/3 画布是空的（外径受高度限制，
   * 只能到 88%），那一片白拿着没用——不如把每个分类的金额与占比列出来，
   * 顺带把「谁占多少」从悬停才能看到变成一眼可读。
   * 占比分母与 tooltip 必须是同一个（同一张卡上两个「占比」各算各的口径就是 bug）。
   */
  test('sunburstLegendRows 按值降序列出分类与占比（分母同 tooltip）', () => {
    const data = [
      { name: '现金', value: 100 },
      { name: '股票', value: 300 },
      { name: '零头', value: 0 },
    ];
    const out = L.chartData.sunburstLegendRows(data, 400, null);
    assert.deepStrictEqual(out.map(x => x.name), ['股票', '现金', '零头']);
    assert.strictEqual(out[0].pct, '75.0');
    assert.strictEqual(out[1].pct, '25.0');
    assert.strictEqual(out[2].pct, '0.0');
    // idx 必须指向**原 data** 里的位置（清单按值降序排过，行号 ≠ dataIndex）：
    // 悬停联动靠它定位扇区，用行号就会「悬停 A、高亮 B」
    assert.deepStrictEqual(out.map(x => x.idx), [1, 0, 2], 'idx 跟着条目走，不随排序重编');
  });

  test('sunburstLegendRows 边界：空数组 / 缺 value / 分母为零 / 缺失入参', () => {
    assert.deepStrictEqual(L.chartData.sunburstLegendRows([], 100, null), []);
    assert.deepStrictEqual(L.chartData.sunburstLegendRows(null, 100, null), []);
    assert.deepStrictEqual(L.chartData.sunburstLegendRows(undefined, undefined, null), []);
    const out = L.chartData.sunburstLegendRows([{ name: 'A', value: '30' }, { name: 'B' }], 0);
    assert.deepStrictEqual(out.map(x => [x.name, x.value, x.pct]), [['A', 30, '0.0'], ['B', 0, '0.0']]);
  });

  test('sunburstLegendRows 对「只有 children、没有 value」的分类节点按子项求和', () => {
    // 回归：buildSunburstData 只给**叶子**写 value，内环分类节点没有 value——
    // ECharts 是按 children 求和定扇区大小的，清单若直接读 n.value 会全部得到 0，
    // 实测表现是清单里满屏「¥0.00 / 0.0%」而图是正常的（真实浏览器里才看得见）。
    const data = L.chartData.buildSunburstData(
      { id: 'c', name: '分类', tags: ['现金', '股票'] },
      { '现金': [{ name: '招行', value: 100 }, { name: '汇丰', value: 50 }], '股票': [{ name: '沪深300', value: 250 }] },
      x => x.value,
    );
    const out = L.chartData.sunburstLegendRows(data, 400, null);
    assert.deepStrictEqual(out.map(x => [x.name, x.value, x.pct]), [
      ['股票', 250, '62.5'],
      ['现金', 150, '37.5'],
    ]);
  });

  test('buildSankeyData 三列：100% 根 → 分类 → 明细，占比分母同为全局合计', () => {
    const data = [
      { name: '餐饮', itemStyle: { color: '#aa0000' }, children: [
        { name: '午餐', value: 30, itemStyle: { color: '#aa0001' } },
        { name: '晚餐', value: 10, itemStyle: { color: '#aa0002' } },
      ] },
      { name: '交通', itemStyle: { color: '#00bb00' }, children: [
        { name: '地铁', value: 60, itemStyle: { color: '#00bb01' } },
      ] },
    ];
    const out = L.chartData.buildSankeyData(data, 100);
    assert.strictEqual(out.total, 100);
    assert.deepStrictEqual(out.nodes.map(n => [n.depth, n.display, n.pct, n.value]), [
      [0, '100%', '100', 100],
      [1, '餐饮', '40.0', 40],
      [2, '午餐', '30.0', 30],
      [2, '晚餐', '10.0', 10],
      [1, '交通', '60.0', 60],
      [2, '地铁', '60.0', 60],
    ]);
    assert.strictEqual(out.nodes[0].color, null, '根节点不带分类色，由 option 用主题墨色');
    assert.strictEqual(out.nodes[1].color, '#aa0000');
    assert.strictEqual(out.nodes[2].color, '#aa0001');
    assert.strictEqual(out.links.length, 5);
    assert.deepStrictEqual(
      out.links.map(l => [l.source, l.target, l.value]),
      [
        ['total', out.nodes[1].name, 40],
        [out.nodes[1].name, out.nodes[2].name, 30],
        [out.nodes[1].name, out.nodes[3].name, 10],
        ['total', out.nodes[4].name, 60],
        [out.nodes[4].name, out.nodes[5].name, 60],
      ]);
  });

  test('buildSankeyData 同名明细在不同分类下各占一个节点（节点名唯一，显示名保留）', () => {
    const data = [
      { name: 'A', children: [{ name: '同名', value: 30 }] },
      { name: 'B', children: [{ name: '同名', value: 70 }] },
    ];
    const out = L.chartData.buildSankeyData(data, 100);
    const names = out.nodes.map(n => n.name);
    assert.strictEqual(new Set(names).size, names.length, 'ECharts 按 name 认节点，重名会被并成一个');
    assert.deepStrictEqual(out.nodes.filter(n => n.depth === 2).map(n => n.display), ['同名', '同名']);
    assert.strictEqual(out.nodes[2].parent, 'A');
    assert.strictEqual(out.nodes[4].parent, 'B');
  });

  test('buildSankeyData 明细全部列出（不折「其他」）：节点、流量与占比一条不少', () => {
    const kids = Array.from({ length: 24 }, (_, i) => ({ name: 'd' + i, value: i + 1 }));
    const data = [
      { name: 'A', itemStyle: { color: '#aa0000' }, children: kids },
      { name: 'B', itemStyle: { color: '#00bb00' }, children: [{ name: 'only', value: 100 }] },
    ];
    const total = 300 + 100;
    const out = L.chartData.buildSankeyData(data, total);
    const aDetails = out.nodes.filter(n => n.parent === 'A' && n.depth === 2);
    assert.strictEqual(aDetails.length, 24, '每一项都要在图上，不折成「其他」');
    assert.ok(aDetails.every(n => n.display !== '其他'));
    assert.strictEqual(out.links.filter(l => l.source === 'c0').length, 24);
    const names = out.nodes.map(n => n.name);
    assert.strictEqual(new Set(names).size, names.length, '节点 name 仍须全局唯一');
  });

  test('sankeyHeight：节点少的月份仍用方图高度，节点多时按最高列长高到每节点一行字高', () => {
    assert.strictEqual(L.chartData.sankeyHeight({ nodes: [] }, 520), 520);
    const few = { nodes: [{ depth: 0 }, { depth: 1 }, { depth: 2 }, { depth: 2 }] };
    assert.strictEqual(L.chartData.sankeyHeight(few, 520), 520, '几项时保持正方图纸');
    const many = { nodes: Array.from({ length: 60 }, () => ({ depth: 2 })) };
    const h = L.chartData.sankeyHeight(many, 520);
    assert.ok(h > 520, '60 个明细节点必须长高');
    assert.ok(h * 0.92 / 60 >= 18, '每节点至少分到一行字高（18px）');
    assert.strictEqual(L.chartData.sankeyHeight({ nodes: Array.from({ length: 3 }, () => ({ depth: 2 })) }, 350), 350, '窄屏方图高度跟随宽度');
  });

  test('buildSankeyData 边界：total 缺省按数据求和 / 空数据只剩根 / 脏入参不抛错', () => {
    const data = [{ name: 'A', children: [{ name: 'x', value: 25 }] }];
    const auto = L.chartData.buildSankeyData(data, 0);
    assert.strictEqual(auto.total, 25);
    assert.strictEqual(auto.nodes[1].pct, '100.0');
    assert.strictEqual(auto.nodes[2].pct, '100.0');
    assert.deepStrictEqual(L.chartData.buildSankeyData([], 0).links, []);
    assert.deepStrictEqual(L.chartData.buildSankeyData([], 0).nodes.map(n => n.depth), [0]);
    assert.strictEqual(L.chartData.buildSankeyData(null, 0).nodes.length, 1);
    const weird = L.chartData.buildSankeyData([{ name: '无子项' }], 10);
    assert.deepStrictEqual(weird.links.map(l => l.value), [0]);
  });

  test('nodeValue 边界：叶子取自身值 / 无 value 无 children 归零 / 字符串值不予采纳', () => {
    assert.strictEqual(L.chartData.nodeValue({ value: 12 }), 12);
    assert.strictEqual(L.chartData.nodeValue({ value: 0 }), 0, 'value 为 0 是合法值，不该被当成缺失');
    assert.strictEqual(L.chartData.nodeValue({ children: [{ value: 1 }, { children: [{ value: 2 }] }] }), 3, '递归求和');
    assert.strictEqual(L.chartData.nodeValue({ name: '空' }), 0);
    assert.strictEqual(L.chartData.nodeValue(null), 0);
    assert.strictEqual(L.chartData.nodeValue(undefined), 0);
    assert.strictEqual(L.chartData.nodeValue({ value: '30' }), 30, '数字字符串照 ECharts 的惯例采纳（两处口径一致）');
    assert.strictEqual(L.chartData.nodeValue({ value: 'abc' }), 0, '非数字字符串归零，不污染求和');
  });

  /*
   * 点内环分类 → 右侧清单换成「该分类下的条目」。
   * ------------------------------------------------------------------------
   * 需求原话：「选中其中一个层级的时候，他右边的标签可以联动成选中的当前分类下的一些标签」。
   * 落地要解决三件事，全部下沉到这个纯函数：
   *   ① 显式选中优先于默认（默认 = 全部，即顶层分类列表）；
   *   ② 选中的分类必须真实存在（点完又被删掉/换维度时不能留下悬空状态）；
   *   ③ 条目级占比的**分母是该分类合计**，不是全局合计（否则一条明细的百分比加起来不是 100%）。
   */
  test('sunburstLegendRows 未选中时列顶层分类，占比分母为全局合计', () => {
    const data = [
      { name: '现金', children: [{ name: '招行', value: 100 }, { name: '汇丰', value: 50 }] },
      { name: '股票', children: [{ name: '沪深300', value: 250 }] },
    ];
    const out = L.chartData.sunburstLegendRows(data, 400, null);
    assert.deepStrictEqual(out.map(x => [x.name, x.value, x.pct]), [
      ['股票', 250, '62.5'],
      ['现金', 150, '37.5'],
    ]);
    assert.strictEqual(out[0].idx, 1, 'idx 仍指原 data 下标（供高亮联动）');
    assert.strictEqual(out[0].path, null, '未选中时无父节点路径');
  });

  test('sunburstLegendRows 选中分类后列其条目，占比分母换成该分类合计', () => {
    const data = [
      { name: '现金', children: [{ name: '招行', value: 100 }, { name: '汇丰', value: 50 }] },
      { name: '股票', children: [{ name: '沪深300', value: 250 }] },
    ];
    const out = L.chartData.sunburstLegendRows(data, 400, '现金');
    assert.deepStrictEqual(out.map(x => [x.name, x.value, x.pct]), [
      ['招行', 100, '66.7'],
      ['汇丰', 50, '33.3'],
    ]);
    assert.deepStrictEqual(out.map(x => x.path), [['现金', 0], ['现金', 1]]);
    assert.deepStrictEqual(out.map(x => x.idx), [0, 1], '分类内序号（同分类下高亮用）');
  });

  test('sunburstLegendRows 选中不存在的分类时回落为未选中（不留悬空状态）', () => {
    const data = [{ name: '现金', children: [{ name: '招行', value: 100 }] }];
    const missing = L.chartData.sunburstLegendRows(data, 100, '已被删掉的分类');
    assert.deepStrictEqual(missing.map(x => x.name), ['现金'], '回落为顶层列表');
    assert.strictEqual(missing[0].path, null);
  });

  test('sunburstLegendRows 选中无子项的分类时返回空列表（不抛错）', () => {
    const data = [{ name: '空分类', children: [] }];
    assert.deepStrictEqual(L.chartData.sunburstLegendRows(data, 0, '空分类'), []);
  });

  test('sunburstLegendRows 边界：缺失入参 / 未知形态的 children / 分母为零', () => {
    assert.deepStrictEqual(L.chartData.sunburstLegendRows(null, 100, null), []);
    assert.deepStrictEqual(L.chartData.sunburstLegendRows(undefined, undefined, undefined), []);
    // children 不是数组（脏数据）时按「无子项」处理，而不是崩掉整个清单
    const dirty = [{ name: 'A', children: 'oops' }, { name: 'B', children: [{ name: 'b', value: 5 }] }];
    const top = L.chartData.sunburstLegendRows(dirty, 5, null);
    assert.deepStrictEqual(top.map(x => x.name), ['B', 'A'], '脏节点按 0 计值，仍参与排序');
    assert.deepStrictEqual(L.chartData.sunburstLegendRows(dirty, 5, 'A'), [], '选中脏节点 → 空列表');
    const zero = L.chartData.sunburstLegendRows([{ name: 'X', children: [{ name: 'x', value: 0 }] }], 0, 'X');
    assert.deepStrictEqual(zero.map(x => [x.name, x.pct]), [['x', '0.0']]);
  });

  test('sunburstLegendRows 不改写入参', () => {
    const data = [{ name: 'A', children: [{ name: 'a', value: 2 }, { name: 'b', value: 1 }] }];
    const snap = JSON.stringify(data);
    L.chartData.sunburstLegendRows(data, 3, 'A');
    L.chartData.sunburstLegendRows(data, 3, null);
    assert.strictEqual(JSON.stringify(data), snap, '排序只在副本上做');
  });

  /*
   * 清单条目 → 图上扇区的路径。
   * 实测（真实 ECharts 5）：旭日图的 dataIndex 是**扁平化的树下标**，虚拟根占 0，
   * 于是「data 数组里的分类 N」对应的 path 是 [N]，「分类 N 下的第 k 个条目」是 [N, k]。
   * 曾经直接传顶层数组下标，导致悬停清单高亮到隔壁扇区（差一个）。
   */
  test('sunburstNodePath 给出「顶层下标 → 扁平树下标」的换算', () => {
    const data = [
      { name: '现金', children: [{ name: '招行' }, { name: '汇丰' }] },
      { name: '股票', children: [{ name: '沪深300' }] },
    ];
    assert.deepStrictEqual(L.chartData.sunburstNodePath(data, 0, null), 1, '第 0 个分类 → 扁平下标 1');
    assert.deepStrictEqual(L.chartData.sunburstNodePath(data, 1, null), 4, '第 1 个分类 → 扁平下标 4');
    assert.deepStrictEqual(L.chartData.sunburstNodePath(data, 0, 1), 3, '现金下第 1 个条目 → 扁平下标 3');
    assert.deepStrictEqual(L.chartData.sunburstNodePath(data, 1, 0), 5, '股票下第 0 个条目 → 扁平下标 5');
  });

  test('sunburstNodePath 边界：越界/缺失入参返回 null（调用方跳过高亮而不是乱亮）', () => {
    const data = [{ name: 'A', children: [{ name: 'a' }] }];
    assert.strictEqual(L.chartData.sunburstNodePath(null, 0, null), null);
    assert.strictEqual(L.chartData.sunburstNodePath(data, 5, null), null, '分类越界');
    assert.strictEqual(L.chartData.sunburstNodePath(data, 0, 7), null, '条目越界');
    assert.strictEqual(L.chartData.sunburstNodePath(data, -1, null), null);
    assert.strictEqual(L.chartData.sunburstNodePath([{ name: 'A' }], 0, 0), null);
  });

  test('sunburstLegendRows 不改写入参（图表 setOption 复用同一份 data 数组）', () => {
    const data = [{ name: 'A', value: 1 }, { name: 'B', value: 2 }];
    const snapshot = JSON.stringify(data);
    L.chartData.sunburstLegendRows(data, 3, null);
    assert.strictEqual(JSON.stringify(data), snapshot, '排序必须在副本上做');
  });

  /*
   * 旭日图的「视图」：喂给图的数据与分母，必须由清单的选中态派生。
   * ------------------------------------------------------------------------
   * 修的是一个真 bug：ECharts 自己还有一套 view root（nodeClick 会改它），
   * 与清单的 sunburstLegendSel 各自为政，于是「返回全部分类」只清了清单，
   * 图仍停在下钻层（用户原话：「返回到整个全景的时候，依然展示的是具体分类的值」）。
   * 让喂给图的数据就是选中分类本身，图上便没有第二套状态可漂。
   */
  test('sunburstDrillView 未选中时原样返回全量与给定分母', () => {
    const data = [{ name: '现金', children: [{ name: '招行', value: 100 }] }, { name: '股票', value: 250 }];
    const snap = JSON.stringify(data);
    const view = L.chartData.sunburstDrillView(data, 400, null);
    assert.strictEqual(view.data, data, '未下钻时直接复用入参（每帧重建数组没有意义）');
    assert.strictEqual(view.total, 400, '分母仍是调用方给的筛选合计');
    assert.strictEqual(JSON.stringify(data), snap, '不改写入参');
    assert.strictEqual(L.chartData.sunburstDrillView(data, 400, '').data, data);
    assert.strictEqual(L.chartData.sunburstDrillView(data, 400, undefined).total, 400);
  });

  test('sunburstDrillView 选中分类时只喂该分类，分母换成该分类合计', () => {
    const data = [
      { name: '现金', children: [{ name: '招行', value: 100 }, { name: '汇丰', value: 50 }] },
      { name: '股票', children: [{ name: '沪深300', value: 250 }] },
    ];
    const view = L.chartData.sunburstDrillView(data, 400, '现金');
    assert.deepStrictEqual(view.data.map(x => x.name), ['现金'], '下钻 = 图的数据只剩该分类');
    // 分类节点不带 value，分母必须按 children 求和（与扇区大小同源）
    assert.strictEqual(view.total, 150, '分母换成该分类合计，不是全局 400');
    assert.strictEqual(L.chartData.sunburstDrillView(data, 400, '股票').total, 250);
  });

  test('sunburstDrillView 边界：缺失入参 / 选中不存在的分类 / 分母非数字 / 空分类', () => {
    assert.deepStrictEqual(L.chartData.sunburstDrillView(null, 100, '现金'), { data: [], total: 100 });
    assert.deepStrictEqual(L.chartData.sunburstDrillView(undefined, undefined, null), { data: [], total: 0 });
    const data = [{ name: '现金', children: [{ name: '招行', value: 100 }] }];
    assert.strictEqual(L.chartData.sunburstDrillView(data, 100, '已被删掉的分类').data, data);
    assert.strictEqual(L.chartData.sunburstDrillView(data, 100, '已被删掉的分类').total, 100);
    assert.strictEqual(L.chartData.sunburstDrillView(data, 'abc', null).total, 0);
    assert.deepStrictEqual(L.chartData.sunburstDrillView([{ name: '空' }], 100, '空').total, 0);
  });

  test('pctStr 占比字符串与分母为零兜底', () => {
    assert.strictEqual(L.money.pctStr(50, 200), '25.0');
    assert.strictEqual(L.money.pctStr(1, 3), '33.3');
    assert.strictEqual(L.money.pctStr(0, 0), '0.0');
    assert.strictEqual(L.money.pctStr(10, 0), '0.0');
  });

  test('percentSeriesData 保留 raw 并给出百分比数值, 分母为零兜底', () => {
    const out = L.chartData.percentSeriesData([50, 150], [200, 200]);
    assert.deepStrictEqual(out, [
      { value: 25, raw: 50 },
      { value: 75, raw: 150 },
    ]);
    const zero = L.chartData.percentSeriesData([10], [0]);
    assert.strictEqual(zero[0].value, 0);
    assert.strictEqual(zero[0].raw, 10);
  });

  test('pruneLegendSelected 只保留当前存在的系列名，不改入参', () => {
    const sel = { 股票: false, 债券: true, 现金: true, 旧分类标签: false };
    const out = L.chartData.pruneLegendSelected(sel, ['股票', '债券', '现金']);
    assert.deepStrictEqual(out, { 股票: false, 债券: true, 现金: true });
    assert.strictEqual(sel['旧分类标签'], false);
    assert.deepStrictEqual(Object.keys(sel).sort(), ['债券', '旧分类标签', '现金', '股票'].sort());
  });

  test('pruneLegendSelected 兼容缺失/非法入参，保留 false 值', () => {
    assert.deepStrictEqual(L.chartData.pruneLegendSelected(null, ['a']), {});
    assert.deepStrictEqual(L.chartData.pruneLegendSelected({ a: false }, null), {});
    assert.deepStrictEqual(L.chartData.pruneLegendSelected(undefined, undefined), {});
    assert.deepStrictEqual(L.chartData.pruneLegendSelected({ a: false }, ['a']), { a: false });
  });
});

// ========== 补充边界（既有函数）==========
describe('补充边界', () => {
  test('getAssetRate 兼容旧版 expectedRate 字段, 新字段优先', () => {
    assert.strictEqual(L.income.getAssetRate({ expectedRate: 8 }, 'min'), 8);
    assert.strictEqual(L.income.getAssetRate({ expectedRateMin: 5, expectedRate: 99 }, 'min'), 5);
    assert.strictEqual(L.income.getAssetRate({}, 'max'), 0);
  });
  test('toCNY 汇率字段缺失按 1 兜底', () => {
    globalThis.state = freshState({ rates: { CNY: 1, HKD: 0.9, USD: 7.2 } }); // 无 EUR
    assert.strictEqual(L.money.toCNY(100, 'EUR'), 100);
  });
  test('amountAtRates 显式汇率表折算：缺失兑底/非法金额归零，与图表色块同口径', () => {
    assert.strictEqual(L.money.amountAtRates(100, 'HKD', { HKD: 0.9 }), 90);
    assert.strictEqual(L.money.amountAtRates(100, 'USD', { CNY: 1 }), 100); // 币种不在表中按 1
    assert.strictEqual(L.money.amountAtRates(100, 'HKD', null), 100);       // 汇率表缺失按 1
    assert.strictEqual(L.money.amountAtRates(null, 'HKD', { HKD: 0.9 }), 0); // 金额缺失归零
    assert.strictEqual(L.money.amountAtRates('50', 'HKD', { HKD: 0.8 }), 40); // 字符串金额转数字
    assert.strictEqual(L.money.amountAtRates(NaN, 'HKD', { HKD: 0.9 }), 0);   // NaN 防御
  });
  test('moneyStr 负数 / 零 / 小数', () => {
    assert.strictEqual(L.money.moneyStr(-1234.5), '-1,234.5');
    assert.strictEqual(L.money.moneyStr(0), '0');
    assert.strictEqual(L.money.moneyStr(1234.567), '1,234.567');
  });
  test('migrateState 保留已存在的 currency 内置分类', () => {
    globalThis.state = freshState({ categories: [{ id: 'currency', name: '货币类型', builtin: true, tags: ['CNY', 'HKD', 'USD'] }] });
    const before = state.categories.length;
    L.migrate.migrateState();
    assert.strictEqual(state.categories.length, before);
    assert.strictEqual(state.categories.find(c => c.id === 'currency').tags.length, 3);
  });
});

describe('备份 daysBetweenStr / backup 设置兜底', () => {
  test('daysBetweenStr 同日 / 正负差', () => {
    assert.strictEqual(L.date.daysBetweenStr('2024-05-01', '2024-05-01'), 0);
    assert.strictEqual(L.date.daysBetweenStr('2024-05-01', '2024-05-08'), 7);
    assert.strictEqual(L.date.daysBetweenStr('2024-05-08', '2024-05-01'), -7);
  });
  test('daysBetweenStr 跨月 / 跨年边界', () => {
    assert.strictEqual(L.date.daysBetweenStr('2024-02-28', '2024-03-01'), 2); // 2024 闰年
    assert.strictEqual(L.date.daysBetweenStr('2023-12-31', '2024-01-01'), 1);
  });
  test('daysBetweenStr 非法输入返回 null', () => {
    assert.strictEqual(L.date.daysBetweenStr('', '2024-05-01'), null);
    assert.strictEqual(L.date.daysBetweenStr('2024-05-01', 'bad'), null);
    assert.strictEqual(L.date.daysBetweenStr(null, null), null);
  });
  test('migrateState 补全缺失的 backup 设置（默认每天）', () => {
    globalThis.state = freshState({}); // 无 backup 字段
    L.migrate.migrateState();
    assert.deepStrictEqual(state.backup, { autoFreq: 'daily', lastBackup: null });
  });
  test('migrateState 非法频率归位 daily，合法值保留', () => {
    globalThis.state = freshState({ backup: { autoFreq: 'monthly' } });
    L.migrate.migrateState();
    assert.strictEqual(state.backup.autoFreq, 'daily');
    globalThis.state = freshState({ backup: { autoFreq: 'weekly' } });
    L.migrate.migrateState();
    assert.strictEqual(state.backup.autoFreq, 'weekly');
    globalThis.state = freshState({ backup: { autoFreq: 'off' } });
    L.migrate.migrateState();
    assert.strictEqual(state.backup.autoFreq, 'off');
  });
  test('daysBetweenStr 宽容单数字月日（行为锁定）', () => {
    assert.strictEqual(L.date.daysBetweenStr('2024-5-1', '2024-5-2'), 1);
  });
});

describe('备份决策 normalizeBackupFreq / hasAnyBackupWorthyData / shouldAutoBackup / backupStaleDays', () => {
  const withBackup = (backup, extra = {}) =>
    freshState(Object.assign({ assets: [{ amount: 100, currency: 'CNY' }], backup }, extra));

  test('阈值常量契约：提醒阈值为 7 天', () => {
    assert.strictEqual(L.backup.BACKUP_STALE_DAYS, 7);
  });

  test('normalizeBackupFreq 白名单归一', () => {
    assert.strictEqual(L.backup.normalizeBackupFreq('daily'), 'daily');
    assert.strictEqual(L.backup.normalizeBackupFreq('weekly'), 'weekly');
    assert.strictEqual(L.backup.normalizeBackupFreq('off'), 'off');
    assert.strictEqual(L.backup.normalizeBackupFreq('monthly'), 'daily'); // 非法字符串
    assert.strictEqual(L.backup.normalizeBackupFreq(undefined), 'daily');
    assert.strictEqual(L.backup.normalizeBackupFreq(null), 'daily');
    assert.strictEqual(L.backup.normalizeBackupFreq(''), 'daily');
  });

  test('backupNoteText 上次备份文案（「备份与导入」与设置弹窗共用）', () => {
    assert.strictEqual(L.backup.backupNoteText(null, '2024-05-01'), '尚未备份过');
    assert.strictEqual(L.backup.backupNoteText(undefined, '2024-05-01'), '尚未备份过');
    assert.strictEqual(L.backup.backupNoteText('', '2024-05-01'), '尚未备份过');
    assert.strictEqual(L.backup.backupNoteText('2024-05-01', '2024-05-01'), '上次备份 2024-05-01（今天）');
    assert.strictEqual(L.backup.backupNoteText('2024-04-20', '2024-05-01'), '上次备份 2024-04-20');
  });

  test('hasAnyBackupWorthyData：任一数据源非空即真，全空/缺字段为假', () => {
    assert.strictEqual(L.backup.hasAnyBackupWorthyData(freshState({})), false);
    assert.strictEqual(L.backup.hasAnyBackupWorthyData({}), false);
    assert.strictEqual(L.backup.hasAnyBackupWorthyData(), false);
    assert.strictEqual(L.backup.hasAnyBackupWorthyData(freshState({ assets: [{}] })), true);
    assert.strictEqual(L.backup.hasAnyBackupWorthyData(freshState({ expenses: [{ amount: 5 }] })), true);
    assert.strictEqual(L.backup.hasAnyBackupWorthyData(freshState({ snapshots: [{ month: '2024-01' }] })), true);
    assert.strictEqual(
      L.backup.hasAnyBackupWorthyData(freshState({ assets: [], expenses: [], snapshots: [] })), false);
  });

  test('shouldAutoBackup：关闭或无数据恒否', () => {
    assert.strictEqual(L.backup.shouldAutoBackup(withBackup({ autoFreq: 'off' }), '2024-05-01'), false);
    assert.strictEqual(
      L.backup.shouldAutoBackup(freshState({ backup: { autoFreq: 'daily' } }), '2024-05-01'), false);
  });

  test('shouldAutoBackup daily：从未备份→是；今天已备份→否；隔天→是', () => {
    assert.strictEqual(L.backup.shouldAutoBackup(withBackup({ autoFreq: 'daily' }), '2024-05-01'), true);
    assert.strictEqual(
      L.backup.shouldAutoBackup(withBackup({ autoFreq: 'daily', lastBackup: '2024-05-01' }), '2024-05-01'), false);
    assert.strictEqual(
      L.backup.shouldAutoBackup(withBackup({ autoFreq: 'daily', lastBackup: '2024-04-30' }), '2024-05-01'), true);
  });

  test('shouldAutoBackup weekly：不足 7 天否，满 7 天是', () => {
    const wk = (last) => withBackup({ autoFreq: 'weekly', lastBackup: last });
    assert.strictEqual(L.backup.shouldAutoBackup(wk('2024-04-25'), '2024-05-01'), false); // 恰好 6 天
    assert.strictEqual(L.backup.shouldAutoBackup(wk('2024-04-24'), '2024-05-01'), true);  // 恰好 7 天
  });

  test('shouldAutoBackup：取消 / 回退下载 / 日期损坏都算「今天还没备份」→ 当天再次询问', () => {
    // 用户实测「取消后第二次进来就没了」：旧实现把「回退下载」记成 lastAutoDownload，
    // 于是当天再进来什么都不做——文件没落盘，节流账却已记上。
    assert.strictEqual(
      L.backup.shouldAutoBackup(withBackup({ autoFreq: 'daily', lastAutoDownload: '2024-05-01' }), '2024-05-01'), true,
      '只有「尝试过下载」的记录、没有确认写入时，当天仍应再次询问');
    assert.strictEqual(
      L.backup.shouldAutoBackup(withBackup({ autoFreq: 'daily', lastBackup: 'garbage' }), '2024-05-01'), true);
    const noBackupObj = freshState({ assets: [{ amount: 1 }] });
    assert.strictEqual(L.backup.shouldAutoBackup(noBackupObj, '2024-05-01'), true);
    noBackupObj.backup = { autoFreq: 'daily', lastBackup: '2024-05-01' };
    assert.strictEqual(L.backup.shouldAutoBackup(noBackupObj, '2024-05-01'), false);
  });

  test('backupStaleDays：恰好 7 天不提醒，8 天提醒并返回天数', () => {
    assert.strictEqual(
      L.backup.backupStaleDays(withBackup({ autoFreq: 'daily', lastBackup: '2024-04-24' }), '2024-05-01'), null);
    assert.strictEqual(
      L.backup.backupStaleDays(withBackup({ autoFreq: 'daily', lastBackup: '2024-04-23' }), '2024-05-01'), 8);
  });

  test('backupStaleDays：无数据 / 从未备份 / 日期损坏 → null 不打扰', () => {
    assert.strictEqual(
      L.backup.backupStaleDays(freshState({ backup: { autoFreq: 'daily', lastBackup: '2020-01-01' } }), '2024-05-01'), null);
    assert.strictEqual(
      L.backup.backupStaleDays(withBackup({ autoFreq: 'daily', lastBackup: null }), '2024-05-01'), null);
    assert.strictEqual(
      L.backup.backupStaleDays(withBackup({ autoFreq: 'daily', lastBackup: 'bad-date' }), '2024-05-01'), null);
  });
});

describe('备份文件夹 / 文件名 / 写入目标 / 结果文案', () => {
  test('backupJSONText：剥离快照加工字段 totalCNY，其余原样、两空格缩进、不改入参', () => {
    const src = freshState({
      snapshots: [
        { month: '2024-05', totalCNY: 123, note: 'a', assets: [{ id: 'x', amount: 1 }] },
        { month: '2024-06', note: 'b', assets: [] },
      ],
    });
    const text = L.backup.backupJSONText(src);
    const parsed = JSON.parse(text);
    assert.ok(!('totalCNY' in parsed.snapshots[0]), '导出文件里不得留 totalCNY');
    assert.strictEqual(parsed.snapshots[1].month, '2024-06');
    assert.strictEqual(src.snapshots[0].totalCNY, 123, '不得修改传入的 state');
    assert.match(text, /^\{\n {2}"rates"/, '两空格缩进的 JSON');
  });

  test('backupJSONText：空 / null 输入不抛错', () => {
    assert.strictEqual(L.backup.backupJSONText(null), '{}');
    assert.strictEqual(L.backup.backupJSONText({}), '{}');
    assert.strictEqual(L.backup.backupJSONText({ snapshots: null }), '{\n  "snapshots": null\n}');
  });

  test('backupFileName：当天基础名，第 2 次起加后缀', () => {
    assert.strictEqual(L.backup.backupFileName('2024-05-01'), 'wealth-data-2024-05-01.json');
    assert.strictEqual(L.backup.backupFileName('2024-05-01', 1), 'wealth-data-2024-05-01.json');
    assert.strictEqual(L.backup.backupFileName('2024-05-01', 2), 'wealth-data-2024-05-01-2.json');
    assert.strictEqual(L.backup.backupFileName('2024-05-01', 3), 'wealth-data-2024-05-01-3.json');
    for (const bad of [0, -1, 1.5, NaN, '2', null, undefined]) {
      assert.strictEqual(L.backup.backupFileName('2024-05-01', bad), 'wealth-data-2024-05-01.json');
    }
  });

  test('backupWritePlan：能弹系统文件窗口 → file；不能 → 回退下载', () => {
    assert.deepStrictEqual(L.backup.backupWritePlan({ supportsPicker: true }), { target: 'file' });
    assert.deepStrictEqual(L.backup.backupWritePlan({ supportsPicker: false }), { target: 'download' });
    assert.deepStrictEqual(L.backup.backupWritePlan({}), { target: 'download' });
    assert.deepStrictEqual(L.backup.backupWritePlan(), { target: 'download' });
  });

  test('backupWritePlan：目录 / 权限 / 手势都改不了落点（不再静默写目录是唯一口径）', () => {
    const variants = [
      { mode: 'auto', hasDir: true, permission: 'granted', supportsDir: true, supportsPicker: true },
      { mode: 'manual', hasDir: true, permission: 'granted', userGesture: true, supportsDir: true, supportsPicker: true },
      { mode: 'manual', hasDir: false, userGesture: true, supportsPicker: true },
      { mode: 'auto', hasDir: true, permission: 'prompt', supportsPicker: true },
    ];
    for (const v of variants) {
      assert.deepStrictEqual(L.backup.backupWritePlan(v), { target: 'file' },
        '一律过系统文件窗口：窗口位置由 startIn（所选目录）决定，不再直接写目录');
    }
  });

  test('backupPromptText：自动备份的确认框文案（文件名 + 目录名，缺省不留空括号）', () => {
    assert.deepStrictEqual(
      L.backup.backupPromptText('auto', 'wealth-data-2024-05-01.json', '账本备份'),
      { msg: '今日自动备份：wealth-data-2024-05-01.json → 「账本备份」', title: '自动备份' });
    assert.deepStrictEqual(
      L.backup.backupPromptText('auto', 'wealth-data-2024-05-01.json', ''),
      { msg: '今日自动备份：wealth-data-2024-05-01.json', title: '自动备份' });
    assert.deepStrictEqual(
      L.backup.backupPromptText('auto', 'wealth-data-2024-05-01.json', null),
      { msg: '今日自动备份：wealth-data-2024-05-01.json', title: '自动备份' });
    assert.deepStrictEqual(
      L.backup.backupPromptText('manual', 'wealth-data-2024-05-01.json', '账本备份'),
      { msg: '导出备份：wealth-data-2024-05-01.json → 「账本备份」', title: '导出备份' });
  });

  test('backupResultNotice：确认写入才记 lastBackup', () => {
    assert.deepStrictEqual(
      L.backup.backupResultNotice({ mode: 'manual', target: 'file', status: 'written' }),
      { msg: '数据已导出', type: 'success', recordBackup: true });
    assert.deepStrictEqual(
      L.backup.backupResultNotice({ mode: 'auto', target: 'file', status: 'written', folderName: '账本' }),
      { msg: '已自动备份到「账本」', type: 'success', recordBackup: true });
    assert.deepStrictEqual(
      L.backup.backupResultNotice({ mode: 'auto', target: 'file', status: 'written' }),
      { msg: '已自动备份', type: 'success', recordBackup: true });
  });

  test('backupResultNotice：回退下载没有回执，两条路径都不记「已备份」', () => {
    for (const mode of ['auto', 'manual']) {
      assert.deepStrictEqual(
        L.backup.backupResultNotice({ mode, target: 'download', status: 'downloaded' }),
        { msg: '已开始下载，请在下载栏确认', type: 'info', recordBackup: false });
    }
  });

  test('backupResultNotice：取消 / 失败一律不记成功，取消连节流都不写（否则当天不再询问）', () => {
    for (const mode of ['auto', 'manual']) {
      assert.deepStrictEqual(
        L.backup.backupResultNotice({ mode, target: 'file', status: 'cancelled' }),
        { msg: '已取消备份', type: 'info', recordBackup: false },
        '取消后当天再进来必须还能再问一次');
    }
    assert.deepStrictEqual(
      L.backup.backupResultNotice({ mode: 'auto', target: 'file', status: 'error' }),
      { msg: '导出失败，请重试', type: 'error', recordBackup: false });
  });

  test('backupDirNoteText：目录只作文件窗口起点，不再承诺直接写入', () => {
    assert.strictEqual(L.backup.backupDirNoteText(false, null, true), '未选择，文件窗口默认打开上次的目录');
    assert.strictEqual(L.backup.backupDirNoteText(false, null, false), '当前浏览器不支持选择文件夹，备份将下载到「下载」文件夹');
    assert.strictEqual(L.backup.backupDirNoteText(true, '账本备份', true), '已选择「账本备份」，文件窗口默认打开这里');
    assert.strictEqual(L.backup.backupDirNoteText(true, '', true), '已选择「备份文件夹」，文件窗口默认打开这里');
    assert.strictEqual(L.backup.backupDirNoteText(true, '账本备份', false), '已选择「账本备份」，但当前浏览器不支持指定目录，文件窗口从默认位置打开');
  });
});

describe('备份加密 vault（密钥不随备份走）', () => {
  const PASS = 'correct horse battery';
  const plain = JSON.stringify({ categories: [{ id: 'c1', name: '现金' }], assets: [{ id: 'a1', amount: 1 }] });

  test('isEncryptedBackup：只认结构标记，明文备份与半成品都不算', () => {
    assert.strictEqual(L.vault.isEncryptedBackup(JSON.parse(plain)), false);
    for (const bad of [null, undefined, {}, 'x', { format: L.vault.BACKUP_ENC_FORMAT },
      { format: L.vault.BACKUP_ENC_FORMAT, payload: 'x' }]) {
      assert.strictEqual(L.vault.isEncryptedBackup(bad), false, JSON.stringify(bad) + ' 不得被当成密文');
    }
  });

  test('passphraseTooShort：少于下限才算短，空与 null 同样算短', () => {
    const min = L.vault.BACKUP_PASSPHRASE_MIN;
    assert.strictEqual(L.vault.passphraseTooShort('a'.repeat(min)), false);
    assert.strictEqual(L.vault.passphraseTooShort('a'.repeat(min - 1)), true);
    assert.strictEqual(L.vault.passphraseTooShort(''), true);
    assert.strictEqual(L.vault.passphraseTooShort(null), true);
  });

  test('加密→解密往返：内容一致，文件里看不到明文', async () => {
    const text = await L.vault.encryptBackup(plain, PASS);
    const env = JSON.parse(text);
    assert.strictEqual(L.vault.isEncryptedBackup(env), true);
    assert.ok(!text.includes('现金'), '密文里不得出现账本原文');
    assert.ok(!text.includes('amount'), '密文里不得出现字段名');
    assert.strictEqual(await L.vault.decryptBackup(env, PASS), plain);
  });

  test('每次加密的盐与 IV 都不同（同一密钥同一内容也不得产出同一份密文）', async () => {
    const a = JSON.parse(await L.vault.encryptBackup(plain, PASS));
    const b = JSON.parse(await L.vault.encryptBackup(plain, PASS));
    assert.notStrictEqual(a.kdf.salt, b.kdf.salt);
    assert.notStrictEqual(a.cipher.iv, b.cipher.iv);
    assert.notStrictEqual(a.payload, b.payload);
  });

  test('密钥不对 / 密文被改 / 头部被改：一律解不开（不返回半真半假的内容）', async () => {
    const env = JSON.parse(await L.vault.encryptBackup(plain, PASS));
    await assert.rejects(() => L.vault.decryptBackup(env, PASS + 'x'));

    const flipped = Object.assign({}, env, { payload: env.payload.slice(0, -4) + (env.payload.slice(-4) === 'AAAA' ? 'BBBB' : 'AAAA') });
    await assert.rejects(() => L.vault.decryptBackup(flipped, PASS), '密文被改必须失败');

    const retitled = Object.assign({}, env, { version: env.version + 1 });
    await assert.rejects(() => L.vault.decryptBackup(retitled, PASS), '版本号是认证数据的一部分，改过就不是同一把钥匙');
  });

  test('外来文件里天文的迭代数先把页面卡死：超上限按上限算（很快就会失败而不是挂住）', async () => {
    const env = JSON.parse(await L.vault.encryptBackup(plain, PASS));
    const hostile = Object.assign({}, env, { kdf: Object.assign({}, env.kdf, { iterations: 1e12 }) });
    const t0 = Date.now();
    await assert.rejects(() => L.vault.decryptBackup(hostile, PASS));
    assert.ok(Date.now() - t0 < 15000, '超过上限的迭代数不得真的跑完（那样等于让一个文件卡死页面）');
  });

  test('导出模式文案：设了就加密', () => {
    assert.strictEqual(L.vault.backupModeText(true), '导出加密');
    assert.strictEqual(L.vault.backupModeText(false), '导出明文');
  });

  test('非安全环境下拒绝加密，而不是默默写成明文', async () => {
    const saved = Object.getOwnPropertyDescriptor(globalThis.crypto, 'subtle');
    Object.defineProperty(globalThis.crypto, 'subtle', { value: undefined, configurable: true });
    try {
      await assert.rejects(() => L.vault.encryptBackup(plain, PASS), (e) => e.name === 'no-webcrypto');
    } finally {
      if (saved) Object.defineProperty(globalThis.crypto, 'subtle', saved);
    }
  });
});

describe('导出失败的对外口径 exportErrorNotice', () => {
  const notice = (e, stage) => L.backup.exportErrorNotice(e, stage);
  const named = (name) => Object.assign(new Error('x'), { name });

  test('环境类错误各说该改什么：开窗口 / 写位置 / 文件被占 / 磁盘满 / 不能加密', () => {
    assert.strictEqual(notice(named('NotAllowedError'), 'picker').msg,
      '浏览器没允许打开保存窗口（多半是扩展或策略拦下了），换 Chrome / Edge 或先清空「备份文件夹」再试');
    assert.strictEqual(notice(named('NotAllowedError'), 'write').msg, '浏览器不允许写入这个位置，换一个文件夹再试');
    assert.strictEqual(notice(named('NoModificationAllowedError'), 'write').msg,
      '这个文件现在写不进去（可能正被其他程序打开），换个位置再试');
    assert.strictEqual(notice(named('QuotaExceededError'), 'write').msg, '磁盘没有空间了，无法写入');
    assert.strictEqual(notice(named('no-webcrypto'), 'write').msg,
      '这个页面不是安全环境（https 或 localhost），不能加密；换地址打开，或先清空导出密钥');
  });

  test('认不出来的错误说清是哪一步，并带上错误名（一句反馈就能定位）', () => {
    assert.strictEqual(notice(named('TypeError'), 'write').msg, '导出失败：写文件这一步没成功（TypeError）');
    assert.strictEqual(notice(named('TypeError'), 'encrypt').msg, '导出失败：加密这一步没成功（TypeError）');
    assert.strictEqual(notice(named('TypeError'), 'picker').msg, '导出失败：打开保存窗口这一步没成功（TypeError）');
    assert.strictEqual(notice(null, 'write').msg, '导出失败：写文件这一步没成功');
    assert.strictEqual(notice(undefined).msg, '导出失败：写文件这一步没成功');
  });

  test('句柄不是文件句柄：说得出名字，不装成 TypeError', () => {
    assert.strictEqual(notice(named('bad-handle'), 'write').msg, '保存窗口给回来的句柄不能用（被扩展或浏览器改过），换个浏览器再试');
  });

  test('失败一律不记「已备份」（当天再进来还会再问一次）', () => {
    for (const n of ['NotAllowedError', 'NoModificationAllowedError', 'QuotaExceededError', 'no-webcrypto', 'TypeError']) {
      const r = notice(named(n), 'write');
      assert.deepStrictEqual([r.type, r.recordBackup], ['error', false], n);
      assert.ok(r.msg.length > 0);
    }
  });
});

describe('汇率刷新提示决策 rateFallbackNotice（统一提示便条）', () => {
  test('有缓存可回退 → 中性便条 info「使用缓存汇率」（注意但不报警）', () => {
    assert.deepStrictEqual(L.backup.rateFallbackNotice(true), { msg: '使用缓存汇率', type: 'info' });
  });

  test('连缓存都没有 → 报警便条 error「汇率获取失败」', () => {
    assert.deepStrictEqual(L.backup.rateFallbackNotice(false), { msg: '汇率获取失败', type: 'error' });
  });

  test('返回对象形状稳定：msg + type 两字段，供 fetchRates 直接展开给 toast', () => {
    for (const v of [true, false]) {
      const n = L.backup.rateFallbackNotice(v);
      assert.strictEqual(typeof n.msg, 'string');
      assert.ok(n.msg.length > 0);
      assert.ok(['info', 'error'].includes(n.type));
      assert.strictEqual(Object.keys(n).length, 2);
    }
    // 两种分支的 type 必须不同，否则语义色失去区分意义
    assert.notStrictEqual(L.backup.rateFallbackNotice(true).type, L.backup.rateFallbackNotice(false).type);
  });
});

describe('汇率响应校验 ratesFromApi（脏响应不得污染 state.rates）', () => {
  test('正常响应：按「1 外币 = X CNY」取倒数，CNY 恒为 1', () => {
    const r = L.backup.ratesFromApi({ hkd: 0.92, usd: 7.24 });
    assert.strictEqual(r.CNY, 1);
    assert.ok(Math.abs(r.HKD - 1 / 0.92) < 1e-12);
    assert.ok(Math.abs(r.USD - 1 / 7.24) < 1e-12);
    assert.strictEqual(typeof r.fetchedAt, 'string');
  });

  test('字段缺失 / 非数字 / 0 / 负数 / 非有限值一律拒绝（返回 null，调用方走既有回退）', () => {
    for (const bad of [
      undefined, null, {},
      { hkd: 0.92 }, { usd: 7.24 },
      { hkd: '0.92', usd: 7.24 },
      { hkd: 0, usd: 7.24 },
      { hkd: -1, usd: 7.24 },
      { hkd: NaN, usd: 7.24 },
      { hkd: Infinity, usd: 7.24 },
      { hkd: null, usd: 7.24 },
      { hkd: {}, usd: 7.24 },
    ]) {
      assert.strictEqual(L.backup.ratesFromApi(bad), null, `应拒绝：${JSON.stringify(bad)}`);
    }
  });

  test('返回对象的键固定为三币种 + fetchedAt（不把 API 的其它字段带进来）', () => {
    const r = L.backup.ratesFromApi({ hkd: 0.92, usd: 7.24, eur: 0.85 });
    assert.deepStrictEqual(Object.keys(r).sort(), ['CNY', 'HKD', 'USD', 'fetchedAt']);
  });
});

describe('金额格式化 money2（从 index.html 下沉，表格/对比/tooltip 展示态共用）', () => {
  test('千分位 + 恒两位小数，与 formatCNY 差异仅在无 ¥ 符号', () => {
    assert.strictEqual(L.money.money2(1234.5), '1,234.50');
    assert.strictEqual(L.money.money2(1234567.891), '1,234,567.89');
    assert.strictEqual(L.money.money2(0), '0.00');
    assert.strictEqual(L.money.money2(-9876.5), '-9,876.50');
  });

  test('字符串数字与非法输入的防御：走 Number() 强转（null→0）', () => {
    assert.strictEqual(L.money.money2('1234.5'), '1,234.50');
    assert.strictEqual(L.money.money2(null), '0.00');
  });

  test('非有限值（undefined/NaN/Infinity）返回空串，不渲染出 NaN', () => {
    assert.strictEqual(L.money.money2(undefined), '');
    assert.strictEqual(L.money.money2(NaN), '');
    assert.strictEqual(L.money.money2(Infinity), '');
    assert.strictEqual(L.money.money2('abc'), '');
  });
});

describe('颜色数学 hexToRgba（从 index.html 下沉，chips ring 半透明描边用）', () => {
  test('#RRGGBB + alpha → rgba() 四段整数', () => {
    assert.strictEqual(L.color.hexToRgba('#ff0000', 0.45), 'rgba(255,0,0,0.45)');
    assert.strictEqual(L.color.hexToRgba('#00bfff', 1), 'rgba(0,191,255,1)');
    assert.strictEqual(L.color.hexToRgba('#B4841A', 0), 'rgba(180,132,26,0)');
  });
});

describe('消费月份列表 expenseMonths（月份筛选与趋势维度下拉共用）', () => {
  test('去重、降序、按 YYYY-MM 截取', () => {
    const exps = [
      { date: '2024-03-15' }, { date: '2024-01-02' },
      { date: '2024-03-20' }, { date: '2024-12-31' },
    ];
    assert.deepStrictEqual(L.expense.expenseMonths(exps), ['2024-12', '2024-03', '2024-01']);
  });

  test('防御缺失/空 date 的脏记录（原先图表下拉那份不防御会抛异常）', () => {
    assert.deepStrictEqual(L.expense.expenseMonths([{ date: '' }, {}, { date: '2024-05-01' }]), ['2024-05']);
    assert.deepStrictEqual(L.expense.expenseMonths([]), []);
    assert.deepStrictEqual(L.expense.expenseMonths(null), []);
    assert.deepStrictEqual(L.expense.expenseMonths(undefined), []);
  });
});

describe('消费标签筛选下拉（类别作不可选分组头）tagFilterValue / parseTagFilter / expenseTagFilterGroups / hasTagFilterOption', () => {
  test('编码与解码互逆：选中值 = catId + 分隔符 + tag', () => {
    assert.deepStrictEqual(L.expense.parseTagFilter(L.expense.tagFilterValue('c1', '餐饮')), { catId: 'c1', tag: '餐饮' });
    assert.deepStrictEqual(L.expense.parseTagFilter(L.expense.tagFilterValue('1726-a', '交通·地铁')), { catId: '1726-a', tag: '交通·地铁' });
  });

  test('标签含分隔符/HTML 特殊字符时解码无损（解析取首个分隔符，tag 保尾）', () => {
    const weird = 'a\u0001b"\'<&>';
    assert.deepStrictEqual(L.expense.parseTagFilter(L.expense.tagFilterValue('c1', weird)), { catId: 'c1', tag: weird });
    assert.deepStrictEqual(L.expense.parseTagFilter(L.expense.tagFilterValue('c1', '含分隔符\u0001')), { catId: 'c1', tag: '含分隔符\u0001' });
  });

  test('空值/缺分隔符/空分类 id/空标签一律解码为 null（视作未筛选）', () => {
    assert.strictEqual(L.expense.parseTagFilter(''), null);
    assert.strictEqual(L.expense.parseTagFilter(null), null);
    assert.strictEqual(L.expense.parseTagFilter(undefined), null);
    assert.strictEqual(L.expense.parseTagFilter('餐饮'), null, '缺分隔符');
    assert.strictEqual(L.expense.parseTagFilter('\u0001餐饮'), null, '分类 id 为空');
    assert.strictEqual(L.expense.parseTagFilter('c1\u0001'), null, '标签为空');
  });

  test('expenseTagFilterGroups 保持分类顺序、tags 深拷贝、缺失归空数组', () => {
    const cats = [
      { id: 'a', name: '餐饮', tags: ['早餐'] },
      { id: 'b', name: '交通' },
      { id: 'c', name: '购物', tags: null },
    ];
    const groups = L.expense.expenseTagFilterGroups(cats);
    assert.deepStrictEqual(groups.map(g => g.id), ['a', 'b', 'c'], '顺序保留');
    assert.deepStrictEqual(groups.map(g => g.tags), [['早餐'], [], []], 'tags 缺失/null 归空数组');
    groups[0].tags.push('改写分组');
    assert.deepStrictEqual(cats[0].tags, ['早餐'], '分组持有拷贝，不反向污染 state');
    assert.deepStrictEqual(L.expense.expenseTagFilterGroups(null), []);
    assert.deepStrictEqual(L.expense.expenseTagFilterGroups(undefined), []);
  });

  test('hasTagFilterOption：有效选中为真，分类被删/标签改名后为假', () => {
    const groups = L.expense.expenseTagFilterGroups([
      { id: 'a', name: '餐饮', tags: ['早餐', '外卖'] },
      { id: 'b', name: '交通', tags: ['地铁'] },
    ]);
    assert.strictEqual(L.expense.hasTagFilterOption(groups, L.expense.tagFilterValue('b', '地铁')), true);
    assert.strictEqual(L.expense.hasTagFilterOption(groups, L.expense.tagFilterValue('gone', '早餐')), false, '分类已删');
    assert.strictEqual(L.expense.hasTagFilterOption(groups, L.expense.tagFilterValue('a', '午餐')), false, '标签已改名/移出');
    assert.strictEqual(L.expense.hasTagFilterOption(groups, ''), false, '「全部标签」不算选项');
    assert.strictEqual(L.expense.hasTagFilterOption(groups, 'no-sep'), false, '非编码值');
    assert.strictEqual(L.expense.hasTagFilterOption(null, L.expense.tagFilterValue('a', '早餐')), false);
    assert.strictEqual(L.expense.hasTagFilterOption([{ id: 'x', name: 'X', tags: null }], L.expense.tagFilterValue('x', 't')), false, 'tags 为 null 不抛异常');
  });
});

describe('消费筛选三段叠加与空态判据（状态由纯函数持有，页面不读控件）', () => {
  const cats = [
    { id: 'c1', name: '餐饮', tags: ['早餐', '外卖'] },
    { id: 'c2', name: '交通', tags: ['地铁'] },
  ];
  const F = (o) => Object.assign({ month: '', tag: '', query: '' }, o);
  const items = [
    { id: '1', date: '2026-10-01', amount: 100, note: '房租', tags: { c1: '外卖' } },
    { id: '2', date: '2026-10-15', amount: 20, note: '咖啡', tags: { c1: '早餐' } },
    { id: '3', date: '2026-09-03', amount: 8, note: 'COFFEE', tags: { c2: '地铁' } },
  ];
  const ids = (rows) => rows.map(r => r.id);

  test('无筛选返回全部记录，顺序不变', () => {
    assert.deepStrictEqual(ids(L.expense.applyExpenseFilters(items, F(), cats)), ['1', '2', '3']);
    assert.deepStrictEqual(ids(L.expense.applyExpenseFilters(null, F(), cats)), []);
  });

  test('月份 / 标签 / 关键词互相叠加（互不覆盖）', () => {
    assert.deepStrictEqual(ids(L.expense.applyExpenseFilters(items, F({ month: '2026-10' }), cats)), ['1', '2']);
    assert.deepStrictEqual(
      ids(L.expense.applyExpenseFilters(items, F({ month: '2026-10', tag: L.expense.tagFilterValue('c1', '早餐') }), cats)),
      ['2']
    );
    assert.deepStrictEqual(
      ids(L.expense.applyExpenseFilters(items, F({ month: '2026-10', tag: L.expense.tagFilterValue('c1', '早餐'), query: '咖啡' }), cats)),
      ['2']
    );
    assert.deepStrictEqual(
      ids(L.expense.applyExpenseFilters(items, F({ month: '2026-09', tag: L.expense.tagFilterValue('c1', '早餐') }), cats)),
      [],
      '三段同时生效才返回：9 月没有「早餐」'
    );
  });

  test('关键词匹配备注、日期、分类名、标签值，不区分大小写', () => {
    assert.deepStrictEqual(ids(L.expense.applyExpenseFilters(items, F({ query: 'coffee' }), cats)), ['3']);
    assert.deepStrictEqual(ids(L.expense.applyExpenseFilters(items, F({ query: '2026-09' }), cats)), ['3']);
    assert.deepStrictEqual(ids(L.expense.applyExpenseFilters(items, F({ query: '餐饮' }), cats)), ['1', '2']);
    assert.deepStrictEqual(ids(L.expense.applyExpenseFilters(items, F({ query: '地铁' }), cats)), ['3']);
    assert.deepStrictEqual(ids(L.expense.applyExpenseFilters(items, F({ query: '  ' }), cats)), ['1', '2', '3'], '纯空白不算筛选');
  });

  test('标签按「分类 + 标签」判定，同名标签不同分类不串', () => {
    const cats2 = [{ id: 'a', name: 'A', tags: ['t'] }, { id: 'b', name: 'B', tags: ['t'] }];
    const rows = [
      { id: 'x', date: '2026-10-01', amount: 1, tags: { a: 't' } },
      { id: 'y', date: '2026-10-02', amount: 1, tags: { b: 't' } },
    ];
    assert.deepStrictEqual(ids(L.expense.applyExpenseFilters(rows, F({ tag: L.expense.tagFilterValue('b', 't') }), cats2)), ['y']);
  });

  test('归一：失效的月份与标签被丢弃，不依赖「先重建选项再读取」的次序', () => {
    const stale = F({ month: '2026-08', tag: L.expense.tagFilterValue('c1', '午餐'), query: '咖啡' });
    const out = L.expense.normalizeExpenseFilters(stale, items, cats);
    assert.strictEqual(out.month, '', '该月已无记录 → 月份筛选归零');
    assert.strictEqual(out.tag, '', '标签已改名/移出 → 标签筛选归零');
    assert.strictEqual(out.query, '咖啡', '关键词不受影响');
    assert.deepStrictEqual(
      ids(L.expense.applyExpenseFilters(items, stale, cats)),
      [],
      '未归一后果：筛选按失效月份丢掉全部记录，而下拉已回落「全部时间」——归一的职责正是消掉这个组合'
    );

    const valid = F({ month: '2026-10', tag: L.expense.tagFilterValue('c1', '早餐') });
    assert.deepStrictEqual(L.expense.normalizeExpenseFilters(valid, items, cats), valid, '有效值原样保留');
  });

  test('归一与筛选都不改入参（纯函数）', () => {
    const filters = F({ month: '2026-08', tag: 'bad' });
    const snapshot = JSON.stringify(filters);
    L.expense.normalizeExpenseFilters(filters, items, cats);
    L.expense.applyExpenseFilters(items, filters, cats);
    assert.strictEqual(JSON.stringify(filters), snapshot);
  });

  test('视图：结果 / 空态判据 / 生效维度都来自同一份输入', () => {
    const all = L.expense.expenseListView(items, F(), cats);
    assert.deepStrictEqual(ids(all.rows), ['1', '2', '3']);
    assert.strictEqual(all.emptyKind, null);
    assert.strictEqual(all.hasFilter, false);

    const noMatch = L.expense.expenseListView(items, F({ month: '2026-10', tag: L.expense.tagFilterValue('c1', '早餐'), query: '房租' }), cats);
    assert.deepStrictEqual(noMatch.rows, []);
    assert.strictEqual(noMatch.emptyKind, 'no-match');
    assert.strictEqual(noMatch.hasFilter, true);
    assert.deepStrictEqual(noMatch.active, { month: '2026-10', tag: '早餐', query: '房租' }, 'active 给的是解码后的标签，页面不再自己 parse');

    const noData = L.expense.expenseListView([], F({ query: '咖啡' }), cats);
    assert.strictEqual(noData.emptyKind, 'no-data', '无数据优先于「筛不出」');

    const staleMonth = L.expense.expenseListView(items, F({ month: '2026-08' }), cats);
    assert.strictEqual(staleMonth.emptyKind, null, '失效月份已被归一，等于没筛选');
    assert.strictEqual(staleMonth.hasFilter, false);
  });
});

describe("hasAnyRatedAsset / cashRatioPct（从 index.html 下沉，「设了利率才显示」判定与现金比例展示单一来源）", () => {
  test('hasAnyRatedAsset：任一资产 Min/Max > 0 即真', () => {
    assert.strictEqual(L.income.hasAnyRatedAsset([
      { expectedRateMin: 0, expectedRateMax: 0 },
      { expectedRateMin: 2.5, expectedRateMax: 4 },
    ]), true);
  });

  test('hasAnyRatedAsset：全未设置/空表/缺失入参为假', () => {
    assert.strictEqual(L.income.hasAnyRatedAsset([{ expectedRateMin: 0, expectedRateMax: null }]), false);
    assert.strictEqual(L.income.hasAnyRatedAsset([]), false);
    assert.strictEqual(L.income.hasAnyRatedAsset(null), false);
    assert.strictEqual(L.income.hasAnyRatedAsset(undefined), false);
  });

  test('hasAnyRatedAsset：脏值行为与旧内联实现一致', () => {
    assert.strictEqual(L.income.hasAnyRatedAsset([{ expectedRateMin: '', expectedRateMax: NaN }]), false);
    // 数字字符串按关系比较隐式转数字（'3' > 0 === true），与下沉前两份内联实现行为一致，锁定防漂移
    assert.strictEqual(L.income.hasAnyRatedAsset([{ expectedRateMin: '3', expectedRateMax: 0 }]), true);
  });

  test('cashRatioPct：取整展示值与钳制边界', () => {
    assert.strictEqual(L.income.cashRatioPct({ cashRatio: 20 }), 20);
    assert.strictEqual(L.income.cashRatioPct({ cashRatio: 33.3 }), 33); // 四舍五入取整
    assert.strictEqual(L.income.cashRatioPct({ cashRatio: 150 }), 100); // 越界钳制
    assert.strictEqual(L.income.cashRatioPct({}), 100);                 // 缺失默认全额现金
  });
});

describe('coveragePct（覆盖标尺：分子月收益 ÷ 预期月消费，口径无关）', () => {
  test('形参名 amount：分子可为现金或总收益（默认口径 total），不得命名成 cashMonthly 误导调用方', () => {
    assert.match(L.income.coveragePct.toString(), /function coveragePct\(amount, expectation\)/);
  });

  test('常规换算，可超过 100%', () => {
    assert.ok(approx(L.income.coveragePct(6240, 10000), 62.4));
    assert.ok(approx(L.income.coveragePct(12500, 10000), 125));
    assert.ok(approx(L.income.coveragePct(10000, 10000), 100));
    assert.ok(approx(L.income.coveragePct('624', '1000'), 62.4));
  });

  test('未设/非法预期 → null（无法计量, UI 显示邀请态）', () => {
    assert.strictEqual(L.income.coveragePct(5000, 0), null);
    assert.strictEqual(L.income.coveragePct(5000, null), null);
    assert.strictEqual(L.income.coveragePct(5000, undefined), null);
    assert.strictEqual(L.income.coveragePct(5000, -100), null);
    assert.strictEqual(L.income.coveragePct(5000, 'abc'), null);
  });

  test('现金收益非法/负值归 0 而非 NaN（防御）', () => {
    assert.strictEqual(L.income.coveragePct(0, 10000), 0);
    assert.strictEqual(L.income.coveragePct(null, 10000), 0);
    assert.strictEqual(L.income.coveragePct(NaN, 10000), 0);
    assert.strictEqual(L.income.coveragePct(undefined, 10000), 0);
    assert.strictEqual(L.income.coveragePct(-5, 10000), 0);
  });
});

describe('incomeGap（收益−预期差额口径：覆盖标尺读数单一来源）', () => {
  test('盈余分支：ok=true / word=盈余 / 差额取整', () => {
    const g = L.income.incomeGap(12500, 10000);
    assert.strictEqual(g.ok, true);
    assert.strictEqual(g.word, '盈余');
    assert.strictEqual(g.amt, 2500);
    assert.ok(approx(g.pct, 25));
  });

  test('缺口分支：ok=false / word=缺口', () => {
    const g = L.income.incomeGap(6240, 10000);
    assert.strictEqual(g.ok, false);
    assert.strictEqual(g.word, '缺口');
    assert.strictEqual(g.amt, 3760);
    assert.ok(approx(g.pct, 37.6));
  });

  test('恰好打平算盈余（gap >= 0），差额为 0', () => {
    const g = L.income.incomeGap(10000, 10000);
    assert.strictEqual(g.ok, true);
    assert.strictEqual(g.amt, 0);
    assert.strictEqual(g.pct, 0);
  });

  test('非法预期 → null（调用方回退邀请态）；NaN 金额归 0 不产出 NaN 字符串', () => {
    assert.strictEqual(L.income.incomeGap(5000, 0), null);
    assert.strictEqual(L.income.incomeGap(5000, null), null);
    assert.strictEqual(L.income.incomeGap(5000, 'abc'), null);
    const g = L.income.incomeGap(NaN, 10000);
    assert.strictEqual(g.ok, false);
    assert.strictEqual(g.amt, 10000, 'NaN 金额按 0 参与差额，不产出 NaN');
  });
});

describe('coverShortfallPrincipal（覆盖缺口还需本金：按现有实际收益率线性外推）', () => {
  test('形参自解释：月收益 / 预期 / 年收益 / 有息本金，调用方按口径传入总或现金两套值', () => {
    assert.match(L.income.coverShortfallPrincipal.toString(), /function coverShortfallPrincipal\(monthly, expectation, annual, principal\)/);
  });

  test('常规外推：need = 缺口月 ×12 ÷ 实际年化（年收益 ÷ 有息本金），rate 同源一次给出', () => {
    const r = L.income.coverShortfallPrincipal(6240, 10000, 74880, 1000000);
    assert.ok(approx(r.need, 3760 * 12 * 1000000 / 74880));
    assert.ok(approx(r.rate, 7.488), 'rate 为实际年化百分比，与 need 同源（展示层不得重算）');
    const rs = L.income.coverShortfallPrincipal('6240', '10000', '74880', '1000000');
    assert.ok(approx(rs.need, 3760 * 12 * 1000000 / 74880));
  });

  test('已覆盖/打平 → need=null（UI 不挂 Tips，只在缺口分支出现）', () => {
    assert.strictEqual(L.income.coverShortfallPrincipal(12500, 10000, 150000, 1000000).need, null);
    assert.strictEqual(L.income.coverShortfallPrincipal(10000, 10000, 120000, 1000000).need, null);
  });

  test('未设/非法预期 → need=null（调用方回退邀请态）；月收益 NaN 按 0 参与不产出 NaN', () => {
    assert.strictEqual(L.income.coverShortfallPrincipal(5000, 0, 60000, 1000000).need, null);
    assert.strictEqual(L.income.coverShortfallPrincipal(5000, null, 60000, 1000000).need, null);
    assert.strictEqual(L.income.coverShortfallPrincipal(5000, 'abc', 60000, 1000000).need, null);
    assert.ok(approx(L.income.coverShortfallPrincipal(NaN, 10000, 74880, 1000000).need, 10000 * 12 * 1000000 / 74880));
  });

  test('年收益/基地非法或非正 → need=Infinity（收益率≤0 无法外推，UI 显示兜底一句）', () => {
    for (const [a, p] of [[0, 1000000], [-100, 1000000], [74880, 0], [NaN, 1000000], [74880, null]]) {
      assert.strictEqual(L.income.coverShortfallPrincipal(6240, 10000, a, p).need, Infinity);
    }
  });

  test('rate 兜底：基地为 0 或非有限时归 0（不产出 NaN/Infinity 文案）', () => {
    assert.strictEqual(L.income.coverShortfallPrincipal(6240, 10000, 74880, 0).rate, 0);
    assert.strictEqual(L.income.coverShortfallPrincipal(6240, 10000, NaN, 1000000).rate, 0);
    assert.strictEqual(L.income.coverShortfallPrincipal(6240, 10000, Infinity, 1000000).rate, 0);
  });

  test('ratedPrincipalCNY 只算有息资产（跟随利率档），零利率不摊薄收益率', () => {
    const assets = [
      { amount: 1000, currency: 'CNY', expectedRateMin: 5, expectedRateMax: 5 },
      { amount: 500, currency: 'CNY', expectedRateMin: 0, expectedRateMax: 0 },
      { amount: 100, currency: 'USD', expectedRateMin: 0, expectedRateMax: 10 },
    ];
    globalThis.incomeMode = 'min';
    assert.ok(approx(L.income.ratedPrincipalCNY(assets), 1000), 'min 档只有第一笔算有息');
    globalThis.incomeMode = 'max';
    assert.ok(approx(L.income.ratedPrincipalCNY(assets), 1000 + 720), 'max 档含美元资产（按汇率折算）');
    assert.strictEqual(L.income.ratedPrincipalCNY([]), 0);
    assert.strictEqual(L.income.ratedPrincipalCNY(null), 0);
  });
});

describe('sumAssetIncomes（两口径收益合计：报头副行/收益摘要/覆盖标尺共用）', () => {
  test('多资产合计含安全边际与现金拆分，衍生月/日值与单资产算法同式', () => {
    const s = L.income.sumAssetIncomes([
      { amount: 1200, currency: 'CNY', expectedRateMin: 5, expectedRateMax: 10, cashRatio: 50 },
      { amount: 800, currency: 'CNY', expectedRateMin: 5, expectedRateMax: 10, cashRatio: 100 },
    ]);
    // max 口径: 年化分别 120 + 80 = 200; 现金 60 + 80 = 140
    assert.ok(approx(s.annual, 200));
    assert.ok(approx(s.cashAnnual, 140));
    assert.ok(approx(s.monthly, 200 / 12));
    assert.ok(approx(s.daily, 200 / 365));
    assert.ok(approx(s.cashMonthly, 140 / 12));
  });

  test('未设利率/空表/缺失入参均归零，不产出 NaN', () => {
    const zero = L.income.sumAssetIncomes([{ amount: 500, currency: 'CNY', expectedRateMin: 0, expectedRateMax: 0 }]);
    assert.strictEqual(zero.annual, 0);
    assert.strictEqual(zero.cashMonthly, 0);
    for (const key of ['annual', 'cashAnnual', 'monthly', 'daily', 'cashMonthly']) {
      assert.strictEqual(L.income.sumAssetIncomes([])[key], 0);
      assert.strictEqual(L.income.sumAssetIncomes(null)[key], 0);
    }
  });

  test('随 incomeMode 切换口径（读全局 let，与浏览器行为一致）', () => {
    const assets = [{ amount: 1200, currency: 'CNY', expectedRateMin: 5, expectedRateMax: 10 }];
    globalThis.incomeMode = 'min';
    const minRun = L.income.sumAssetIncomes(assets);
    globalThis.incomeMode = 'max';
    const maxRun = L.income.sumAssetIncomes(assets);
    assert.ok(approx(minRun.annual, 60));
    assert.ok(approx(maxRun.annual, 120));
  });

  test('负收益资产计入合计（统一为报头口径，不再像旧摘要 filter 掉）', () => {
    // 表单允许输负利率（仅校验 min<=max 顺序）、导入数据亦不鍴制——
    // 旧 renderIncomeTab 曾 filter(i.annual>0) 把负值剔除，与报头各算各的；现统一为全量累加
    const s = L.income.sumAssetIncomes([
      { amount: 1000, currency: 'CNY', expectedRateMin: 8, expectedRateMax: 8 },
      { amount: 1000, currency: 'CNY', expectedRateMin: -2, expectedRateMax: -2, cashRatio: 100 },
    ]);
    assert.ok(approx(s.annual, 80 - 20));
    assert.ok(approx(s.cashAnnual, 80 - 20));
  });
});

describe('三态排序状态机 nextSortState（资产/消费列表共用）', () => {
  const cycle = (by, dir, field, flipSticky) => L.ui.nextSortState(by, dir, field, flipSticky);

  test('同列点击循环：升序 → 降序 → 取消（恢复自然顺序）', () => {
    assert.deepStrictEqual(cycle('amount', 'asc', 'amount', false), { by: 'amount', dir: 'desc' });
    assert.deepStrictEqual(cycle('amount', 'desc', 'amount', false), { by: '', dir: 'asc' });
  });

  test('换列重置为新列升序', () => {
    assert.deepStrictEqual(cycle('name', 'desc', 'amount', false), { by: 'amount', dir: 'asc' });
  });

  test('消费侧粘性翻转（flipSticky=true）：仅翻转方向、不进入取消分支，不修改入参对象', () => {
    assert.deepStrictEqual(cycle('date', 'desc', 'date', true), { by: 'date', dir: 'asc' });
    assert.deepStrictEqual(cycle('date', 'asc', 'date', true), { by: 'date', dir: 'desc' });
    const before = { by: 'date', dir: 'desc' };
    cycle(before.by, before.dir, 'date', true);
    assert.deepStrictEqual(before, { by: 'date', dir: 'desc' }, '入参保持不变（纯函数）');
  });

  test('flipSticky 只对同列生效：换列时等价于普通切换', () => {
    assert.deepStrictEqual(cycle('date', 'desc', 'amount', true), { by: 'amount', dir: 'asc' });
  });
});

describe('消费数据校验 isUntaggedItem / missingTagGroups / setTag / backfillTag（缺标签一键·逐条补齐）', () => {
  const cat = { id: 'c1', name: '债券', tags: ['国债', '可转债'] };

  test('isUntaggedItem 三态：缺 key / 空值 / 陈旧引用都算未归类，合法值不算', () => {
    assert.strictEqual(L.expense.isUntaggedItem({}, 'c1', cat.tags), true, '无该分类 key');
    assert.strictEqual(L.expense.isUntaggedItem({ tags: {} }, 'c1', cat.tags), true);
    assert.strictEqual(L.expense.isUntaggedItem({ tags: { c1: '' } }, 'c1', cat.tags), true, '空串');
    assert.strictEqual(L.expense.isUntaggedItem({ tags: { c1: '已删标签' } }, 'c1', cat.tags), true, '指向已删除标签的陈旧引用');
    assert.strictEqual(L.expense.isUntaggedItem({ tags: { c1: '国债' } }, 'c1', cat.tags), false);
  });

  test('isUntaggedItem 对缺 tags 字段/空入参不抛异常（旧数据与导入数据）', () => {
    assert.strictEqual(L.expense.isUntaggedItem({ tags: null }, 'c1', cat.tags), true);
    assert.strictEqual(L.expense.isUntaggedItem(null, 'c1', cat.tags), true);
    assert.strictEqual(L.expense.isUntaggedItem(undefined, 'c1', cat.tags), true);
    assert.strictEqual(L.expense.isUntaggedItem({ tags: { c1: 'x' } }, 'c1', null), true);
  });

  test('missingTagGroups 只返回有缺口的分组，内置/空标签分类跳过，不改入参', () => {
    const items = [
      { id: 'e1', tags: { c1: '国债' } },
      { id: 'e2', tags: {} },
      { id: 'e3' },
    ];
    const cats = [
      { id: 'currency', name: '货币类型', builtin: true, tags: ['CNY'] },
      { id: 'cEmpty', name: '空分类', tags: [] },
      cat,
      { id: 'c2', name: '渠道', tags: ['微信'] },
    ];
    const itemsBefore = JSON.stringify(items);
    const catsBefore = JSON.stringify(cats);
    const groups = L.expense.missingTagGroups(items, cats);

    assert.deepStrictEqual(groups.map(g => g.catId), ['c1', 'c2'], '有缺口才返回，内置与空标签分类不出现，且保持分类顺序');
    const c1 = groups.find(g => g.catId === 'c1');
    assert.deepStrictEqual(c1.items.map(i => i.id), ['e2', 'e3'], 'e1 已归类不应出现');
    assert.deepStrictEqual(c1.tags, ['国债', '可转债'], '带出分类标签供面板渲染 chips');
    assert.strictEqual(c1.name, '债券');
    assert.strictEqual(groups.find(g => g.catId === 'c2').items.length, 3, '三处都缺该分类标签');

    assert.strictEqual(JSON.stringify(items), itemsBefore, '不改记录');
    assert.strictEqual(JSON.stringify(cats), catsBefore, '不改分类');
    assert.deepStrictEqual(L.expense.missingTagGroups([{ tags: { c1: '国债' } }], [cat]), [], '全归类 → 空数组');
    assert.deepStrictEqual(L.expense.missingTagGroups(null, null), [], '空入参兜底');
  });

  test('setTag 是写标签唯一出口：缺 tags 对象补建、不碰其它分类、空入参不抛', () => {
    const a = {};
    L.expense.setTag(a, 'c1', '国债');
    assert.deepStrictEqual(a.tags, { c1: '国债' });

    const b = { tags: null };
    L.expense.setTag(b, 'c1', '可转债');
    assert.deepStrictEqual(b.tags, { c1: '可转债' });

    const c = { tags: { other: 'x' } };
    L.expense.setTag(c, 'c1', '国债');
    assert.deepStrictEqual(c.tags, { other: 'x', c1: '国债' }, '既有分类值不动');

    L.expense.setTag(null, 'c1', '国债');
    L.expense.setTag(undefined, 'c1', '国债');
  });

  test('backfillTag 只补空缺/陈旧位，不覆盖已归类；返回实际条数且幂等', () => {
    const items = [
      { id: 'a', tags: { c1: '可转债' } },
      { id: 'b', tags: { c1: '' } },
      { id: 'c' },
      { id: 'd', tags: { c1: '已删标签' } },
      { id: 'e', tags: { other: 'x' } },
    ];
    const tagsBefore = cat.tags.slice();
    const n = L.expense.backfillTag(items, 'c1', '国债', cat.tags);

    assert.strictEqual(n, 4, '已归类的 a 不算');
    assert.strictEqual(items[0].tags.c1, '可转债', '绝不覆盖已归类的值');
    assert.strictEqual(items[1].tags.c1, '国债');
    assert.strictEqual(items[2].tags.c1, '国债');
    assert.strictEqual(items[3].tags.c1, '国债', '陈旧引用按未归类处理');
    assert.strictEqual(items[4].tags.c1, '国债');
    assert.strictEqual(items[4].tags.other, 'x', '其它分类的值不动');
    assert.deepStrictEqual(cat.tags, tagsBefore, '不改 validTags 入参');

    assert.strictEqual(L.expense.backfillTag(items, 'c1', '可转债', cat.tags), 0, '幂等：再跑 0 条');
    assert.strictEqual(items[1].tags.c1, '国债', '幂等：不被第二次调用改写');
    assert.strictEqual(L.expense.backfillTag(null, 'c1', '国债', cat.tags), 0, '空入参兜底');
    assert.strictEqual(L.expense.backfillTag([{}, {}], 'c1', '国债', cat.tags), 2);
  });
});

describe('快照对比默认基准 defaultCompareBaseMonth（默认最近两个月）', () => {
  const snaps = (...months) => months.map(m => ({ month: m }));

  test('默认基准取次新快照月，与最新月构成最近两个月', () => {
    assert.strictEqual(L.snapshot.defaultCompareBaseMonth(snaps('2024-01', '2024-02', '2024-03')), '2024-02');
    assert.strictEqual(L.snapshot.defaultCompareBaseMonth(snaps('2023-05', '2023-11', '2024-03', '2024-04')), '2024-03');
  });

  test('恰好两个快照时取最早月', () => {
    assert.strictEqual(L.snapshot.defaultCompareBaseMonth(snaps('2024-01', '2024-07')), '2024-01');
  });

  test('不足两个快照返回 null（不凭空造月）', () => {
    assert.strictEqual(L.snapshot.defaultCompareBaseMonth(snaps('2024-01')), null);
    assert.strictEqual(L.snapshot.defaultCompareBaseMonth([]), null);
    assert.strictEqual(L.snapshot.defaultCompareBaseMonth(null), null);
  });
});

describe('行内金额编辑键位语义 inlineEditKeyAction', () => {
  test('主键盘 Enter 仅保存当前项', () => {
    assert.strictEqual(L.ui.inlineEditKeyAction('Enter', 'Enter'), 'commit');
  });

  test('小键盘 Enter 等同 Tab：保存并跳到下一行', () => {
    assert.strictEqual(L.ui.inlineEditKeyAction('Enter', 'NumpadEnter'), 'jump');
  });

  test('Tab 跳转、Escape 取消', () => {
    assert.strictEqual(L.ui.inlineEditKeyAction('Tab', 'Tab'), 'jump');
    assert.strictEqual(L.ui.inlineEditKeyAction('Escape', 'Escape'), 'cancel');
  });

  test('其它键不处理（返回 null）', () => {
    assert.strictEqual(L.ui.inlineEditKeyAction('a', 'KeyA'), null);
    assert.strictEqual(L.ui.inlineEditKeyAction('ArrowDown', 'ArrowDown'), null);
  });
});

describe('长按送达资产页 modePressProgress / modePressDecision', () => {
  const MS = L.ui.MODE_PRESS_MS;

  test('按住时长按比例推进（供进度动画取宽度）', () => {
    assert.strictEqual(L.ui.modePressProgress(0), 0);
    assert.strictEqual(L.ui.modePressProgress(MS / 2), 0.5);
    assert.strictEqual(L.ui.modePressProgress(MS), 1);
  });

  test('满时长判定：松手时按满才送达', () => {
    assert.strictEqual(L.ui.modePressDecision(MS - 1), 'hint');
    assert.strictEqual(L.ui.modePressDecision(MS), 'enter');
    assert.strictEqual(L.ui.modePressDecision(MS + 400), 'enter', '按过头也算送达');
  });

  test('短击给一句提示（教会长按），没有按下时长则不响应', () => {
    assert.strictEqual(L.ui.modePressDecision(150), 'hint');
    assert.strictEqual(L.ui.modePressDecision(1), 'hint', '真按过一下就该知道为什么要长按');
    assert.strictEqual(L.ui.modePressDecision(0), 'ignore');
  });

  test('边界：负值/NaN/缺失均归零，不推进也不送达', () => {
    assert.strictEqual(L.ui.modePressProgress(-120), 0);
    assert.strictEqual(L.ui.modePressProgress(NaN), 0);
    assert.strictEqual(L.ui.modePressProgress(undefined), 0);
    assert.strictEqual(L.ui.modePressProgress(MS * 99), 1, '超时后仍以 1 封顶，不溢出进度条');
    assert.strictEqual(L.ui.modePressDecision(NaN), 'ignore');
    assert.strictEqual(L.ui.modePressDecision(undefined), 'ignore');
  });

  test('提示文案里的秒数由阈值派生（整数秒不带小数尾巴，非整数补一位）', () => {
    assert.strictEqual(L.ui.modePressHint(), '长按 ' + MS / 1000 + ' 秒进入资产页', '文案与常量同源：改阈值即改文案');
    assert.strictEqual(L.ui.modePressHint(1500), '长按 1.5 秒进入资产页');
    assert.strictEqual(L.ui.modePressHint(1000), '长按 1 秒进入资产页', '整数秒不带 .0');
  });
});

describe('长按判定（pill 长按改名 / 资产入口共用同一套状态机）', () => {
  test('阈值可传：同一套判定服务不同场景（改名给得更短）', () => {
    assert.strictEqual(L.ui.TAG_PRESS_MS, 600);
    assert.strictEqual(L.ui.pressDecision(700, 600), 'done');
    assert.strictEqual(L.ui.pressDecision(300, 600), 'short');
    assert.strictEqual(L.ui.pressDecision(0, 600), 'ignore');
    assert.strictEqual(L.ui.pressDecision(L.ui.MODE_PRESS_MS), 'done');
    assert.strictEqual(L.ui.pressDecision(L.ui.MODE_PRESS_MS - 1), 'short');
  });

  test('进度比例按传入阈值算，封顶不溢出', () => {
    assert.strictEqual(L.ui.pressProgress(300, 600), 0.5);
    assert.strictEqual(L.ui.pressProgress(9999, 600), 1);
    assert.strictEqual(L.ui.pressProgress(-5, 600), 0);
    assert.strictEqual(L.ui.pressProgress(500, 0), L.ui.pressProgress(500, L.ui.MODE_PRESS_MS));
    assert.strictEqual(L.ui.pressProgress(500, NaN), L.ui.pressProgress(500, L.ui.MODE_PRESS_MS));
  });
});

describe('进入资产页的门槛箴言（抄写闸）', () => {
  // 门槛的第二段：抬闸后要现场抄一句随机箴言（世事无常、短期波动不值得看）。
  // 两池各用母语写、互不翻译、句数相等、长度等价——否则「换个界面语言」会顺手改掉
  // 门槛的价钱，而那是用户看不见的定价变化。
  const P = L.ui.ENTRY_PHRASES;
  const CJK = /[\u4e00-\u9fff]/;
  const PUNCT = /[,.;:!?'"，。；：！？、（）()]/;

  test('两池都够用、句数相等、各自不重复', () => {
    assert.deepStrictEqual(Object.keys(P).sort(), ['en', 'zh']);
    assert.ok(P.zh.length >= 30, '池子太小会天天抄同一句，等于固定口令（30 句起，逐日进入也不容易撞');
    assert.strictEqual(P.en.length, P.zh.length, '句数不等 = 语言改变门槛的频率');
    for (const lang of ['zh', 'en']) {
      assert.strictEqual(new Set(P[lang]).size, P[lang].length, lang + ' 池里有重复句');
    }
  });

  test('两池都不含标点（全角/半角打错会变成无意义的失败）', () => {
    const bad = [...P.zh, ...P.en].filter((s) => PUNCT.test(s));
    assert.deepStrictEqual(bad, [], '带标点的箴言：' + bad.join(' | '));
  });

  test('长度等价：中文 ≤10 字、英文 ≤24 字符（英语界面不该更难抄）', () => {
    assert.deepStrictEqual(P.zh.filter((s) => [...s].length > 10), [], '中文超长');
    assert.deepStrictEqual(P.en.filter((s) => s.length > 24), [], '英文超长');
    assert.deepStrictEqual(
      P.en.filter((s) => CJK.test(s) || !/^[\x20-\x7e]+$/.test(s)),
      [], '英文池必须是纯 ASCII（否则光切换输入法就又是一道暗坎）'
    );
  });

  test('按界面语言取池，取到的是本池里的整句', () => {
    assert.ok(P.zh.includes(L.ui.entryPhrase('zh')));
    assert.ok(P.en.includes(L.ui.entryPhrase('en')));
  });

  test('没有语言/池子缺失时回落到中文池（宁可真有话可抄，也不能空手放行）', () => {
    assert.ok(P.zh.includes(L.ui.entryPhrase('fr')));
    assert.ok(P.zh.includes(L.ui.entryPhrase(undefined)));
  });

  test('rng 可注入：0 取第一句、逼近 1 取最后一句（测试不赌随机）', () => {
    assert.strictEqual(L.ui.entryPhrase('zh', () => 0), P.zh[0]);
    assert.strictEqual(L.ui.entryPhrase('zh', () => 0.999999), P.zh[P.zh.length - 1]);
  });

  test('脏 rng 不返回 undefined（NaN/负数/超界都夹回池内）', () => {
    for (const r of [NaN, -1, 2, Infinity, undefined]) {
      assert.strictEqual(typeof L.ui.entryPhrase('zh', () => r), 'string', String(r) + ' 取出了空值');
    }
  });

  test('比对：完全一致才通过', () => {
    assert.strictEqual(L.ui.entryPhraseMatches('无色无相', '无色无相'), true);
    assert.strictEqual(L.ui.entryPhraseMatches('无色无', '无色无相'), false, '少一字不放行');
    assert.strictEqual(L.ui.entryPhraseMatches('无色无相相', '无色无相'), false, '多一字不放行');
    assert.strictEqual(L.ui.entryPhraseMatches('无相无色', '无色无相'), false, '顺序错不放行');
  });

  test('比对：忽略首尾空白与英文大小写（键盘与蓝牙键盘的正常差异不算失败）', () => {
    assert.strictEqual(L.ui.entryPhraseMatches('  无色无相\n', '无色无相'), true);
    assert.strictEqual(L.ui.entryPhraseMatches('numbers RISE and fall', 'Numbers rise and fall'), true);
  });

  test('比对：中间的空格与标点不做归一（抄骨架不算抄完）', () => {
    assert.strictEqual(L.ui.entryPhraseMatches('numbersriseandfall', 'Numbers rise and fall'), false);
    assert.strictEqual(L.ui.entryPhraseMatches('无色无相。', '无色无相'), false);
  });

  test('比对：空输入/非字符串/空原句一律不通过', () => {
    assert.strictEqual(L.ui.entryPhraseMatches('', '无色无相'), false);
    assert.strictEqual(L.ui.entryPhraseMatches('   ', '无色无相'), false);
    assert.strictEqual(L.ui.entryPhraseMatches(undefined, '无色无相'), false);
    assert.strictEqual(L.ui.entryPhraseMatches('无色无相', undefined), false);
    assert.strictEqual(L.ui.entryPhraseMatches('', ''), false, '空原句不得变成「空手放行」');
  });
});

describe('解锁冷却：只省掉抄写这一步', () => {
  // 用户拍板：关闭 / 1 / 5 / 15 / 30 分钟，默认 5。冷却从最近一次抄对起算，
  // 只放宽「再抄一遍」，不改任何数据保护；错句不刷新时间戳（页面只在校验通过后写）。
  const MIN = 60 * 1000;
  const NOW = 1_800_000_000_000;

  test('档位归一：只认拍板的五档，脏值回默认 5 分钟', () => {
    for (const v of [0, 1, 5, 15, 30]) assert.strictEqual(L.ui.normalizeGateCooldown(v), v);
    assert.strictEqual(L.ui.normalizeGateCooldown('15'), 15, '存档里可能是字符串');
    for (const v of [undefined, null, '', 'abc', NaN, -1, 2, 60, Infinity]) {
      assert.strictEqual(L.ui.normalizeGateCooldown(v), 5, String(v) + ' 应回默认 5');
    }
  });

  test('关闭档永远不免抄写', () => {
    assert.strictEqual(L.ui.gateCooldownActive(NOW, NOW, 0), false);
    assert.strictEqual(L.ui.gateCooldownActive(NOW, NOW + 1000, 0), false);
  });

  test('冷却内放行，到点立即恢复抄写', () => {
    assert.strictEqual(L.ui.gateCooldownActive(NOW, NOW, 5), true, '刚抄对');
    assert.strictEqual(L.ui.gateCooldownActive(NOW, NOW + 4 * MIN, 5), true);
    assert.strictEqual(L.ui.gateCooldownActive(NOW, NOW + 5 * MIN, 5), false, '边界即到期');
    assert.strictEqual(L.ui.gateCooldownActive(NOW, NOW + 6 * MIN, 5), false);
    assert.strictEqual(L.ui.gateCooldownActive(NOW, NOW + 29 * MIN, 30), true);
  });

  test('没有时间戳（从未抄对 / 已立即锁定）一律要求抄写', () => {
    for (const v of [0, null, undefined, NaN, -1]) {
      assert.strictEqual(L.ui.gateCooldownActive(v, NOW, 5), false, String(v) + ' 不得放行');
    }
  });

  test('时钟回拨不凭空放行（未来时间戳按过期处理）', () => {
    assert.strictEqual(L.ui.gateCooldownActive(NOW + 1000, NOW, 5), false);
  });

  test('脏时长按归一后的档位算（不产生永久放行）', () => {
    assert.strictEqual(L.ui.gateCooldownActive(NOW, NOW + 6 * MIN, 99), false, '99 归一到 5 分钟');
    assert.strictEqual(L.ui.gateCooldownActive(NOW, NOW + 1 * MIN, 'abc'), true, '脏值归一 5 分钟');
  });
});

describe('气泡定位 tipBubblePos（脱离祖先层叠上下文，按视口定位）', () => {
  // 用户实测：收益测算里「缺口」旁的 ? hover 后，气泡下半被下面那张卡片盖住。
  // 根因是卡片有 backdrop-filter 会自成层叠上下文，气泡的 z-index 只在自己卡片内有效。
  // 故气泡改为 position:fixed + 按视口定位；这里守的是「不越出视口」这条硬约束。
  const anchorRect = { left: 700, top: 300, right: 715, bottom: 315 };
  const vp = { w: 1280, h: 720 };

  test('默认挂在锚点下方、与锚点左对齐', () => {
    const p = L.ui.tipBubblePos(anchorRect, 240, 80, vp);
    assert.strictEqual(p.left, 700);
    assert.ok(p.top >= anchorRect.bottom, '落在锚点下方');
  });

  test('底部放不下时翻到锚点上方（弹窗里靠下的 ? 不会掉出视口）', () => {
    const low = { left: 400, top: 660, right: 415, bottom: 675 };
    const p = L.ui.tipBubblePos(low, 240, 100, vp);
    assert.ok(p.top + 100 <= vp.h, `气泡底部 ${p.top + 100} 越出视口 ${vp.h}`);
    assert.ok(p.top <= low.top, '翻到锚点上方');
  });

  test('右侧放不下时向左收（气泡不越出右边缘）', () => {
    const right = { left: 1250, top: 300, right: 1265, bottom: 315 };
    const p = L.ui.tipBubblePos(right, 240, 80, vp);
    assert.ok(p.left + 240 <= vp.w, `气泡右缘 ${p.left + 240} 越出视口 ${vp.w}`);
    assert.ok(p.left >= 0, '也不得被推到负数');
  });

  test('气泡比视口还宽时贴左边并从视口左缘起算（不让它跑到负坐标）', () => {
    const p = L.ui.tipBubblePos(anchorRect, 2000, 80, { w: 400, h: 720 });
    assert.strictEqual(p.left, 8);
  });

  test('脏输入不产出 NaN', () => {
    for (const bad of [null, undefined, {}, { left: NaN }]) {
      const p = L.ui.tipBubblePos(bad, NaN, NaN, null);
      assert.ok(Number.isFinite(p.left) && Number.isFinite(p.top), `${JSON.stringify(bad)} → ${JSON.stringify(p)}`);
    }
  });
});

describe('台灯掠光 lampEnabled / lampPos（跟随指针的纸面光）', () => {
  test('指针坐标 → 视口百分比（CSS 直接可用）', () => {
    assert.deepStrictEqual(L.ui.lampPos(500, 250, 1000, 500), { x: 50, y: 50 });
    assert.deepStrictEqual(L.ui.lampPos(0, 0, 1000, 500), { x: 0, y: 0 });
    assert.deepStrictEqual(L.ui.lampPos(1000, 500, 1000, 500), { x: 100, y: 100 });
  });

  test('越界坐标夹在 0~100（指针在窗口外时不该把光晕送出纸面）', () => {
    assert.deepStrictEqual(L.ui.lampPos(-40, 900, 1000, 500), { x: 0, y: 100 });
    assert.deepStrictEqual(L.ui.lampPos(99999, -1, 1000, 500), { x: 100, y: 0 });
  });

  test('尺寸未知/坐标非法一律居中兜底（NaN% 会让整条 gradient 失效）', () => {
    assert.deepStrictEqual(L.ui.lampPos(100, 100, 0, 0), { x: 50, y: 50 });
    assert.deepStrictEqual(L.ui.lampPos(NaN, undefined, 1000, 500), { x: 50, y: 50 });
    assert.deepStrictEqual(L.ui.lampPos(100, 100, null, undefined), { x: 50, y: 50 });
    assert.deepStrictEqual(L.ui.lampPos(Infinity, 100, 1000, 500), { x: 50, y: 20 });
  });

  test('是否点灯：减动效 / 粗指针（触屏无悬停）/ 页面不可见 时都不跟', () => {
    assert.strictEqual(L.ui.lampEnabled(), true, '无参数也不抛错，默认跟随');
    assert.strictEqual(L.ui.lampEnabled({}), true);
    assert.strictEqual(L.ui.lampEnabled({ reducedMotion: true }), false, '明确要求安静就不点灯');
    assert.strictEqual(L.ui.lampEnabled({ coarsePointer: true }), false, '触屏没有悬停');
    assert.strictEqual(L.ui.lampEnabled({ hidden: true }), false, '页面不可见时不必描');
    assert.strictEqual(L.ui.lampEnabled({ reducedMotion: false, coarsePointer: false, hidden: false }), true);
    assert.strictEqual(L.ui.lampEnabled({ modalOpen: true }), false, '弹窗开着不画灯（背景已磨砂，光只会白烧一层全屏渐变）');
    assert.strictEqual(
      L.ui.lampEnabled({ reducedMotion: false, coarsePointer: false, hidden: false, modalOpen: true }),
      false,
      '四种「不跟」各自独立生效，弹窗与其余条件并列'
    );
  });
});

describe('堆叠柱标签排序 sortTagsByTotal（历史净值/消费趋势共用）', () => {
  const cat = { id: 'c', tags: ['a', 'b', 'c'] };

  test('按各标签跨月合计降序（大的放柱底）', () => {
    assert.deepStrictEqual(L.chartData.sortTagsByTotal(cat, [{ a: 1, b: 2, c: 3 }]), ['c', 'b', 'a']);
    assert.deepStrictEqual(
      L.chartData.sortTagsByTotal(cat, [{ a: 1, b: 5, c: 2 }, { a: 9, b: 1, c: 0 }]),
      ['a', 'b', 'c']);
  });

  test('合计相同保持 cat.tags 原顺序（稳定）', () => {
    assert.deepStrictEqual(L.chartData.sortTagsByTotal(cat, [{ a: 2, b: 2, c: 2 }]), ['a', 'b', 'c']);
  });

  test('月份映射缺失/脏值按 0 计，不产出 NaN', () => {
    assert.deepStrictEqual(L.chartData.sortTagsByTotal(cat, [null, { a: undefined, b: 3 }]), ['b', 'a', 'c']);
    assert.deepStrictEqual(L.chartData.sortTagsByTotal(cat, undefined), ['a', 'b', 'c']);
  });

  test('不修改 cat.tags 入参', () => {
    const tags = ['a', 'b', 'c'];
    L.chartData.sortTagsByTotal({ id: 'c', tags }, [{ a: 3 }]);
    assert.deepStrictEqual(tags, ['a', 'b', 'c']);
  });

  test('cat 缺失或 tags 为空返回 []', () => {
    assert.deepStrictEqual(L.chartData.sortTagsByTotal(null, []), []);
    assert.deepStrictEqual(L.chartData.sortTagsByTotal({ tags: null }, []), []);
  });
});

// ========== 所选标签的钱 ÷ 预期月消费（读数行唯一口径）==========
describe('pruneRunwayTags（标签引用归一/清理：迁移与分类 CRUD 共用）', () => {
  const cats = [
    { id: 'currency', name: '货币类型', builtin: true, tags: ['CNY', 'HKD'] },
    { id: 'c1', name: '资产类型', tags: ['活期现金', '定期存款'] },
  ];

  test('非数组归零', () => {
    assert.deepStrictEqual(L.income.pruneRunwayTags(null, cats), []);
    assert.deepStrictEqual(L.income.pruneRunwayTags('x', cats), []);
    assert.deepStrictEqual(L.income.pruneRunwayTags(undefined, cats), []);
  });

  test('丢弃畸形项与指向已不存在分类/标签的引用', () => {
    const out = L.income.pruneRunwayTags([
      null, 'x', {}, { catId: 'c1' }, { tag: '活期现金' }, { catId: 1, tag: '活期现金' },
      { catId: 'c9', tag: '活期现金' },
      { catId: 'c1', tag: '已删标签' },
      { catId: 'c1', tag: '活期现金' },
    ], cats);
    assert.deepStrictEqual(out, [{ catId: 'c1', tag: '活期现金' }]);
  });

  test('去重保序', () => {
    const out = L.income.pruneRunwayTags([
      { catId: 'c1', tag: '定期存款' },
      { catId: 'c1', tag: '活期现金' },
      { catId: 'c1', tag: '定期存款' },
    ], cats);
    assert.deepStrictEqual(out, [
      { catId: 'c1', tag: '定期存款' },
      { catId: 'c1', tag: '活期现金' },
    ]);
  });

  test('categories 缺失/损坏时不崩，返回 []', () => {
    assert.deepStrictEqual(L.income.pruneRunwayTags([{ catId: 'c1', tag: 'a' }], null), []);
    assert.deepStrictEqual(L.income.pruneRunwayTags([{ catId: 'c1', tag: 'a' }], [{ id: 'c1', tags: null }]), []);
  });
});

describe('标签改名（引用迁移，不是删除重建）', () => {
  // 分类/标签列表里把「活期现金」改成「现金类」，旧名已不在列表里——若按「无效引用」清理，
  // 资产/消费上的归类会被静默清空（分布图与读数卡随之失真）。改名必须迁移引用。
  test('migrateTagRefs 只迁移同分类同名的引用，返回迁移条数', () => {
    const items = [
      { tags: { c1: '活期现金', c2: '低风险' } },
      { tags: { c1: '权益基金' } },
      { tags: { c1: '活期现金' } },
    ];
    assert.strictEqual(L.expense.migrateTagRefs(items, 'c1', '活期现金', '现金类'), 2);
    assert.deepStrictEqual(items.map((i) => i.tags.c1), ['现金类', '权益基金', '现金类']);
    assert.strictEqual(items[0].tags.c2, '低风险', '其它分类的引用不受影响');
  });

  test('migrateTagRefs 容错：非数组 / 空项 / 无 tags，均不崩且不计入', () => {
    assert.strictEqual(L.expense.migrateTagRefs(null, 'c1', 'a', 'b'), 0);
    assert.strictEqual(L.expense.migrateTagRefs(undefined, 'c1', 'a', 'b'), 0);
    assert.strictEqual(L.expense.migrateTagRefs([null, 'x', {}, { tags: null }, { tags: 'y' }], 'c1', 'a', 'b'), 0);
  });

  test('countTagRefs 统计引用这些标签值的记录数（删除前告知用）', () => {
    const items = [{ tags: { c1: 'a' } }, { tags: { c1: 'b' } }, { tags: { c1: 'c' } }, {}, null];
    assert.strictEqual(L.expense.countTagRefs(items, 'c1', ['a', 'c']), 2);
    assert.strictEqual(L.expense.countTagRefs(items, 'c1', []), 0);
    assert.strictEqual(L.expense.countTagRefs(items, 'c9', ['a']), 0, '别的分类下同名不算');
    assert.strictEqual(L.expense.countTagRefs(null, 'c1', ['a']), 0);
  });

  test('migrateRunwayTagRefs 迁移读数卡所选标签（按分类 + 名字），不改入参', () => {
    const refs = [
      { catId: 'c1', tag: '活期现金' },
      { catId: 'c2', tag: '活期现金' },
      { catId: 'c1', tag: '定期存款' },
    ];
    assert.deepStrictEqual(L.income.migrateRunwayTagRefs(refs, 'c1', '活期现金', '现金类'), [
      { catId: 'c1', tag: '现金类' },
      { catId: 'c2', tag: '活期现金' },
      { catId: 'c1', tag: '定期存款' },
    ]);
    assert.deepStrictEqual(refs[0], { catId: 'c1', tag: '活期现金' }, '不要就地改入参');
    assert.deepStrictEqual(L.income.migrateRunwayTagRefs(null, 'c1', 'a', 'b'), []);
    assert.deepStrictEqual(L.income.migrateRunwayTagRefs([null], 'c1', 'a', 'b'), [null], '畸形项原样保留（交给 prune 清理）');
  });

  test('改名 与 pruneRunwayTags 的组合：选择不被清空（改名先于清理的契约）', () => {
    const cats = [{ id: 'c1', name: '资产类型', tags: ['现金类', '权益基金'] }];
    const renamed = L.income.migrateRunwayTagRefs([{ catId: 'c1', tag: '活期现金' }], 'c1', '活期现金', '现金类');
    assert.deepStrictEqual(L.income.pruneRunwayTags(renamed, cats), [{ catId: 'c1', tag: '现金类' }]);
  });
});

describe('runwayExpectationOf（读数卡分母：自定优先，否则全局预期月消费）', () => {
  test('未自定（0/空/非法/负值）时用全局预期月消费', () => {
    assert.strictEqual(L.income.runwayExpectationOf(0, 5000), 5000);
    assert.strictEqual(L.income.runwayExpectationOf(null, 5000), 5000);
    assert.strictEqual(L.income.runwayExpectationOf(undefined, 5000), 5000);
    assert.strictEqual(L.income.runwayExpectationOf('', 5000), 5000);
    assert.strictEqual(L.income.runwayExpectationOf('abc', 5000), 5000);
    assert.strictEqual(L.income.runwayExpectationOf(NaN, 5000), 5000);
    assert.strictEqual(L.income.runwayExpectationOf(-1, 5000), 5000);
  });

  test('自定值优先于全局（字符串归一为数字）', () => {
    assert.strictEqual(L.income.runwayExpectationOf(9000, 5000), 9000);
    assert.strictEqual(L.income.runwayExpectationOf('9000', 5000), 9000);
  });

  test('全局预期未设 → 0：自定值也不放行（读数卡入口就在卡内, 保持整卡不显示）', () => {
    assert.strictEqual(L.income.runwayExpectationOf(9000, 0), 0);
    assert.strictEqual(L.income.runwayExpectationOf(9000, null), 0);
    assert.strictEqual(L.income.runwayExpectationOf(9000, 'abc'), 0);
  });

  test('两处都没设 → 0（UI 据此整卡不显示）', () => {
    assert.strictEqual(L.income.runwayExpectationOf(0, 0), 0);
    assert.strictEqual(L.income.runwayExpectationOf(undefined, undefined), 0);
    assert.strictEqual(L.income.runwayExpectationOf('abc', 'abc'), 0);
  });

  test('runwayExpectationIsCustom 与分母口径同一判定（供读数卡标注「自定」）', () => {
    assert.strictEqual(L.income.runwayExpectationIsCustom(9000), true);
    assert.strictEqual(L.income.runwayExpectationIsCustom('9000'), true);
    for (const v of [0, null, undefined, '', 'abc', -1, Infinity]) {
      assert.strictEqual(L.income.runwayExpectationIsCustom(v), false, `${String(v)} 不算自定`);
    }
  });
});

describe('normalizeRunwayExpectationInput（输入框字符串 → 自定月消费：写入与预览共用）', () => {
  test('千分位/空白/数字串都按数值解析', () => {
    assert.strictEqual(L.income.normalizeRunwayExpectationInput('9,000', 5000), 9000);
    assert.strictEqual(L.income.normalizeRunwayExpectationInput(' 9000 ', 5000), 9000);
    assert.strictEqual(L.income.normalizeRunwayExpectationInput(9000, 5000), 9000);
    assert.strictEqual(L.income.normalizeRunwayExpectationInput('9000.5', 5000), 9000.5);
  });

  test('空串/非法/零/负值 → 0（未自定，回落全局预期）', () => {
    for (const bad of ['', '   ', null, undefined, 'abc', '0', '0.0', -1, '-9000', 0]) {
      assert.strictEqual(L.income.normalizeRunwayExpectationInput(bad, 5000), 0, `${String(bad)} → 0`);
    }
  });

  test('与全局预期相同 → 0（按默认存，继续跟着全局走；否则日后改全局本卡会默默钉住旧值）', () => {
    assert.strictEqual(L.income.normalizeRunwayExpectationInput('5,000', 5000), 0);
    assert.strictEqual(L.income.normalizeRunwayExpectationInput('5000', 5000), 0);
    assert.strictEqual(L.income.normalizeRunwayExpectationInput('9000', 5000), 9000);
    assert.strictEqual(L.income.normalizeRunwayExpectationInput('5000', 0), 5000);
  });

  test('不与读取侧口径矛盾：归一后的值经 runwayExpectationOf 解析回同一个数', () => {
    const globalExp = 5000;
    for (const raw of ['9,000', '5000', '', 'abc', '-1']) {
      const stored = L.income.normalizeRunwayExpectationInput(raw, globalExp);
      const effective = L.income.runwayExpectationOf(stored, globalExp);
      // 存 0 表示按默认（全局值）；否则必须原样读回
      assert.strictEqual(effective, stored > 0 ? stored : globalExp, `raw=${raw}`);
    }
  });
});

describe('runwayLiquidCNY（所选标签匹配的资产折算 CNY 合计）', () => {
  const refs = [{ catId: 'c1', tag: '活期现金' }];

  test('按 catId+tag 精确匹配，外币一律先折成 CNY 再合计（禁用原币值）', () => {
    globalThis.state = freshState(); // HKD 0.9 / USD 7.2
    const assets = [
      { amount: 100, currency: 'CNY', tags: { c1: '活期现金' } },
      { amount: 100, currency: 'HKD', tags: { c1: '活期现金' } },
      { amount: 100, currency: 'USD', tags: { c1: '活期现金' } },
      { amount: 999, currency: 'CNY', tags: { c1: '定期存款' } },
    ];
    const liquid = L.income.runwayLiquidCNY(assets, refs);
    assert.ok(approx(liquid, 100 + 90 + 720), '按当前汇率折算后相加');
    assert.notStrictEqual(liquid, 300, '不得把外币原币值当 CNY 直接相加');
  });

  test('折算按调用时的汇率重算，不缓存（汇率刷新后读数随之变）', () => {
    globalThis.state = freshState({ rates: { CNY: 1, HKD: 1, USD: 1, fetchedAt: null } });
    const assets = [{ amount: 100, currency: 'HKD', tags: { c1: '活期现金' } }];
    assert.strictEqual(L.income.runwayLiquidCNY(assets, refs), 100);
    globalThis.state.rates.HKD = 0.92;
    assert.strictEqual(L.income.runwayLiquidCNY(assets, refs), 92, '同一入参在新汇率下必须给出新结果');
  });

  test('同一资产命中多个所选标签只计一次', () => {
    globalThis.state = freshState();
    const assets = [{ amount: 500, currency: 'CNY', tags: { c1: '活期现金', c2: '货币基金' } }];
    const both = [{ catId: 'c1', tag: '活期现金' }, { catId: 'c2', tag: '货币基金' }];
    assert.strictEqual(L.income.runwayLiquidCNY(assets, both), 500);
  });

  test('跨分类 = 且：只计同时命中各分类所选标签的资产', () => {
    globalThis.state = freshState();
    const assets = [
      { amount: 100, currency: 'CNY', tags: { c1: '活期现金', c2: '高风险' } },
      { amount: 200, currency: 'CNY', tags: { c1: '定期存款', c2: '低风险' } },
      { amount: 50, currency: 'CNY', tags: { c1: '活期现金', c2: '低风险' } },
      { amount: 70, currency: 'CNY', tags: { c2: '低风险' } },
    ];
    const refs = [{ catId: 'c1', tag: '活期现金' }, { catId: 'c2', tag: '低风险' }];
    assert.strictEqual(L.income.runwayLiquidCNY(assets, refs), 50);
  });

  test('同分类 = 或：一个资产在一个分类下只有一个标签，同分类取交必然为零', () => {
    globalThis.state = freshState();
    const assets = [
      { amount: 10, currency: 'CNY', tags: { c1: '活期现金' } },
      { amount: 20, currency: 'CNY', tags: { c1: '定期存款' } },
      { amount: 999, currency: 'CNY', tags: { c1: '权益基金' } },
    ];
    const refs = [{ catId: 'c1', tag: '活期现金' }, { catId: 'c1', tag: '定期存款' }];
    assert.strictEqual(L.income.runwayLiquidCNY(assets, refs), 30);
  });

  test('同分类取并、跨分类取交（组合）', () => {
    globalThis.state = freshState();
    const assets = [
      { amount: 10, currency: 'CNY', tags: { c1: '活期现金', c2: '低风险' } },
      { amount: 20, currency: 'CNY', tags: { c1: '定期存款', c2: '低风险' } },
      { amount: 999, currency: 'CNY', tags: { c1: '活期现金', c2: '高风险' } },
      { amount: 888, currency: 'CNY', tags: { c1: '权益基金', c2: '低风险' } },
      { amount: 777, currency: 'CNY', tags: { c1: '定期存款', c2: '高风险' } },
    ];
    const refs = [
      { catId: 'c1', tag: '活期现金' }, { catId: 'c1', tag: '定期存款' },
      { catId: 'c2', tag: '低风险' },
    ];
    assert.strictEqual(L.income.runwayLiquidCNY(assets, refs), 30);
  });

  test('未选的分类不参与过滤：只选一个分类时，其余分类不施加任何约束', () => {
    globalThis.state = freshState();
    const assets = [
      { amount: 10, currency: 'CNY', tags: { c1: '活期现金', c2: '低风险' } },
      { amount: 20, currency: 'CNY', tags: { c1: '活期现金', c2: '高风险' } },
      { amount: 999, currency: 'CNY', tags: { c1: '权益基金', c2: '低风险' } },
    ];
    // 只选了 c1：c2 未选 → 不要求「必须是某个风险等级」
    assert.strictEqual(L.income.runwayLiquidCNY(assets, [{ catId: 'c1', tag: '活期现金' }]), 30);
    // 只选了 c2：c1 未选 → 不要求「必须是某类资产」
    assert.strictEqual(L.income.runwayLiquidCNY(assets, [{ catId: 'c2', tag: '低风险' }]), 1009);
  });

  test('所选分类里该资产没有对应标签 = 不满足（不能算进去）', () => {
    globalThis.state = freshState();
    const assets = [
      { amount: 10, currency: 'CNY', tags: { c2: '低风险' } },
      { amount: 20, currency: 'CNY', tags: { c1: '活期现金' } },
    ];
    assert.strictEqual(L.income.runwayLiquidCNY(assets, [{ catId: 'c1', tag: '活期现金' }]), 20);
  });

  test('引用缺 tag（畸形）不得匹配到「没有该分类标签」的资产', () => {
    globalThis.state = freshState();
    const assets = [
      { amount: 100, currency: 'CNY', tags: { c2: '低风险' } },
      { amount: 200, currency: 'CNY', tags: { c1: '活期现金' } },
    ];
    assert.strictEqual(L.income.runwayLiquidCNY(assets, [{ catId: 'c1' }]), null, '全部畸形 → 视为未选');
    assert.strictEqual(
      L.income.runwayLiquidCNY(assets, [{ catId: 'c1', tag: '活期现金' }, { catId: 'c2' }]), 200,
      '畸形项被忽略, 不影响合法项');
  });

  test('所选标签均无有效分类（防御）视为未选，返回 null', () => {
    globalThis.state = freshState();
    assert.strictEqual(L.income.runwayLiquidCNY([], [{ catId: 1, tag: 'x' }]), null);
  });

  test('未选标签返回 null（UI 据此走指引句，而不是把「没选」显示成 0）', () => {
    assert.strictEqual(L.income.runwayLiquidCNY([], []), null);
    assert.strictEqual(L.income.runwayLiquidCNY([], null), null);
  });

  test('选了标签但无资产命中返回 0', () => {
    assert.strictEqual(L.income.runwayLiquidCNY([], refs), 0);
  });

  test('tags 缺失/损坏的资产与空项不崩', () => {
    const assets = [{ amount: 1, currency: 'CNY' }, { amount: 2, currency: 'CNY', tags: null }, null];
    assert.strictEqual(L.income.runwayLiquidCNY(assets, refs), 0);
  });

  test('不修改入参', () => {
    const r = [{ catId: 'c1', tag: '活期现金' }];
    L.income.runwayLiquidCNY([{ amount: 1, currency: 'CNY', tags: { c1: '活期现金' } }], r);
    assert.deepStrictEqual(r, [{ catId: 'c1', tag: '活期现金' }]);
  });
});

describe('runwayMonths / runwayMonthsText（月数口径与展示）', () => {
  test('月数 = 所选标签的钱 ÷ 预期月消费', () => {
    assert.ok(approx(L.income.runwayMonths(42000, 6000), 7));
    assert.ok(approx(L.income.runwayMonths(0, 6000), 0));
  });

  test('预期未设 / 分子未选 / 非有限值返回 null', () => {
    assert.strictEqual(L.income.runwayMonths(42000, 0), null);
    assert.strictEqual(L.income.runwayMonths(42000, null), null);
    assert.strictEqual(L.income.runwayMonths(null, 6000), null);
    assert.strictEqual(L.income.runwayMonths(NaN, 6000), null);
    assert.strictEqual(L.income.runwayMonths(42000, NaN), null);
  });

  test('展示口径：整数月，小数一律舍弃（保守），不足一个月单独成句', () => {
    assert.strictEqual(L.income.runwayMonthsText(7), '7 个月');
    assert.strictEqual(L.income.runwayMonthsText(7.9), '7 个月', '不进位');
    assert.strictEqual(L.income.runwayMonthsText(11.99), '11 个月', '不会凑成 12 个月');
    assert.strictEqual(L.income.runwayMonthsText(1), '1 个月');
    assert.strictEqual(L.income.runwayMonthsText(0.99), '不足 1 个月');
    assert.strictEqual(L.income.runwayMonthsText(0.4), '不足 1 个月');
    assert.strictEqual(L.income.runwayMonthsText(0.05), '不足 1 个月');
    assert.strictEqual(L.income.runwayMonthsText(0), '不足 1 个月');
    assert.strictEqual(L.income.runwayMonthsText(null), '');
    assert.strictEqual(L.income.runwayMonthsText(NaN), '');
  });

  test('展示口径：一年以上拆成「x 年 x 月」，月数取整不进位', () => {
    assert.strictEqual(L.income.runwayMonthsText(12), '1 年');
    assert.strictEqual(L.income.runwayMonthsText(12.5), '1 年');
    assert.strictEqual(L.income.runwayMonthsText(15), '1 年 3 个月');
    assert.strictEqual(L.income.runwayMonthsText(60), '5 年');
    assert.strictEqual(L.income.runwayMonthsText(100), '8 年 4 个月');
    assert.strictEqual(L.income.runwayMonthsText(1200), '100 年');
    assert.strictEqual(L.income.runwayMonthsText(143.6), '11 年 11 个月', '不得进位成 12 年');
    assert.strictEqual(L.income.runwayMonthsText(23.7), '1 年 11 个月', '不得进位成 2 年');
    assert.strictEqual(L.income.runwayMonthsText(13.2), '1 年 1 个月');
  });
});

describe('runwayExpectation 迁移兜底（migrateState）', () => {
  test('缺失/损坏归 0，字符串归一为数字，负值归 0（0 = 未自定）', () => {
    globalThis.state = freshState();
    L.migrate.migrateState();
    assert.strictEqual(state.runwayExpectation, 0);

    globalThis.state = freshState({ runwayExpectation: '9000' });
    L.migrate.migrateState();
    assert.strictEqual(state.runwayExpectation, 9000);

    for (const bad of ['abc', NaN, null, -1]) {
      globalThis.state = freshState({ runwayExpectation: bad });
      L.migrate.migrateState();
      assert.strictEqual(state.runwayExpectation, 0, `${String(bad)} 归 0`);
    }
  });

  test('非有限数（JSON 里的 1e999 → Infinity）归 0，不留 Infinity 进存档', () => {
    globalThis.state = freshState({ runwayExpectation: Infinity });
    L.migrate.migrateState();
    assert.strictEqual(state.runwayExpectation, 0, 'NaN 会让读数行渲染出 ¥NaN，Infinity 会渲染出 ¥∞');
    assert.strictEqual(JSON.parse(JSON.stringify(state)).runwayExpectation, 0, '存回 JSON 后仍是有限数');
  });
});

describe('runwayTags 迁移兜底（migrateState）', () => {
  test('缺失/损坏归一为 []', () => {
    globalThis.state = freshState({ categories: [{ id: 'c1', name: 'x', tags: ['a'] }] });
    L.migrate.migrateState();
    assert.deepStrictEqual(state.runwayTags, []);
    globalThis.state = freshState({ categories: [], runwayTags: 'x' });
    L.migrate.migrateState();
    assert.deepStrictEqual(state.runwayTags, []);
  });

  test('指向已删标签/分类的引用在迁移期清理，重复项去掉且保序', () => {
    globalThis.state = freshState({
      categories: [{ id: 'c1', name: 'x', tags: ['a'] }],
      runwayTags: [{ catId: 'c1', tag: 'a' }, { catId: 'c1', tag: 'gone' }, { catId: 'c1', tag: 'a' }],
    });
    L.migrate.migrateState();
    assert.deepStrictEqual(state.runwayTags, [{ catId: 'c1', tag: 'a' }]);
  });
});

// ========== 本月预算消耗（趋势页进度读数卡）==========
describe('本月预算 monthExpenseTotal / daysInMonthOf / monthBudgetReading / monthBudgetNote', () => {
  test('monthExpenseTotal 只聚合本月，脏记录贡献 0', () => {
    const expenses = [
      { date: '2026-10-05', amount: 100 },
      { date: '2026-10-31', amount: 23.5 },
      { date: '2026-09-30', amount: 999 },   // 他月不计
      { date: '', amount: 50 },              // 空日期不计
      { amount: 50 },                        // 缺 date 不崩
      { date: '2026-10-02', amount: NaN },   // 脏金额归 0
      { date: '2026-10-02' },                // 缺金额归 0
    ];
    assert.strictEqual(L.expense.monthExpenseTotal(expenses, '2026-10'), 123.5);
    assert.strictEqual(L.expense.monthExpenseTotal(expenses, '2026-09'), 999);
    assert.strictEqual(L.expense.monthExpenseTotal([], '2026-10'), 0);
    assert.strictEqual(L.expense.monthExpenseTotal(null, '2026-10'), 0);
  });

  test('daysInMonthOf 平闰年与非法输入', () => {
    assert.strictEqual(L.date.daysInMonthOf('2026-01'), 31);
    assert.strictEqual(L.date.daysInMonthOf('2026-02'), 28);
    assert.strictEqual(L.date.daysInMonthOf('2024-02'), 29);
    assert.strictEqual(L.date.daysInMonthOf('2026-04'), 30);
    assert.strictEqual(L.date.daysInMonthOf(''), null);
    assert.strictEqual(L.date.daysInMonthOf('2026-13'), null);
    assert.strictEqual(L.date.daysInMonthOf('2026-00'), null);
    assert.strictEqual(L.date.daysInMonthOf('abc'), null);
    assert.strictEqual(L.date.daysInMonthOf(null), null);
  });

  test('monthBudgetReading 口径：剩余 = 预期 − 已花、今天算整天、打平算不超、百分比不封顶', () => {
    const t = new Date(2026, 9, 6);
    const r = L.expense.monthBudgetReading(1000, 5000, t);
    assert.strictEqual(r.remaining, 4000);
    assert.strictEqual(r.daysLeft, 26);
    approx(r.dailyLeft, 4000 / 26);
    assert.strictEqual(r.pctOfMonth, 20);
    assert.strictEqual(r.over, false);
    assert.strictEqual(r.excess, 0);

    const even = L.expense.monthBudgetReading(5000, 5000, t);
    assert.strictEqual(even.over, false);
    assert.strictEqual(even.remaining, 0);
    assert.strictEqual(even.dailyLeft, 0, '剩余为 0 时日均就是 0, 不显示负数');

    const over = L.expense.monthBudgetReading(6000, 5000, t);
    assert.strictEqual(over.over, true);
    assert.strictEqual(over.remaining, 0);
    assert.strictEqual(over.excess, 1000);
    assert.strictEqual(over.dailyLeft, 0);

    assert.strictEqual(over.pctOfMonth, 120);

    const first = L.expense.monthBudgetReading(0, 5000, new Date(2026, 9, 1));
    assert.strictEqual(first.daysLeft, 31);
    approx(first.dailyLeft, 5000 / 31);
    assert.strictEqual(first.over, false);

    const last = L.expense.monthBudgetReading(0, 5000, new Date(2026, 9, 31));
    assert.strictEqual(last.daysLeft, 1);
    assert.strictEqual(last.dailyLeft, 5000);

    const leap = L.expense.monthBudgetReading(0, 5000, new Date(2024, 1, 28));
    assert.strictEqual(leap.daysLeft, 2);

    // 非法 today 兜底为当下（不抛错, 字段仍齐备）
    const fallback = L.expense.monthBudgetReading(100, 5000, 'not-a-date');
    assert.ok(fallback && isFinite(fallback.daysLeft) && fallback.daysLeft >= 1);

    assert.strictEqual(L.expense.monthBudgetReading(1000, 0, t), null);
    assert.strictEqual(L.expense.monthBudgetReading(1000, -1, t), null);
    assert.strictEqual(L.expense.monthBudgetReading(1000, 'abc', t), null);
  });

  test('monthBudgetNote：剩余/超支两分支单一出口，打平不显示', () => {
    const t = new Date(2026, 9, 6);
    assert.strictEqual(
      L.expense.monthBudgetNote(L.expense.monthBudgetReading(1000, 5000, t)),
      '预算剩 ¥4,000.00 · 余 26 天 · 日均 ¥153.85');
    assert.strictEqual(
      L.expense.monthBudgetNote(L.expense.monthBudgetReading(6000, 5000, t)),
      '已超预算 ¥1,000.00 · 本月额度已用完');
    assert.strictEqual(L.expense.monthBudgetNote(L.expense.monthBudgetReading(5000, 5000, t)), '');
    assert.strictEqual(L.expense.monthBudgetNote(null), '');
    // 脏/缺字段的 reading：不抛错、不打印 ¥NaN，而是不渲染（渲染函数曾只守 remaining,
    // 实际却读 excess/daysLeft/dailyLeft——缺字段会扔 TypeError 而不是兑底）
    assert.strictEqual(L.expense.monthBudgetNote({ over: false, remaining: 100 }), '', '缺 daysLeft/dailyLeft 不炸');
    assert.strictEqual(L.expense.monthBudgetNote({ over: true, remaining: 0 }), '', '缺 excess 不炸');
    assert.strictEqual(L.expense.monthBudgetNote({}), '');
    assert.strictEqual(L.expense.monthBudgetNote({ over: false, remaining: 100, daysLeft: 26, dailyLeft: NaN }), '', 'NaN 不当成数字渲染');
    assert.strictEqual(L.expense.monthBudgetNote({ over: true, remaining: 0, excess: Infinity, daysLeft: 26, dailyLeft: 0 }), '', 'Infinity 同样不渲染');
  });
});

describe('本月预算口径单一来源（monthExpenseTotal 与 monthlyExpenseTotals 同式）', () => {
  test('monthExpenseTotal 与 monthlyExpenseTotals 对同一月份给出相同合计（容错逻辑不得分裂）', () => {
    const expenses = [
      { date: '2026-10-05', amount: 100 },
      { date: '2026-10-31', amount: 23.5 },
      { date: '2026-09-30', amount: 999 },
      { date: '', amount: 50 },
      { date: '2026-10-02', amount: NaN },
    ];
    const fromAggregate = L.expense.monthlyExpenseTotals(expenses).find(x => x.month === '2026-10').total;
    assert.strictEqual(L.expense.monthExpenseTotal(expenses, '2026-10'), fromAggregate);
    assert.strictEqual(L.expense.monthExpenseTotal(expenses, '2026-08'), 0);
    assert.strictEqual(L.expense.monthExpenseTotal(null, '2026-10'), 0);
  });
});

describe('sumAmountCNY（金额合计：分布图总数与报头净资产共用一个口径）', () => {
  const RATES = { CNY: 1, HKD: 0.92, USD: 7.24 };

  test('按各自汇率折算后求和（与 toCNY 同口径，不再二次取倒）', () => {
    const assets = [
      { amount: 100, currency: 'CNY' },
      { amount: 100, currency: 'HKD' },   // 100 × 0.92 = 92
      { amount: 10, currency: 'USD' },    // 10 × 7.24 = 72.4
    ];
    assert.strictEqual(L.money.sumAmountCNY(assets, RATES), 264.4);
  });

  test('与 toCNY 逐项折算等价（同一口径，不二次取倒）', () => {
    const assets = [
      { id: 'a', amount: 1234.5, currency: 'CNY', tags: {} },
      { id: 'b', amount: 88, currency: 'USD', tags: {} },
      { id: 'c', amount: 250, currency: 'HKD', tags: {} },
    ];
    globalThis.state = { ...freshState(), rates: { ...RATES }, assets };
    const expected = assets.reduce((s, a) => s + L.money.toCNY(a.amount, a.currency), 0);
    assert.strictEqual(L.money.sumAmountCNY(assets, RATES), expected);
  });

  test('边界：空数组 / null / 缺失 rates / 非有限金额', () => {
    assert.strictEqual(L.money.sumAmountCNY([], RATES), 0);
    assert.strictEqual(L.money.sumAmountCNY(null, RATES), 0);
    assert.strictEqual(L.money.sumAmountCNY(undefined, undefined), 0);
    // 无 rates 时按 1:1 兜底（与 amountAtRates 一致，不抛错、不出 NaN）
    assert.strictEqual(L.money.sumAmountCNY([{ amount: 50, currency: 'HKD' }], null), 50);
    const dirty = L.money.sumAmountCNY([
      { amount: NaN, currency: 'CNY' },
      { amount: Infinity, currency: 'CNY' },
      { amount: '30', currency: 'CNY' },
    ], RATES);
    assert.ok(Number.isFinite(dirty), '总数必须是有限数');
    assert.strictEqual(dirty, 30);
  });

  test('只累加传入的集合（当前筛选范围），不吃全局值', () => {
    const all = [
      { amount: 1000, currency: 'CNY' },
      { amount: 500, currency: 'CNY' },
    ];
    const subset = all.filter(a => a.amount === 500);
    assert.strictEqual(L.money.sumAmountCNY(all, RATES), 1500);
    assert.strictEqual(L.money.sumAmountCNY(subset, RATES), 500);
  });
});

describe('行级激活键位 activateKeyAction（可点即键盘可达，单一来源）', () => {
  test('Enter 与 Space 都算激活（role=button 的两种预期键位）', () => {
    assert.strictEqual(L.ui.activateKeyAction('Enter'), true);
    assert.strictEqual(L.ui.activateKeyAction(' '), true);
  });

  test('其余键不激活：Tab 留给焦点移动、Esc 留给关闭、方向键留给滚动', () => {
    for (const k of ['Tab', 'Escape', 'ArrowDown', 'a', '', null, undefined]) {
      assert.strictEqual(L.ui.activateKeyAction(k), false, `${JSON.stringify(k)} 不应激活`);
    }
  });
});

describe('排序表头 aria-sort 口径 sortAriaSort（单一来源）', () => {
  test('当前列按方向给 ascending / descending，其余列 none', () => {
    assert.strictEqual(L.ui.sortAriaSort('amount', 'asc', 'amount'), 'ascending');
    assert.strictEqual(L.ui.sortAriaSort('amount', 'desc', 'amount'), 'descending');
    assert.strictEqual(L.ui.sortAriaSort('amount', 'asc', 'name'), 'none');
    assert.strictEqual(L.ui.sortAriaSort('', 'asc', 'name'), 'none');
  });

  test('脏输入不产出非法值（aria-sort 只认四个字面量）', () => {
    const allowed = ['ascending', 'descending', 'none', 'other'];
    const cases = [[null, null, null], [undefined, 'x', 'a'], ['a', 'sideways', 'a'], ['a', 'asc', null]];
    for (const [by, dir, f] of cases) {
      const got = L.ui.sortAriaSort(by, dir, f);
      assert.ok(allowed.includes(got), `sortAriaSort($by},${dir},${f}) 产出非法值 ${got}`);
    }
  });
});

describe('便条的播报优先级', () => {
  // 便条容器原先写死 aria-live="polite"：所有知会（含 22 处 error）都排队等读屏器空闲才念。
  // 但 error 的语义是「出错了、等你处理」——排队到用户下一次操作之后才念，
  // 等于把「现在就得知道」降级成「顺口提一句」。判据下沉到 logic.js（可单测）。
  test('error 用 assertive：出错了要立刻打断朗读，不能排队', () => {
    assert.strictEqual(L.ui.toastLiveMode('error'), 'assertive');
  });

  test('success / info 用 polite：知会性反馈不该打断用户正在听的内容', () => {
    assert.strictEqual(L.ui.toastLiveMode('success'), 'polite');
    assert.strictEqual(L.ui.toastLiveMode('info'), 'polite');
  });

  test('未知 / 缺失类型一律保守取 polite（绝不误用 assertive 去打断）', () => {
    for (const t of [undefined, null, '', 'warn', 'ERROR', 0]) {
      assert.strictEqual(L.ui.toastLiveMode(t), 'polite', `类型 ${String(t)} 应回落 polite`);
    }
  });

  test('只可能产出两个合法值（写进 DOM 属性，写错了浏览器不报错、只是静默失效）', () => {
    const seen = new Set();
    for (const t of ['error', 'success', 'info', 'x', undefined]) seen.add(L.ui.toastLiveMode(t));
    for (const v of seen) assert.ok(['assertive', 'polite'].includes(v), `产出非法值 ${v}`);
  });
});

describe('排序列头对读屏器的表述', () => {
  // 背景：表头是 role="button"（不是 columnheader），而 aria-sort **按规范未定义在 button 上**
  // ——实测 Chrome 的 AX 树里那枚属性不产生任何 sort 信息。真正能被念出来的是**可访问名**，
  // 而当时可访问名里的状态只是一个 ▲/▼ 字形（读屏器念作「上三角」之类），等于没说方向。
  // 故把方向写进可访问名（可测：AX 快照里直接看得到），aria-sort 保留但不再当唯一依赖。
  test('未排序列不带状态后缀（不要给每一列都加噪声）', () => {
    assert.strictEqual(L.ui.sortAriaLabel('金额', '', 'asc', 'amount'), '');
    assert.strictEqual(L.ui.sortAriaLabel('金额', 'name', 'asc', 'amount'), '');
  });

  test('升序 / 降序要念得出来（这是唯一真正到达读屏器的通道）', () => {
    assert.strictEqual(L.ui.sortAriaLabel('金额', 'amount', 'asc', 'amount'), '金额，已按升序排列');
    assert.strictEqual(L.ui.sortAriaLabel('金额', 'amount', 'desc', 'amount'), '金额，已按降序排列');
  });

  test('必须保留可见列名（WCAG「名称包含可见文字」，否则语音控制喊不出这一列）', () => {
    for (const [by, dir] of [['amount', 'asc'], ['amount', 'desc']]) {
      const out = L.ui.sortAriaLabel('金额', by, dir, 'amount');
      assert.ok(out.startsWith('金额'), `可访问名必须以可见列名开头，实际 ${out}`);
    }
  });

  test('方向取值只认 asc/desc，脏值一律当未排序（不误报方向）', () => {
    assert.strictEqual(L.ui.sortAriaLabel('金额', 'amount', 'sideways', 'amount'), '');
    assert.strictEqual(L.ui.sortAriaLabel('金额', 'amount', undefined, 'amount'), '');
  });
});

describe('拖拽排序的键盘替代', () => {
  test('上移 / 下移：把 srcIdx 的元素挪到目标位置', () => {
    const arr = ['a', 'b', 'c', 'd'];
    assert.deepStrictEqual(L.ui.moveAssetIndex(arr, 0, 2), ['b', 'c', 'a', 'd']);
    assert.deepStrictEqual(L.ui.moveAssetIndex(arr, 3, 0), ['d', 'a', 'b', 'c']);
    assert.deepStrictEqual(L.ui.moveAssetIndex(['a', 'b'], 0, 1), ['b', 'a']);
  });

  test('相邻移动（↑/↓ 一次一格）', () => {
    assert.deepStrictEqual(L.ui.moveAssetIndex(['a', 'b', 'c'], 1, 0), ['b', 'a', 'c']);
    assert.deepStrictEqual(L.ui.moveAssetIndex(['a', 'b', 'c'], 1, 2), ['a', 'c', 'b']);
  });

  test('越界 / 非法输入：原样返回，不产生任何变化', () => {
    assert.deepStrictEqual(L.ui.moveAssetIndex(['a', 'b'], -1, 1), ['a', 'b']);
    assert.deepStrictEqual(L.ui.moveAssetIndex(['a', 'b'], 0, 5), ['a', 'b']);
    assert.deepStrictEqual(L.ui.moveAssetIndex(['a', 'b'], 5, 0), ['a', 'b']);
    assert.deepStrictEqual(L.ui.moveAssetIndex([], 0, 1), []);
    assert.deepStrictEqual(L.ui.moveAssetIndex(['a'], 0, 0), ['a']);
  });

  test('不修改原数组（调用方拿返回值赋回 state，误用原地版本会静默不渲染）', () => {
    const arr = ['a', 'b'];
    L.ui.moveAssetIndex(arr, 0, 1);
    assert.deepStrictEqual(arr, ['a', 'b']);
  });
});

describe('弹窗弹出后的指针守卫（长按自动弹窗的安全闸）', () => {
  // 长按满时长自动弹确认框时，抬起的手指/松开的指针会紧跟一次 pointerup 与 click。
  // 遮罩 click 会关掉确认框、pointerup 会触发长按收尾——都必须在「刚弹出」的短窗内忽略。
  // 判据（窗口多长、何时开闸）下沉 logic.js（可单测），DOM 侧只管查。
  test('pointerup 落在窗口内 → 忽略；窗外 → 放行', () => {
    assert.strictEqual(L.ui.autoOpenGuard(100, 1000), false, '弹出后 100ms 内的松手要忽略');
    assert.strictEqual(L.ui.autoOpenGuard(900, 1000), false, '900ms 仍在守卫窗内');
    assert.strictEqual(L.ui.autoOpenGuard(1200, 1000), true, '弹出 1200ms 后放行');
  });

  test('窗口时长必须是正的小量（太长会把用户真点的确认也吞掉）', () => {
    assert.ok(L.ui.AUTO_OPEN_GUARD_MS > 0 && L.ui.AUTO_OPEN_GUARD_MS < 1000,
      '守卫窗 ' + L.ui.AUTO_OPEN_GUARD_MS + 'ms 不合理：须在 (0, 1000) 内');
  });
});

describe('Tab/模式切换入场的方向判定（翻页的方向感）', () => {
  // 目标按钮在当前按钮右侧 → 内容自右滑入（1），左侧 → 自左滑入（-1）。
  // 判定下沉 logic.js：页面只把实测的 offsetLeft 喂进来，两处调用点（switchTab/switchMode）
  // 不得各写一份算式——那样窗口换宽后两处的手感会各自漂移。
  test('右侧 → 1，左侧 → -1，同一位置或取不到位置 → 0', () => {
    assert.strictEqual(L.ui.paneEnterShift(0, 120), 1);
    assert.strictEqual(L.ui.paneEnterShift(120, 0), -1);
    assert.strictEqual(L.ui.paneEnterShift(80, 80), 0);
    assert.strictEqual(L.ui.paneEnterShift(null, 80), 0);
    assert.strictEqual(L.ui.paneEnterShift(80, null), 0);
    assert.strictEqual(L.ui.paneEnterShift(undefined, undefined), 0);
    assert.strictEqual(L.ui.paneEnterShift(Number.NaN, 80), 0);
  });

  test('看方向不看距离（窗口变宽后 offsetLeft 全变，方向不变）', () => {
    assert.strictEqual(L.ui.paneEnterShift(5, 999), 1);
    assert.strictEqual(L.ui.paneEnterShift(999, 5), -1);
  });
});

describe('下拉框固有宽度的钉住判据（opt-in base-select 的补偿）', () => {
  // 背景：`appearance: base-select` 让 select 不再按最长选项取宽，实测换选中项宽度在
  // 160 / 186 / 214 之间跳（原生恒定 231）。唯一稳的办法是量一次固有宽钉在 --sel-w 上。
  // 这里只守「该不该钉」的判据，量宽与写变量归 DOM 侧。
  test('有实质选项才钉（空下拉要留白等填充）', () => {
    assert.strictEqual(L.ui.shouldPinSelectWidth(['全部时间', '2026年2月', '2026年1月']), true);
    assert.strictEqual(L.ui.shouldPinSelectWidth(['货币类型']), true);
  });

  test('全空 / 全空串 / 无选项都不钉', () => {
    assert.strictEqual(L.ui.shouldPinSelectWidth([]), false);
    assert.strictEqual(L.ui.shouldPinSelectWidth(null), false);
    assert.strictEqual(L.ui.shouldPinSelectWidth(undefined), false);
    assert.strictEqual(L.ui.shouldPinSelectWidth(['', '']), false);
    assert.strictEqual(L.ui.shouldPinSelectWidth(['   ', '\n']), false, '纯空白也不算实质内容');
  });

  test('占位项与实质选项并存时必须钉（否则缩到占位项那么窄）', () => {
    assert.strictEqual(L.ui.shouldPinSelectWidth(['全部标签', '', '通勤交通与打车费报销单据']), true);
  });

  test('脏值不抛（null/undefined 混在选项里）', () => {
    assert.strictEqual(L.ui.shouldPinSelectWidth([null, undefined]), false);
    assert.strictEqual(L.ui.shouldPinSelectWidth([null, '2026年2月']), true);
  });
});

// ========== 多语言 ==========
describe('多语言词条 t / normalizeLang / langTag', () => {
  test('语言值只认 zh / en，其余一律回落默认（英文）', () => {
    assert.strictEqual(L.i18n.I18N_DEFAULT, 'en');
    assert.deepStrictEqual(L.i18n.I18N_LANGS, ['en', 'zh']);
    assert.strictEqual(L.i18n.normalizeLang('zh'), 'zh');
    assert.strictEqual(L.i18n.normalizeLang('en'), 'en');
    for (const v of [undefined, null, '', 'zh-CN', 'ZH', 'fr', 0, {}]) {
      assert.strictEqual(L.i18n.normalizeLang(v), 'en', `脏值 ${String(v)} 应回落英文`);
    }
  });

  test('<html lang> 用地区标签：zh → zh-CN，其余 en', () => {
    assert.strictEqual(L.i18n.langTag('zh'), 'zh-CN');
    assert.strictEqual(L.i18n.langTag('en'), 'en');
    assert.strictEqual(L.i18n.langTag(undefined), 'en');
  });

  test('中文下词条键原样返回（源文案即键），英文下取英文表', () => {
    globalThis.state = freshState({ lang: 'zh' });
    assert.strictEqual(L.i18n.t('资产'), '资产');
    globalThis.state = freshState({ lang: 'en' });
    assert.strictEqual(L.i18n.t('资产'), 'Assets');
  });

  test('缺词条回落中文原文，不显示键名也不抛错', () => {
    globalThis.state = freshState({ lang: 'en' });
    assert.strictEqual(L.i18n.t('这个词条故意不存在'), '这个词条故意不存在');
  });

  test('插值：{name} 按名替换，未提供的占位符原样保留', () => {
    globalThis.state = freshState({ lang: 'zh' });
    assert.strictEqual(L.i18n.t('已删除「{p1}」', { p1: '招行' }), '已删除「招行」');
    assert.strictEqual(L.i18n.t('已删除「{p1}」', {}), '已删除「{p1}」');
    // 值里的 $& $1 之类不得被当成替换模式（String.replace 回调形态）
    assert.strictEqual(L.i18n.t('已删除「{p1}」', { p1: '$&$1' }), '已删除「$&$1」');
  });

  test('单复数：值为数组时按 n=1 取单数', () => {
    globalThis.state = freshState({ lang: 'zh' });
    assert.strictEqual(L.i18n.t('资产'), '资产');
    const table = L.i18n.I18N_EN;
    table['__probe__'] = ['{n} asset', '{n} assets'];
    try {
      globalThis.state = freshState({ lang: 'en' });
      assert.strictEqual(L.i18n.t('__probe__', { n: 1 }), '1 asset');
      assert.strictEqual(L.i18n.t('__probe__', { n: 3 }), '3 assets');
      assert.strictEqual(L.i18n.t('__probe__', { n: 0 }), '0 assets');
    } finally {
      delete table['__probe__'];
    }
  });

  test('无 state 时按默认语言（英文）取词，不抛 ReferenceError', () => {
    const saved = globalThis.state;
    delete globalThis.state;
    try {
      assert.strictEqual(L.i18n.t('资产'), 'Assets');
    } finally {
      globalThis.state = saved;
    }
  });

  test('日期选择器的第一天同样是周一（与月份图同一条轴）', () => {
    const l10ns = {
      default: { weekdays: { shorthand: ['Sun', 'Mon'], longhand: ['Sunday', 'Monday'] }, firstDayOfWeek: 0 },
      zh: { weekdays: { shorthand: ['周日', '周一'], longhand: ['周日', '周一'] }, firstDayOfWeek: 1 },
    };
    const en = L.i18n.flatpickrLocale(l10ns, 'en');
    assert.strictEqual(en.firstDayOfWeek, 1, '英文 locale 自带周日开头，必须改正');
    assert.deepStrictEqual(en.weekdays.shorthand, ['Sun', 'Mon'], '只改起点，不改星期名');
    assert.strictEqual(l10ns.default.firstDayOfWeek, 0, '不得改写库自带的 locale（全局共享，改了影响别处）');
    assert.deepStrictEqual(L.i18n.flatpickrLocale(l10ns, 'zh').weekdays.shorthand, ['周日', '周一'], '中文取 zh 那一份');
    const none = L.i18n.flatpickrLocale(undefined, 'en');
    assert.strictEqual(none.firstDayOfWeek, 1, '库没加载（词条表为空）也要给出周一起点');
    assert.strictEqual(L.i18n.flatpickrLocale({ zh: {} }, 'en').firstDayOfWeek, 1, '缺 default 一份时不崩');
  });
});

describe('migrateState：语言设置的归一', () => {
  test('缺失语言 → 默认英文', () => {
    globalThis.state = freshState({ categories: [], lang: undefined });
    L.migrate.migrateState();
    assert.strictEqual(state.lang, 'en');
  });

  test('保留 zh；脏值归英文', () => {
    globalThis.state = freshState({ lang: 'zh', categories: [{ id: 'currency', name: '货币类型', builtin: true, tags: ['CNY'] }] });
    L.migrate.migrateState();
    assert.strictEqual(state.lang, 'zh');

    globalThis.state = freshState({ lang: 'klingon', categories: [{ id: 'currency', name: '货币类型', builtin: true, tags: ['CNY'] }] });
    L.migrate.migrateState();
    assert.strictEqual(state.lang, 'en');
  });

  test('内置货币分类的名称跟随当前语言，已有的分类名不被改写（那是用户数据）', () => {
    globalThis.state = freshState({ lang: 'en', categories: [] });
    L.migrate.migrateState();
    assert.strictEqual(state.categories[0].id, 'currency');
    assert.strictEqual(state.categories[0].name, 'Currency');

    globalThis.state = freshState({ lang: 'zh', categories: [] });
    L.migrate.migrateState();
    assert.strictEqual(state.categories[0].name, '货币类型');

    globalThis.state = freshState({ lang: 'en', categories: [{ id: 'currency', name: '货币类型', builtin: true, tags: ['CNY'] }] });
    L.migrate.migrateState();
    assert.strictEqual(state.categories[0].name, '货币类型');
  });
});

describe('月份标签跟随界面语言（英文用 Intl 短月名）', () => {
  test('中文：{y}年{m}月（原有行为不变）', () => {
    globalThis.state = freshState({ lang: 'zh' });
    assert.strictEqual(L.date.monthLabel('2024-01'), '2024年1月');
    assert.strictEqual(L.date.monthLabel('2024-12'), '2024年12月');
  });

  test('英文：Mon YYYY（12 个月名不进词条表）', () => {
    globalThis.state = freshState({ lang: 'en' });
    assert.strictEqual(L.date.monthLabel('2026-02'), 'Feb 2026');
    assert.strictEqual(L.date.monthLabel('2024-12'), 'Dec 2024');
    assert.strictEqual(L.date.monthLabel('2024-01'), 'Jan 2024');
  });

  test('脏值不抛、不做时区位移（UTC 解析，西半球也不跨月）', () => {
    globalThis.state = freshState({ lang: 'en' });
    assert.strictEqual(L.date.monthLabel(''), '');
    assert.strictEqual(L.date.monthLabel(null), '');
    assert.strictEqual(L.date.monthLabel('2024'), '2024');
    assert.strictEqual(L.date.monthLabel('2024-01'), 'Jan 2024');
  });
});

describe('单复数：计数取自 vars.n 或 vars.p1，不拿金额当计数', () => {
  test('{p1} 项资产：1 与 3 分别取单/复数', () => {
    globalThis.state = freshState({ lang: 'en' });
    assert.strictEqual(L.i18n.t('{p1} 项资产', { p1: 1 }), '1 asset');
    assert.strictEqual(L.i18n.t('{p1} 项资产', { p1: 3 }), '3 assets');
  });

  test('计数句的首个占位符是数量时，p1 驱动单复数（不必额外传 n）', () => {
    globalThis.state = freshState({ lang: 'en' });
    assert.strictEqual(L.i18n.t('{p1} 笔记录', { p1: 1 }), '1 entry');
    assert.strictEqual(L.i18n.t('{p1} 笔记录 | 合计 ', { p1: 2 }), '2 entries | Total ');
  });

  test('月份图计数句也走单复数（1 entries 是真实出现过的错）', () => {
    globalThis.state = freshState({ lang: 'en' });
    assert.strictEqual(L.i18n.t('{n} 笔', { n: 1 }), '1 entry');
    assert.strictEqual(L.i18n.t('{n} 笔', { n: 2 }), '2 entries');
  });

  test('显式 n 优先（数量不是第一个占位符时）', () => {
    globalThis.state = freshState({ lang: 'en' });
    const table = L.i18n.I18N_EN;
    table['__plural_probe__'] = ['one {p1}', 'many {p1}'];
    try {
      assert.strictEqual(L.i18n.t('__plural_probe__', { p1: 5, n: 1 }), 'one 5');
      assert.strictEqual(L.i18n.t('__plural_probe__', { p1: 1, n: 2 }), 'many 1');
    } finally {
      delete table['__plural_probe__'];
    }
  });

  test('中文词条不参与单复数（永远是字符串）', () => {
    globalThis.state = freshState({ lang: 'zh' });
    assert.strictEqual(L.i18n.t('{p1} 项资产', { p1: 1 }), '1 项资产');
    assert.strictEqual(L.i18n.t('{p1} 项资产', { p1: 5 }), '5 项资产');
  });
});

describe('示例数据（纯逻辑：只产数据，不碰 DOM 与 state）', () => {
  const fixedNow = new Date(2026, 10, 15); // 2026-11-15，避开月末

  test('资产示例：6 个月快照，月份连续且以当月收尾', () => {
    globalThis.state = freshState({ lang: 'zh' });
    const out = L.demo.assetDemo({ now: fixedNow, genId: (() => { let i = 0; return () => 'id' + (++i); })() });
    assert.strictEqual(out.snapshots.length, 6);
    assert.deepStrictEqual(out.snapshots.map((s) => s.month), ['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11']);
    const ids = out.snapshots[0].assets.map((a) => a.id);
    for (const s of out.snapshots) assert.deepStrictEqual(s.assets.map((a) => a.id), ids);
    // 账本取最后一个月（最新事实），不是别的月
    assert.deepStrictEqual(out.assets.map((a) => a.id), ids);
    assert.deepStrictEqual(out.assets.map((a) => a.amount), out.snapshots[5].assets.map((a) => a.amount));
  });

  test('资产示例：分类顺序为 内置货币 → 资产类型 → 风险等级，且不改写内置分类', () => {
    globalThis.state = freshState({ lang: 'zh' });
    const currency = { id: 'currency', name: '货币类型', builtin: true, tags: ['CNY', 'HKD', 'USD'] };
    const out = L.demo.assetDemo({ now: fixedNow, genId: () => 'x', currencyCat: currency });
    assert.deepStrictEqual(out.categories[0], currency, '内置分类原样带入（不复制、不改名）');
    assert.strictEqual(out.categories.length, 3);
    assert.deepStrictEqual(out.categories[1].tags, ['活期现金', '定期存款', '权益基金', '债券基金', '银行理财']);
    assert.deepStrictEqual(out.categories[2].tags, ['低风险', '中风险', '高风险']);
    for (const a of out.assets) {
      assert.strictEqual(a.tags[out.categories[1].id] !== undefined, true);
      assert.strictEqual(a.tags[out.categories[2].id] !== undefined, true);
      assert.strictEqual(a.tags.currency, a.currency);
    }
  });

  test('资产示例：金额非负、汇率齐全、快照 totalCNY 与资产同口径', () => {
    globalThis.state = freshState({ lang: 'zh' });
    const out = L.demo.assetDemo({ now: fixedNow, genId: () => 'x' });
    assert.deepStrictEqual(out.rates, { CNY: 1, HKD: 0.92, USD: 7.24, fetchedAt: out.rates.fetchedAt });
    for (const s of out.snapshots) {
      for (const a of s.assets) assert.ok(a.amount >= 0, '金额不得为负');
      const recomputed = L.money.sumAmountCNY(s.assets, s.currencyRates);
      assert.ok(Math.abs(s.totalCNY - recomputed) < 1e-9, `快照 ${s.month} 的 totalCNY 必须与资产同口径`);
      assert.deepStrictEqual(s.currencyRates, out.rates);
    }
  });

  test('资产示例：语言取创建那一刻（英文界面产出英文分类名）', () => {
    globalThis.state = freshState({ lang: 'en' });
    const currency = { id: 'currency', name: 'Currency', builtin: true, tags: ['CNY'] };
    const out = L.demo.assetDemo({ now: fixedNow, genId: () => 'x', currencyCat: currency });
    assert.strictEqual(out.categories[1].name, L.i18n.I18N_EN['资产类型']);
    assert.strictEqual(out.categories[2].name, L.i18n.I18N_EN['风险等级']);
  });

  test('消费示例：分类顺序为 消费类别 → 支付方式 → 消费频率，且沿用已有的 expense-type', () => {
    globalThis.state = freshState({ lang: 'zh' });
    const existing = { id: 'expense-type', name: '消费类别', builtin: false, tags: ['餐饮'] };
    const out = L.demo.expenseDemo({ now: fixedNow, genId: (() => { let i = 0; return () => 'e' + (++i); })() , expenseTypeCat: existing });
    assert.deepStrictEqual(out.expenseCategories[0], existing, '已有的消费类别原样沿用（不新建第二份）');
    assert.strictEqual(out.expenseCategories.length, 3);
    assert.deepStrictEqual(out.expenseCategories[1].tags, ['微信', '支付宝', '现金', '银行卡']);
    assert.deepStrictEqual(out.expenseCategories[2].tags, ['日常', '偶尔', '一次性']);
  });

  test('消费示例：日期合法、金额为正、每笔都带齐三个分类的标签', () => {
    globalThis.state = freshState({ lang: 'zh' });
    const out = L.demo.expenseDemo({ now: fixedNow, genId: (() => { let i = 0; return () => 'e' + (++i); })() });
    assert.ok(out.expenses.length > 0);
    const [typeCat, payCat, freqCat] = out.expenseCategories;
    for (const e of out.expenses) {
      assert.match(e.date, /^\d{4}-\d{2}-\d{2}$/, '日期是 ISO 形状');
      assert.ok(L.date.daysInMonthOf(e.date.slice(0, 7)) >= Number(e.date.slice(8)), '日期落在当月天数内');
      assert.ok(e.amount > 0, '金额为正');
      assert.strictEqual(typeof e.note, 'string');
      assert.ok(e.tags[typeCat.id] && e.tags[payCat.id] && e.tags[freqCat.id], '三个分类都要有标签');
    }
    const months = [...new Set(out.expenses.map((e) => e.date.slice(0, 7)))].sort();
    assert.deepStrictEqual(months, ['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11']);
    assert.ok(out.expenses.every((e) => e.date.slice(0, 7) <= '2026-11'), '不得产出未来月份');
  });

  test('消费示例：金额保留两位小数（不产生浮点尾巴）', () => {
    globalThis.state = freshState({ lang: 'zh' });
    const out = L.demo.expenseDemo({ now: fixedNow, genId: () => 'x' });
    for (const e of out.expenses) {
      assert.strictEqual(Math.round(e.amount * 100) / 100, e.amount, `${e.amount} 应恰好两位小数`);
      assert.ok(Number.isInteger(Math.round(e.amount * 100)), `${e.amount} 到分是整数`);
    }
  });
});

describe('图表动画参数（节奏系统的一部分：不沿用库默认 1000ms）', () => {
  test('正常动效：时长取 --mo-mid 的秒数换算成毫秒', () => {
    assert.deepStrictEqual(L.motion.chartMotion(0.25, false), {
      animation: true, animationDuration: 250, animationEasing: 'cubicOut',
    });
  });

  test('减动效：直接关掉（不是把时长改成 1ms）', () => {
    assert.deepStrictEqual(L.motion.chartMotion(0.25, true), { animation: false });
  });

  test('缺省/非法 mid 秒数回落 250ms，不产出 NaN', () => {
    for (const bad of [undefined, null, NaN, '', 'abc']) {
      const r = L.motion.chartMotion(bad, false);
      assert.strictEqual(r.animationDuration, 250, `${String(bad)} 应回落 250`);
      assert.ok(Number.isFinite(r.animationDuration));
    }
  });

  test('绝不等于库默认的 1000ms（那正是要修的那个值）', () => {
    assert.notStrictEqual(L.motion.chartMotion(0.25, false).animationDuration, 1000);
  });
});

// ========== 月份图 ==========
describe('月份图：分档、周对齐与漏记天数', () => {
  const ex = (date, amount) => ({ id: date + amount, date, amount, note: '', tags: {} });

  test('笔数分档写死：0 / 1 / 2 / 3-4 / 5+', () => {
    assert.deepStrictEqual([0, 1, 2, 3, 4, 5, 99].map(L.monthGrid.countLevel), [0, 1, 2, 3, 3, 4, 4]);
    assert.strictEqual(L.monthGrid.countLevel('2'), 2, '字符串笔数不该落成 NaN 档');
    assert.strictEqual(L.monthGrid.countLevel(null), 0);
  });

  test('金额分档按当月最大值四分位：0 不占档，最小的一档给 1', () => {
    assert.strictEqual(L.monthGrid.amountLevel(0, 100), 0);
    assert.strictEqual(L.monthGrid.amountLevel(10, 100), 1);
    assert.strictEqual(L.monthGrid.amountLevel(25, 100), 2);
    assert.strictEqual(L.monthGrid.amountLevel(50, 100), 3);
    assert.strictEqual(L.monthGrid.amountLevel(100, 100), 4);
    assert.strictEqual(L.monthGrid.amountLevel(10, 0), 0, '整月都是 0 时不除零');
  });

  test('非等宽日期直接丢，不参与聚合', () => {
    const t = L.monthGrid.dayTotals([ex('2026-03-01', 5), ex('2026-3-1', 5), ex('', 5), null]);
    assert.deepStrictEqual(Object.keys(t), ['2026-03-01']);
    assert.strictEqual(t['2026-03-01'].count, 1);
    assert.strictEqual(t['2026-03-01'].total, 5);
  });

  test('7 列、周一起：1 号落在它真实的星期几上', () => {
    const view = L.monthGrid.build([ex('2026-03-01', 10), ex('2026-03-02', 5)], '2026-03', 'count', '2026-03-05');
    assert.ok(view.weeks.every(w => w.length === 7), '每行 7 格');
    assert.strictEqual(view.weeks[0][6].date, '2026-03-01', '2026-03-01 是周日，落在首行最后一格');
    assert.strictEqual(view.weeks[0][6].count, 1);
    assert.strictEqual(view.weeks[1][0].date, '2026-03-02');
    assert.deepStrictEqual(view.weeks[0].slice(0, 6), [null, null, null, null, null, null], '首行前面补空格');
  });

  test('汇总：笔数、金额、当月最大值', () => {
    const view = L.monthGrid.build([ex('2026-03-01', 10), ex('2026-03-01', 5), ex('2026-03-02', 700)], '2026-03', 'count', '2026-03-05');
    assert.strictEqual(view.count, 3);
    assert.strictEqual(view.amount, 715);
    assert.strictEqual(view.maxAmount, 700);
  });

  test('未来日期标 future（页面据此禁用），且不计入漏记', () => {
    const view = L.monthGrid.build([], '2026-03', 'count', '2026-03-05');
    assert.strictEqual(view.weeks[1][4].future, true, '03-06 是未来');
    assert.strictEqual(view.weeks[1][3].future, false, '今天是未来吗？不是');
  });

  test('未来的日子不自称「没有记录」（那是「忘了记」的意思）', () => {
    const view = L.monthGrid.build([], '2026-03', 'count', '2026-03-05');
    const future = view.weeks[1][4];
    const past = view.weeks[1][3];
    assert.match(L.monthGrid.cellText(future), /未来的日子/);
    assert.doesNotMatch(L.monthGrid.cellText(future), /没有记录/);
    assert.match(L.monthGrid.cellText(past), /没有记录/);
  });

  test('格子上的数字：笔数直接写，金额折成 k', () => {
    const cell = { day: 1, date: '2026-03-01', count: 3, amount: 1280 };
    assert.strictEqual(L.monthGrid.cellValue(cell, 'count'), '3');
    assert.strictEqual(L.monthGrid.cellValue(cell, 'amount'), '¥1.3k');
    assert.strictEqual(L.monthGrid.cellValue({ count: 0, amount: 0 }, 'amount'), '', '没有记录就不写数字');
  });

  test('脏月份与脏今天都不崩', () => {
    assert.strictEqual(L.monthGrid.build([], 'x', 'count', ''), null);
    assert.strictEqual(L.monthGrid.build([ex('bad', 1)], '2026-13', 'count', ''), null);
  });

  test('点一天：取那天的全部记录，金额大的在前', () => {
    const list = [
      ex('2026-03-01', 10), ex('2026-03-02', 5), ex('2026-03-01', 30), null,
      { id: 'dirty', date: '2026-3-1', amount: 9 },
    ];
    const day = L.monthGrid.dayEntries(list, '2026-03-01');
    assert.deepStrictEqual(day.map((e) => e.amount), [30, 10]);
    assert.deepStrictEqual(L.monthGrid.dayEntries(list, '2026-03-09'), []);
    assert.deepStrictEqual(L.monthGrid.dayEntries(null, '2026-03-01'), []);
  });
});

// ========== 记账中断 ==========
describe('记账中断：连续几天一笔都没有', () => {
  const ex = (date, amount) => ({ id: date + amount, date, amount });

  test('最后一笔到今天之间空着的整天数', () => {
    assert.strictEqual(L.expense.gapDays([ex('2026-03-01', 1)], '2026-03-05'), 3, '2/3/4 号空着');
    assert.strictEqual(L.expense.gapDays([ex('2026-03-04', 1)], '2026-03-05'), 0, '昨天记过就不算中断');
    assert.strictEqual(L.expense.gapDays([ex('2026-03-05', 1)], '2026-03-05'), 0, '今天记过');
    assert.strictEqual(L.expense.gapDays([ex('2026-02-27', 1)], '2026-03-02'), 2, '跨月照样算（28 号与 3 月 1 号空着）');
  });

  test('一笔都没有 / 脏日期 → null（没记过就谈不上断）', () => {
    assert.strictEqual(L.expense.gapDays([], '2026-03-05'), null);
    assert.strictEqual(L.expense.gapDays([null, { date: 'bad' }], '2026-03-05'), null);
    assert.strictEqual(L.expense.gapDays([ex('2026-03-01', 1)], 'x'), null);
  });

  test('未来日期的记录不参与（补记到明天不该把中断清零）', () => {
    assert.strictEqual(L.expense.gapDays([ex('2026-03-09', 1), ex('2026-03-01', 1)], '2026-03-05'), 3);
  });

  test('设置里的天数：0 = 关闭，脏值回落默认，超出上限钳住', () => {
    assert.strictEqual(L.expense.normalizeGapDays(0), 0);
    assert.strictEqual(L.expense.normalizeGapDays('5'), 5);
    assert.strictEqual(L.expense.normalizeGapDays('2.6'), 3);
    assert.strictEqual(L.expense.normalizeGapDays(''), L.expense.GAP_DAYS_DEFAULT);
    assert.strictEqual(L.expense.normalizeGapDays(undefined), L.expense.GAP_DAYS_DEFAULT);
    assert.strictEqual(L.expense.normalizeGapDays('abc'), L.expense.GAP_DAYS_DEFAULT);
    assert.strictEqual(L.expense.normalizeGapDays(999), L.expense.GAP_DAYS_MAX);
    assert.strictEqual(L.expense.normalizeGapDays(-3), 0);
  });

  test('迁移：旧存档没有这个字段就补默认值，脏值归一', () => {
    const saved = globalThis.state;
    try {
      globalThis.state = freshState();
      delete globalThis.state.expenseGapDays;
      L.migrate.migrateState();
      assert.strictEqual(globalThis.state.expenseGapDays, L.expense.GAP_DAYS_DEFAULT);
      globalThis.state.expenseGapDays = '9';
      L.migrate.migrateState();
      assert.strictEqual(globalThis.state.expenseGapDays, 9, '导入的字符串也要变数字');
    } finally {
      globalThis.state = saved;
    }
  });
});

// ========== 小票 ==========
describe('小票：一天的记录摊成一张小票', () => {
  const ex = (note, amount) => ({ id: note + amount, date: '2026-03-01', amount, note, tags: {} });

  test('行按调用方给的顺序，金额恒为两位小数；缺备注落到占位', () => {
    const saved = globalThis.state;
    globalThis.state = freshState({ lang: 'zh' });
    try {
      const m = L.receipt.model([ex('晚饭', 30), ex('', 12.5)], { date: '2026-03-01' });
      assert.strictEqual(m.count, 2);
      assert.deepStrictEqual(m.rows.map((r) => r.label), ['晚饭', '（无备注）']);
      assert.deepStrictEqual(m.rows.map((r) => r.amount), ['30.00', '12.50']);
      assert.strictEqual(m.totalText, '42.50');
      assert.strictEqual(m.date, '2026-03-01');
    } finally {
      globalThis.state = saved;
    }
  });

  test('describe 供 label 与副行；空串不当真值', () => {
    const m = L.receipt.model([ex('', 5)], { describe: () => ({ label: '   ', sub: '' }) });
    assert.strictEqual(m.rows[0].label, '（无备注）');
    assert.strictEqual(m.rows[0].sub, '');
    const withSub = L.receipt.model([ex('晚饭', 5)], { describe: (e) => ({ label: e.note, sub: '餐饮' }) });
    assert.strictEqual(withSub.rows[0].sub, '餐饮');
  });

  test('一分钱都没有（一堆空值）就没有小票', () => {
    assert.strictEqual(L.receipt.model([]), null);
    assert.strictEqual(L.receipt.model([null, undefined]), null);
    assert.strictEqual(L.receipt.model(null), null);
  });

  test('脏金额不把合计算成 NaN', () => {
    const m = L.receipt.model([{ amount: 'abc' }, { amount: 3 }]);
    assert.strictEqual(m.total, 3);
    assert.strictEqual(m.rows[0].amount, '0.00');
  });

  test('文件名带日期或月份；不合法时退回一个通用的', () => {
    assert.strictEqual(L.receipt.fileName('2026-03-01'), 'receipt-2026-03-01.png');
    assert.strictEqual(L.receipt.fileName('2026-03'), 'receipt-2026-03.png', '整月小票用月份做名字');
    assert.strictEqual(L.receipt.fileName('2026-3-1'), 'receipt.png');
    assert.strictEqual(L.receipt.fileName(''), 'receipt.png');
    assert.strictEqual(L.receipt.fileName(undefined), 'receipt.png');
  });

  test('整月小票的行：按日期升序，同一天金额大的在前', () => {
    const list = [
      { id: 'c', date: '2026-03-02', amount: 5 },
      { id: 'a', date: '2026-03-01', amount: 5 },
      { id: 'b', date: '2026-03-01', amount: 30 },
      { id: 'x', date: '2026-02-28', amount: 99 },
      { id: 'bad', date: '2026-3-1', amount: 1 },
    ];
    const rows = L.monthGrid.monthEntries(list, '2026-03');
    assert.deepStrictEqual(rows.map((e) => e.id), ['b', 'a', 'c']);
    assert.deepStrictEqual(L.monthGrid.monthEntries(list, '2026-13'), [], '脏月份不当成整个库');
    assert.deepStrictEqual(L.monthGrid.monthEntries(null, '2026-03'), []);
  });
});

// ========== 日期型下拉的排序 ==========
describe('monthsDesc：新的在上', () => {
  test('降序、去重、丢空值', () => {
    assert.deepStrictEqual(
      L.date.monthsDesc(['2026-01', '2025-12', '2026-01', null, '', '2026-03']),
      ['2026-03', '2026-01', '2025-12']
    );
  });

  test('传升序也不会变成升序（顺序不归调用方管）', () => {
    assert.deepStrictEqual(L.date.monthsDesc(['2026-01', '2026-02']), ['2026-02', '2026-01']);
  });

  test('非数组不崩', () => {
    assert.deepStrictEqual(L.date.monthsDesc(null), []);
  });
});

// ========== 对比差额的双向条（以零线为轴，纯口径下沉 logic.js）==========
describe('ui.cmpDeltaBarModel：带符号差额 → 零线两侧的半宽', () => {
  test('正差额落右半、负差额落左半，零差额不画条', () => {
    assert.deepStrictEqual(L.ui.cmpDeltaBarModel(40, 100), { side: 'up', width: 20 });
    assert.deepStrictEqual(L.ui.cmpDeltaBarModel(-40, 100), { side: 'down', width: 20 });
    assert.deepStrictEqual(L.ui.cmpDeltaBarModel(0, 100), { side: 'none', width: 0 });
  });

  test('按 maxAbs 归一到半幅 50%，最大值正好半满且不越轴', () => {
    assert.strictEqual(L.ui.cmpDeltaBarModel(100, 100).width, 50);
    assert.strictEqual(L.ui.cmpDeltaBarModel(-100, 100).width, 50);
    assert.ok(L.ui.cmpDeltaBarModel(25, 100).width > L.ui.cmpDeltaBarModel(10, 100).width);
  });

  test('小幅差额仍给可见最小宽度（否则小变动看不见）', () => {
    assert.ok(L.ui.cmpDeltaBarModel(1, 100000).width >= 1.5);
    assert.ok(L.ui.cmpDeltaBarModel(-1, 100000).width >= 1.5);
  });

  test('脏输入不产生 NaN / 不越半幅（0、负数、null 的 maxAbs 都兜住）', () => {
    for (const bad of [0, -1, null, undefined, NaN]) {
      const m = L.ui.cmpDeltaBarModel(50, bad);
      assert.ok(m.width >= 0 && m.width <= 50, 'maxAbs=' + bad + ' 不得越半幅');
      assert.ok(Number.isFinite(m.width), 'width 不得是 NaN');
    }
    assert.strictEqual(L.ui.cmpDeltaBarModel(null, 100).side, 'none');
    assert.strictEqual(L.ui.cmpDeltaBarModel(undefined, 100).side, 'none');
  });

  test('符号只看差额本身，与 goodWhenUp 无关（着色另由 compareColor 决定）', () => {
    assert.strictEqual(L.ui.cmpDeltaBarModel(-8, 8).side, 'down');
    assert.strictEqual(L.ui.cmpDeltaBarModel(8, 8).side, 'up');
  });
});

require('./stress-logic-cases.js');

// ========== 净值反推年化（独立换算器：只吃两个时点的净值，不碰资产）==========
describe('annualize.summarize：两个时点的净值 → 年化', () => {
  const near = (actual, expected, eps = 1e-6) =>
    assert.ok(Math.abs(actual - expected) < eps, `${actual} ≈ ${expected}`);

  test('整年 1.0 → 1.05：复利与单利都是 5%', () => {
    const r = L.annualize.summarize([{ date: '2025-01-01', nav: '1' }, { date: '2026-01-01', nav: '1.05' }]);
    assert.strictEqual(r.points.length, 2);
    assert.strictEqual(r.total.days, 365);
    near(r.total.growth, 1.05);
    near(r.total.simplePct, 5);
    near(r.total.compoundPct, 5);
    assert.strictEqual(r.short, false);
  });

  test('半年 1.0 → 1.03：复利比单利略高，两个口径都给', () => {
    const r = L.annualize.summarize([{ date: '2025-01-01', nav: '1' }, { date: '2025-07-02', nav: '1.03' }]);
    assert.strictEqual(r.total.days, 182);
    near(r.total.simplePct, 3 * 365 / 182, 1e-9);
    near(r.total.compoundPct, (Math.pow(1.03, 365 / 182) - 1) * 100, 1e-9);
    assert.ok(r.total.compoundPct > r.total.simplePct, '复利应略高于单利');
  });

  test('乱序输入按日期排序，首尾就是最早与最晚', () => {
    const r = L.annualize.summarize([{ date: '2026-01-01', nav: '1.1' }, { date: '2025-01-01', nav: '1' }]);
    assert.deepStrictEqual(r.points.map(p => p.date), ['2025-01-01', '2026-01-01']);
    near(r.total.growth, 1.1);
  });

  test('同一天两行：后一行覆盖前一行，不产生零天区间', () => {
    const r = L.annualize.summarize([
      { date: '2025-01-01', nav: '1.0' },
      { date: '2025-01-01', nav: '1.1' },
      { date: '2026-01-01', nav: '1.2' },
    ]);
    assert.strictEqual(r.points.length, 2);
    near(r.points[0].nav, 1.1);
    near(r.total.growth, 1.2 / 1.1);
    assert.deepStrictEqual(r.invalid, []);
  });

  test('脏行标无效但不连累别的行；空行不算错误', () => {
    const r = L.annualize.summarize([
      { date: '2025-02-30', nav: '1' },   // 不存在的日期
      { date: '2025-01-01', nav: '0' },   // 净值必须 > 0
      { date: '2025-01-01', nav: 'abc' }, // 非数字
      { date: '', nav: '' },              // 空行
      { date: '2025-01-01', nav: '1' },
      { date: '2026-01-01', nav: '1.02' },
    ]);
    assert.deepStrictEqual(r.invalid, [0, 1, 2]);
    assert.strictEqual(r.points.length, 2);
    near(r.total.growth, 1.02);
  });

  test('只有一个点：没有年化，不抛错', () => {
    const r = L.annualize.summarize([{ date: '2025-01-01', nav: '1' }]);
    assert.strictEqual(r.total, null);
    assert.deepStrictEqual(r.segments, []);
    assert.strictEqual(r.short, false);
  });

  test('空输入：全空，不抛错', () => {
    const r = L.annualize.summarize([]);
    assert.deepStrictEqual(r.points, []);
    assert.strictEqual(r.total, null);
  });

  test('净值下跌给负年化', () => {
    const r = L.annualize.summarize([{ date: '2025-01-01', nav: '1' }, { date: '2025-07-02', nav: '0.98' }]);
    assert.ok(r.total.compoundPct < 0);
    assert.ok(r.total.simplePct < 0);
    near(r.total.compoundPct, (Math.pow(0.98, 365 / 182) - 1) * 100, 1e-9);
  });

  test('跨闰日按真实天数（UTC 计时，不受时区/DST 影响）', () => {
    const r = L.annualize.summarize([{ date: '2024-02-28', nav: '1' }, { date: '2024-03-01', nav: '1.0002' }]);
    assert.strictEqual(r.total.days, 2);
  });

  test('不足 7 天打 short 标（年化会被放大，界面据此提醒）', () => {
    const three = L.annualize.summarize([{ date: '2025-01-01', nav: '1' }, { date: '2025-01-04', nav: '1.001' }]);
    assert.strictEqual(three.short, true);
    const month = L.annualize.summarize([{ date: '2025-01-01', nav: '1' }, { date: '2025-01-31', nav: '1.001' }]);
    assert.strictEqual(month.short, false);
  });

  test('溢出与非法不产出 Infinity / NaN', () => {
    const r = L.annualize.summarize([{ date: '2025-01-01', nav: '1' }, { date: '2025-01-02', nav: '1e300' }]);
    assert.strictEqual(r.total.compoundPct, null);
    assert.ok(Number.isFinite(r.total.simplePct));
  });

  test('三个点给两段，每段各自年化；全段仍是首尾', () => {
    const r = L.annualize.summarize([
      { date: '2025-01-01', nav: '1' },
      { date: '2025-04-02', nav: '1.01' },
      { date: '2025-07-02', nav: '1.03' },
    ]);
    assert.strictEqual(r.segments.length, 2);
    assert.deepStrictEqual(r.segments.map(s => s.days), [91, 91]);
    near(r.segments[0].growth, 1.01);
    near(r.segments[1].growth, 1.03 / 1.01);
    near(r.total.growth, 1.03);
  });

  test('接受任意贴过来的空白：先清洗再解析', () => {
    const r = L.annualize.summarize([{ date: ' 2025-01-01 ', nav: ' 1.0000 ' }, { date: '2026-01-01', nav: '1.05 ' }]);
    assert.strictEqual(r.points.length, 2);
    assert.strictEqual(r.total.days, 365);
  });
});

describe('annualize.normalizeRows：存档输入的归一', () => {
  test('不足两行补空行、超过上限截断、数字转字符串', () => {
    assert.deepStrictEqual(L.annualize.normalizeRows([{ date: '2025-01-01', nav: 1.05 }]),
      [{ date: '2025-01-01', nav: '1.05' }, { date: '', nav: '' }]);
    const many = Array.from({ length: 12 }, (_, i) => ({ date: '2025-01-0' + (i % 9 + 1), nav: '1' }));
    assert.strictEqual(L.annualize.normalizeRows(many).length, L.annualize.MAX_ROWS);
  });

  test('缺字段 / 脏值一律变空串（渲染不崩、不把 undefined 写进输入框）', () => {
    const rows = L.annualize.normalizeRows([null, { date: 42, nav: {} }, undefined]);
    assert.deepStrictEqual(rows, [
      { date: '', nav: '' },
      { date: '', nav: '' },
      { date: '', nav: '' },
    ]);
  });
});

describe('annualize.normalizeItems：换算记录的形状与排序', () => {
  test('丢弃空记录与缺 id 的记录，其余保留', () => {
    const items = L.annualize.normalizeItems([
      null,
      { id: 'a', name: '有内容', rows: [{ date: '2025-01-01', nav: '1' }, { date: '2026-01-01', nav: '1.05' }] },
      { id: 'b', name: '全空', rows: [{ date: '', nav: '' }, { date: '', nav: '' }] },
      { name: '没有 id', rows: [{ date: '2025-01-01', nav: '1' }] },
    ]);
    assert.deepStrictEqual(items.map((i) => i.id), ['a']);
    assert.strictEqual(items[0].name, '有内容');
  });

  test('按最近修改排序；没有 updatedAt 的排后面', () => {
    const rows = [{ date: '2025-01-01', nav: '1' }, { date: '2026-01-01', nav: '1.05' }];
    const items = L.annualize.normalizeItems([
      { id: 'old', rows, updatedAt: '2025-01-01T00:00:00.000Z' },
      { id: 'none', rows },
      { id: 'new', rows, updatedAt: '2026-01-01T00:00:00.000Z' },
    ]);
    assert.deepStrictEqual(items.map((i) => i.id), ['new', 'old', 'none']);
  });

  test('同 id 只留第一条（导入合并后不出现两条同名记录）', () => {
    const rows = [{ date: '2025-01-01', nav: '1' }];
    const items = L.annualize.normalizeItems([
      { id: 'dup', name: '甲', rows },
      { id: 'dup', name: '乙', rows },
    ]);
    assert.strictEqual(items.length, 1);
    assert.strictEqual(items[0].name, '甲');
  });

  test('迁移：上一版只存一组 rows，有内容就迁成第一条记录', () => {
    globalThis.state = freshState({
      yieldCalc: { rows: [{ date: '2025-01-01', nav: '1' }, { date: '2026-01-01', nav: '1.05' }] },
    });
    L.migrate.migrateState();
    assert.strictEqual(globalThis.state.yieldCalc.items.length, 1);
    assert.strictEqual(globalThis.state.yieldCalc.items[0].rows.length, 2);
    assert.strictEqual(globalThis.state.yieldCalc.rows, undefined, '旧字段被清掉，不留两份真相');

    globalThis.state = freshState({ yieldCalc: { rows: [{ date: '', nav: '' }, { date: '', nav: '' }] } });
    L.migrate.migrateState();
    assert.deepStrictEqual(globalThis.state.yieldCalc.items, [], '空输入不迁成一条打不开的记录');
  });
});
