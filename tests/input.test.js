'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { load } = require('./helpers/load-main.js');

const T = load();
const CATS = ['餐饮', '购物', '学习', '游戏', '订阅', '通讯', '其他'];

const ok = (text) => {
  const r = T.parseQuickEntry(text, CATS);
  assert.ok(r.ok, `${text} 应该能解析，实际：${r.err}`);
  return r;
};

test('金额在前、项目在后', () => {
  const r = ok('12.9 一点点');
  assert.equal(r.amount, 12.9);
  assert.equal(r.item, '一点点');
  assert.equal(r.cat, '');
});

test('项目在前、金额在后也认', () => {
  const r = ok('一点点 12.9');
  assert.equal(r.amount, 12.9);
  assert.equal(r.item, '一点点');
});

test('带货币符号', () => {
  assert.equal(ok('¥12.9 一点点').amount, 12.9);
  assert.equal(ok('￥12.9 一点点').amount, 12.9);
  assert.equal(ok('¥12.9 一点点').item, '一点点');
});

test('带「元」「块」', () => {
  assert.equal(ok('12.9元 一点点').amount, 12.9);
  assert.equal(ok('12.9元 一点点').item, '一点点');
  assert.equal(ok('20块 买菜').amount, 20);
});

test('数字和项目黏在一起也行', () => {
  const r = ok('12.9一点点');
  assert.equal(r.amount, 12.9);
  assert.equal(r.item, '一点点');
});

test('项目里的空格压成一个', () => {
  assert.equal(ok('30  一点点   四季奶青').item, '一点点 四季奶青');
});

test('行尾 #分类 会被剥出来', () => {
  const r = ok('12.9 一点点 #餐饮');
  assert.equal(r.item, '一点点');
  assert.equal(r.cat, '餐饮');
});

test('写了清单里没有的分类：照用，并标记是新分类', () => {
  const r = ok('12.9 打车 #交通');
  assert.equal(r.cat, '交通');
  assert.equal(r.catIsNew, true);
});

test('没有金额：金额呢', () => {
  const r = T.parseQuickEntry('买菜', CATS);
  assert.equal(r.ok, false);
  assert.equal(r.err, '金额呢');
});

test('只有金额没项目：项目写一个', () => {
  const r = T.parseQuickEntry('12.9', CATS);
  assert.equal(r.ok, false);
  assert.equal(r.err, '项目写一个');
});

test('金额为零或负数：金额不对', () => {
  assert.equal(T.parseQuickEntry('0 买菜', CATS).err, '金额不对');
  assert.equal(T.parseQuickEntry('¥0.00 买菜', CATS).err, '金额不对');
});

test('金额太大：拒绝', () => {
  assert.equal(T.parseQuickEntry('100001 买房', CATS).err, '金额太大了');
  assert.equal(T.parseQuickEntry('100000 买房', CATS).ok, true);
});

test('空白输入', () => {
  const r = T.parseQuickEntry('   ', CATS);
  assert.equal(r.ok, false);
  assert.equal(r.err, '写点什么');
});

test('小程序里的千分位逗号也认', () => {
  const r = ok('1,299 耳机');
  assert.equal(r.amount, 1299);
});

test('项目名里带数字：金额在前', () => {
  const r = ok('10  孤独摇滚2');
  assert.equal(r.amount, 10);
  assert.equal(r.item, '孤独摇滚2');
});

test('项目名里带数字：金额在后也不会认错', () => {
  const r = ok('孤独摇滚2 10');
  assert.equal(r.amount, 10);
  assert.equal(r.item, '孤独摇滚2');
});

test('项目名里带数字、和金额黏在一起', () => {
  const r = ok('10孤独摇滚2');
  assert.equal(r.amount, 10);
  assert.equal(r.item, '孤独摇滚2');
});

test('项目中间夹着数字（买了 2 杯）', () => {
  const r = ok('买2杯奶茶 12');
  assert.equal(r.amount, 12);
  assert.equal(r.item, '买2杯奶茶');
});

