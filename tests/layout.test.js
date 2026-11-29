'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { load } = require('./helpers/load-main.js');

const T = load();

test('月份标题：2026年11月', () => {
  assert.equal(T.monthTitle('2026-11'), '2026年11月');
  assert.equal(T.monthTitle('2026-01'), '2026年1月');
});

test('分类图标：认得的给 Lucide 名，不认得的给 tag', () => {
  assert.equal(T.iconForCategory('餐饮'), 'utensils');
  assert.equal(T.iconForCategory('交通'), 'bus');
  assert.equal(T.iconForCategory('订阅'), 'tv');
  assert.equal(T.iconForCategory('宠物'), 'tag');
  assert.equal(T.iconForCategory(''), 'receipt');
  assert.equal(T.iconForCategory('未分类'), 'circle-help');
});

test('最近几笔：新的在前，同日期的后记的在前', () => {
  const list = [
    { date: '2026-11-01', item: 'a' },
    { date: '2026-11-29', item: 'b' },
    { date: '2026-11-29', item: 'c' },
    { date: '2026-11-15', item: 'd' }
  ];
  assert.deepEqual(T.recentEntries(list, 3).map((x) => x.item), ['c', 'b', 'd']);
  assert.deepEqual(T.recentEntries(list, 10).map((x) => x.item), ['c', 'b', 'd', 'a']);
  assert.deepEqual(T.recentEntries([], 5), []);
});

test('按天分组：合计对、新的在上', () => {
  const groups = T.groupByDay([
    { date: '2026-11-29', amount: 2 },
    { date: '2026-11-01', amount: 1 },
    { date: '2026-11-29', amount: 3.5 }
  ]);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].day, '2026-11-29');
  assert.equal(groups[0].total, 5.5);
  assert.equal(groups[0].items.length, 2);
  assert.equal(groups[1].day, '2026-11-01');
  assert.deepEqual(T.groupByDay([]), []);
});
