'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { load } = require('./helpers/load-main.js');

const T = load();
const OPTS = { currency: '¥', catPrefix: '#' };

test('新行标准形', () => {
  const line = T.ledgerLine({ date: '2026-11-29', item: '一点点', amount: 12.9, cat: '餐饮' }, OPTS);
  assert.equal(line, '- 2026-11-29  一点点  ¥12.90  #餐饮');
});

test('没分类就不带标签', () => {
  assert.equal(
    T.ledgerLine({ date: '2026-11-29', item: '买菜', amount: 4 }, OPTS),
    '- 2026-11-29  买菜  ¥4.00'
  );
});

test('货币和前缀可换', () => {
  const line = T.ledgerLine({ date: '2026-11-29', item: 'x', amount: 1, cat: '其他' }, { currency: '￥', catPrefix: '·' });
  assert.equal(line, '- 2026-11-29  x  ￥1.00  ·其他');
});

test('项目里的空白压成一个', () => {
  const line = T.ledgerLine({ date: '2026-11-29', item: '一点点   四季奶青', amount: 12, cat: '' }, OPTS);
  assert.equal(line, '- 2026-11-29  一点点 四季奶青  ¥12.00');
});

test('空账本：追加一行并留一个结尾换行', () => {
  const out = T.insertLedgerLine('', '- 2026-11-29  一点点  ¥12.90  #餐饮', '2026-11-29');
  assert.equal(out, '- 2026-11-29  一点点  ¥12.90  #餐饮\n');
});

test('同一天接在当天末尾', () => {
  const text = [
    '- 2026-11-01  话费  ¥29.94',
    '- 2026-11-02  小鱼  ¥13.43',
    '- 2026-11-02  大魔王  ¥14.77',
    ''
  ].join('\n');
  const out = T.insertLedgerLine(text, '- 2026-11-02  奶茶  ¥12.00', '2026-11-02');
  assert.deepEqual(out.split('\n'), [
    '- 2026-11-01  话费  ¥29.94',
    '- 2026-11-02  小鱼  ¥13.43',
    '- 2026-11-02  大魔王  ¥14.77',
    '- 2026-11-02  奶茶  ¥12.00',
    ''
  ]);
});

test('补记更早的日子：插到最前面（跳过表头）', () => {
  const text = '# 2026-11 账本\n- 2026-11-14  谷子  ¥25\n';
  const out = T.insertLedgerLine(text, '- 2026-11-03  买菜  ¥4.00', '2026-11-03');
  assert.deepEqual(out.split('\n'), [
    '# 2026-11 账本',
    '- 2026-11-03  买菜  ¥4.00',
    '- 2026-11-14  谷子  ¥25',
    ''
  ]);
});

test('插到中间：按日期排好', () => {
  const text = '- 2026-11-01  a  ¥1.00\n- 2026-11-14  b  ¥2.00\n';
  const out = T.insertLedgerLine(text, '- 2026-11-07  c  ¥3.00', '2026-11-07');
  assert.deepEqual(out.split('\n'), [
    '- 2026-11-01  a  ¥1.00',
    '- 2026-11-07  c  ¥3.00',
    '- 2026-11-14  b  ¥2.00',
    ''
  ]);
});

test('文件没结尾换行也不弄乱', () => {
  const text = '- 2026-11-01  a  ¥1.00';
  const out = T.insertLedgerLine(text, '- 2026-11-02  b  ¥2.00', '2026-11-02');
  assert.equal(out, '- 2026-11-01  a  ¥1.00\n- 2026-11-02  b  ¥2.00');
});

test('删一行', () => {
  const raw = '- 2026-11-02  小鱼  ¥13.43';
  const text = `- 2026-11-01  a  ¥1.00\n${raw}\n- 2026-11-03  b  ¥3.00\n`;
  const out = T.removeLedgerLine(text, raw);
  assert.deepEqual(out.split('\n'), [
    '- 2026-11-01  a  ¥1.00',
    '- 2026-11-03  b  ¥3.00',
    ''
  ]);
});

test('删不存在的行：null', () => {
  assert.equal(T.removeLedgerLine('- 2026-11-01  a  ¥1.00\n', '- 2026-11-02  x  ¥2.00'), null);
});

test('换一行', () => {
  const raw = '- 2026-11-02  小鱼  ¥13.43';
  const out = T.replaceLedgerLine(`- a\n${raw}\n- b\n`, raw, '- 2026-11-02  小鱼  ¥14.00');
  assert.deepEqual(out.split('\n'), ['- a', '- 2026-11-02  小鱼  ¥14.00', '- b', '']);
});

test('只加分类：原来的 ¥10 一个字不动', () => {
  const raw = '- 2026-09-12  DeepSeek充值  ¥10';
  assert.equal(T.setLineCategory(raw, '订阅', '#'), '- 2026-09-12  DeepSeek充值  ¥10  #订阅');
});

test('换分类：替换掉旧的标签', () => {
  const raw = '- 2026-11-14  谷子  ¥25  #游戏';
  assert.equal(T.setLineCategory(raw, '购物', '#'), '- 2026-11-14  谷子  ¥25  #购物');
});

test('去掉分类：标签整段删掉，不留空格', () => {
  const raw = '- 2026-11-14  谷子  ¥25  #游戏';
  assert.equal(T.setLineCategory(raw, '', '#'), '- 2026-11-14  谷子  ¥25');
});

test('分类前缀跟着设置走', () => {
  const raw = '- 2026-11-14  谷子  ¥25';
  assert.equal(T.setLineCategory(raw, '游戏', '·'), '- 2026-11-14  谷子  ¥25  ·游戏');
});

test('写出去的行能被读回来（往返一致）', () => {
  const line = T.ledgerLine({ date: '2026-11-29', item: '一点点 四季奶青', amount: 12.9, cat: '餐饮' }, OPTS);
  const e = T.parseLedgerLine(line);
  assert.equal(e.date, '2026-11-29');
  assert.equal(e.item, '一点点 四季奶青');
  assert.equal(e.amount, 12.9);
  assert.equal(e.cat, '餐饮');
});

test('老行的钱改写时保留原样', () => {
  const e = T.parseLedgerLine('- 2026-09-01  miHoYo  ¥30.00+¥6.00  #游戏');
  assert.equal(e.amount, 36);
  assert.equal(e.amountText, '¥30.00+¥6.00');
  const onlyCat = T.setLineCategory(e.raw, '游戏', '#');
  assert.equal(onlyCat, '- 2026-09-01  miHoYo  ¥30.00+¥6.00  #游戏');
});
