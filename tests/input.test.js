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

test('预览那句话', () => {
  const r = ok('12.9 一点点 #餐饮');
  assert.equal(T.previewText(r, '餐饮', '¥'), '¥12.90 · 一点点 · 餐饮');
  const noCat = T.parseQuickEntry('12.9 一点点', CATS);
  assert.equal(T.previewText(noCat, '餐饮', '¥'), '¥12.90 · 一点点 · 餐饮');
  assert.equal(T.previewText(noCat, '', '¥'), '¥12.90 · 一点点');
  assert.equal(T.previewText({ ok: false, err: '金额呢' }, '', '¥'), '金额呢');
});
