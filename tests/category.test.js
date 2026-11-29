'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { load } = require('./helpers/load-main.js');

const T = load();

test('分类名：去 #、去空白、限长', () => {
  assert.equal(T.normalizeCategoryName('  #餐饮 '), '餐饮');
  assert.equal(T.normalizeCategoryName('餐 饮'), '餐饮');
  assert.equal(T.normalizeCategoryName(''), '');
  assert.equal(T.normalizeCategoryName(null), '');
  assert.equal(T.normalizeCategoryName('一二三四五六七八九十一二三'), '一二三四五六七八九十一二');
});

test('分类清单：去空、去重', () => {
  assert.deepEqual(T.normCategories(['餐饮', '餐饮', ' ', '#购物']), ['餐饮', '购物']);
});

test('分类清单坏了就回默认', () => {
  assert.deepEqual(T.normCategories([]), ['餐饮', '购物', '学习', '游戏', '订阅', '通讯', '其他']);
  assert.deepEqual(T.normCategories(null), ['餐饮', '购物', '学习', '游戏', '订阅', '通讯', '其他']);
});

test('同一个分类永远是同一个颜色', () => {
  const a = T.colorForCategory('餐饮');
  assert.equal(a, T.colorForCategory('餐饮'));
  assert.match(a, /^#[0-9a-f]{6}$/i);
});

test('未分类是灰的', () => {
  assert.equal(T.colorForCategory(''), '#94a3b8');
  assert.equal(T.colorForCategory('未分类'), '#94a3b8');
});

test('钱少了给个短显示', () => {
  assert.equal(T.fmtMoneyShort(12.9), '¥12.9');
  assert.equal(T.fmtMoneyShort(25), '¥25');
  assert.equal(T.fmtMoneyShort(1299), '¥1299');
  assert.equal(T.fmtMoneyShort(12345), '¥1.2万');
});
