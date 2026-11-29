'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { load } = require('./helpers/load-main.js');

const T = load();

const ENTRIES = [
  { date: '2026-11-01', item: '话费', amount: 29.94, cat: '通讯' },
  { date: '2026-11-02', item: '小鱼', amount: 13.43, cat: '餐饮' },
  { date: '2026-11-02', item: '大魔王', amount: 14.77, cat: '餐饮' },
  { date: '2026-11-14', item: '谷子', amount: 25, cat: '' },
  { date: '2026-10-30', item: '拉面', amount: 18.81, cat: '餐饮' }
];

test('一天的合计和笔数', () => {
  const d = T.dayTotals(ENTRIES.filter((e) => e.date === '2026-11-02'));
  assert.equal(d.count, 2);
  assert.equal(Number(d.total.toFixed(2)), 28.2);
});

test('空的一天不算错', () => {
  assert.deepEqual(T.dayTotals([]), { total: 0, count: 0 });
  assert.deepEqual(T.dayTotals(null), { total: 0, count: 0 });
});

test('月度合计只算这个月', () => {
  const s = T.monthStats(ENTRIES, '2026-11');
  assert.equal(s.count, 4);
  assert.equal(Number(s.total.toFixed(2)), 83.14);
});

test('分类按金额从高到低，没标签算未分类', () => {
  const s = T.monthStats(ENTRIES, '2026-11');
  assert.deepEqual(s.cats.map((c) => c.cat), ['通讯', '餐饮', '未分类']);
  assert.equal(Number(s.cats[1].sum.toFixed(2)), 28.2);
  assert.equal(s.cats[1].count, 2);
  assert.equal(s.cats[2].sum, 25);
});

test('每天的花费按日期排好', () => {
  const s = T.monthStats(ENTRIES, '2026-11');
  assert.deepEqual(s.days.map((d) => d.day), ['2026-11-01', '2026-11-02', '2026-11-14']);
});

test('日均按有账的天数算', () => {
  const s = T.monthStats(ENTRIES, '2026-11');
  assert.equal(s.activeDays, 3);
  assert.equal(Number(s.avg.toFixed(2)), 27.71);
});

test('没有账的月份：全零', () => {
  const s = T.monthStats(ENTRIES, '2026-12');
  assert.equal(s.total, 0);
  assert.equal(s.count, 0);
  assert.equal(s.activeDays, 0);
  assert.equal(s.cats.length, 0);
});

test('分类太多时尾巴并成「其他」', () => {
  const cats = [
    { cat: 'a', sum: 100, count: 1 },
    { cat: 'b', sum: 80, count: 1 },
    { cat: 'c', sum: 60, count: 1 },
    { cat: 'd', sum: 40, count: 1 },
    { cat: 'e', sum: 20, count: 1 },
    { cat: 'f', sum: 10, count: 1 },
    { cat: 'g', sum: 5, count: 2 }
  ];
  const parts = T.topParts(cats, 6);
  assert.equal(parts.length, 6);
  assert.equal(parts[5].cat, '其他');
  assert.equal(parts[5].sum, 15);
  assert.equal(parts[5].count, 3);
});

test('已经有「其他」这个分类时并进去，不重复', () => {
  const cats = [
    { cat: '其他', sum: 5, count: 1 },
    { cat: 'a', sum: 100, count: 1 },
    { cat: 'b', sum: 90, count: 1 },
    { cat: 'c', sum: 80, count: 1 },
    { cat: 'd', sum: 70, count: 1 },
    { cat: 'e', sum: 60, count: 1 },
    { cat: 'f', sum: 50, count: 1 }
  ];
  const parts = T.topParts(cats, 6);
  assert.equal(parts.length, 6);
  assert.equal(parts.filter((p) => p.cat === '其他').length, 1);
});

test('分类不超过上限就原样返回', () => {
  const cats = [{ cat: 'a', sum: 1, count: 1 }];
  assert.equal(T.topParts(cats, 6).length, 1);
});

test('占比和百分比显示', () => {
  assert.equal(T.pctOf(25, 100), 0.25);
  assert.equal(T.pctOf(1, 0), 0);
  assert.equal(T.fmtPct(0.25), '25%');
  assert.equal(T.fmtPct(0.004), '<1%');
  assert.equal(T.fmtPct(0), '0%');
});

test('这个月有几天', () => {
  assert.equal(T.monthDays('2026-11').length, 30);
  assert.equal(T.monthDays('2026-02').length, 28);
  assert.equal(T.monthDays('2024-02').length, 29);
  assert.equal(T.monthDays('bad').length, 0);
});

test('月份前后翻，跨年也对', () => {
  assert.equal(T.shiftMonth('2026-01', -1), '2025-12');
  assert.equal(T.shiftMonth('2026-12', 1), '2027-01');
  assert.equal(T.shiftMonth('2026-11', 0), '2026-11');
});

test('日期加减', () => {
  assert.equal(T.shiftDay('2026-11-01', -1), '2026-10-31');
  assert.equal(T.shiftDay('2026-11-30', 1), '2026-12-01');
});

test('日期和月份的显示', () => {
  const t = '2026-11-29';
  assert.ok(T.dayLabel(t, t).startsWith('今天 · 11月29日'));
  assert.ok(T.dayLabel(T.shiftDay(t, -1), t).startsWith('昨天 · 11月28日'));
  assert.ok(T.dayLabel('2026-10-05', t).startsWith('10月5日'));
  assert.equal(T.monthLabel('2026-11'), '2026 年 十一月');
});