test('只有一个带数字的项目名：当成没填金额', () => {
  const r = T.parseQuickEntry('孤独摇滚2', CATS);
  assert.equal(r.ok, false);
  assert.equal(r.err, '金额呢');
});

test('预览那句话：永远带日期', () => {
  const r = ok('12.9 一点点 #餐饮');
  assert.equal(T.previewText(r, '餐饮', '¥', '2026-11-29'), '11月29日 · ¥12.90 · 一点点 · 餐饮');
  const noCat = T.parseQuickEntry('12.9 一点点', CATS);
  assert.equal(T.previewText(noCat, '餐饮', '¥', '2026-11-29'), '11月29日 · ¥12.90 · 一点点 · 餐饮');
  assert.equal(T.previewText(noCat, '', '¥', '2026-11-29'), '11月29日 · ¥12.90 · 一点点');
  assert.equal(T.previewText({ ok: false, err: '金额呢' }, '', '¥'), '金额呢');
});

test('开头写日期：11-28', () => {
  const r = ok('11-28 12.9 一点点');
  assert.equal(r.day, '2026-11-28');
  assert.equal(r.amount, 12.9);
  assert.equal(r.item, '一点点');
});

test('日期也认 11/28、11月28日、完整年月日', () => {
  assert.equal(ok('11/28 12.9 x').day, '2026-11-28');
  assert.equal(ok('11月28日 12.9 x').day, '2026-11-28');
  assert.equal(ok('2026-11-28 12.9 x').day, '2026-11-28');
});

test('昨天、前天、今天当日期', () => {
  const T2 = T;
  assert.equal(ok('昨天 12.9 买菜').day, T2.shiftDay(T2.parseQuickEntry('今天 1 x', CATS).day, -1));
  assert.equal(ok('前天 12.9 买菜').day, T2.shiftDay(T2.parseQuickEntry('今天 1 x', CATS).day, -2));
});

test('没写日期就不带 day 字段', () => {
  const r = ok('12.9 一点点');
  assert.equal(r.day, '');
});

test('未来的日子不让记', () => {
  const r = T.parseQuickEntry('12-05 12.9 x', CATS);
  assert.equal(r.ok, false);
  assert.equal(r.err, '还没到那天');
});

test('不存在的日子（2 月 31）挡住', () => {
  const r = T.parseQuickEntry('2-31 12.9 x', CATS);
  assert.equal(r.ok, false);
  assert.equal(r.err, '日期不对');
});

test('只有日期没金额', () => {
  const r = T.parseQuickEntry('11-28', CATS);
  assert.equal(r.ok, false);
  assert.equal(r.err, '金额呢');
});

test('纯数字不会被当成日期', () => {
  const r = ok('10 孤独摇滚2');
  assert.equal(r.day, '');
  assert.equal(r.amount, 10);
});

test('输入里写了日期，预览就用那个日期', () => {
  const r = ok('11-28 12.9 一点点 #餐饮');
  assert.equal(T.previewText(r, '餐饮', '¥', '2026-11-29'), '11月28日 · ¥12.90 · 一点点 · 餐饮');
  assert.equal(T.previewText(r, '餐饮', '¥', '2026-11-28'), '11月28日 · ¥12.90 · 一点点 · 餐饮');
});

test('空输入时那行提示说清楚记到哪天', () => {
  const today = T.parseQuickEntry('今天 1 x', CATS).day;
  assert.equal(T.targetDayText(today), `记到 ${Number(today.slice(5, 7))}月${Number(today.slice(8, 10))}日 · 今天`);
  assert.equal(T.targetDayText(T.shiftDay(today, -1)), `记到 ${Number(T.shiftDay(today, -1).slice(5, 7))}月${Number(T.shiftDay(today, -1).slice(8, 10))}日 · 昨天`);
  assert.equal(T.targetDayText('2026-10-08'), '记到 10月8日');
});
