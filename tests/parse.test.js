'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { load } = require('./helpers/load-main.js');

const T = load();

const LEDGER = `# 2026-11 账本
- 2026-11-01  中国电信充话费  ¥29.94
- 2026-11-02  三利和糖醋小鱼  ¥13.43
- 2026-11-14  重返未来1999：37谷子  ¥25  #游戏
- 2026-09-01  miHoYo  ¥30.00+¥6.00
- 2026-09-12  DeepSeek充值  ¥10
- 2026-11-29  一点点  ¥12.90  #餐饮

这行是说明
- @7:43-8:05  原神
`;

test('标准账行：日期、项目、金额', () => {
  const e = T.parseLedgerLine('- 2026-11-01  中国电信充话费  ¥29.94');
  assert.ok(e);
  assert.equal(e.date, '2026-11-01');
  assert.equal(e.item, '中国电信充话费');
  assert.equal(e.amount, 29.94);
  assert.equal(e.cat, '');
});

test('项目里带空格也能拆', () => {
  const e = T.parseLedgerLine('- 2026-08-05  饿了么·1点点 只此芒果青（大杯）  ¥12.90');
  assert.equal(e.item, '饿了么·1点点 只此芒果青（大杯）');
  assert.equal(e.amount, 12.9);
});

test('没有小数点的金额', () => {
  const e = T.parseLedgerLine('- 2026-09-12  DeepSeek充值  ¥10');
  assert.equal(e.amount, 10);
  assert.equal(e.amountText, '¥10');
});

test('多段金额加起来：¥30.00+¥6.00 → 36', () => {
  const e = T.parseLedgerLine('- 2026-09-01  miHoYo  ¥30.00+¥6.00');
  assert.equal(e.amount, 36);
  assert.equal(e.amountText, '¥30.00+¥6.00');
});

test('行尾分类标签', () => {
  const e = T.parseLedgerLine('- 2026-11-14  重返未来1999：37谷子  ¥25  #游戏');
  assert.equal(e.cat, '游戏');
  assert.equal(e.amount, 25);
});

test('全角 ￥ 也认', () => {
  const e = T.parseLedgerLine('- 2026-11-02  买菜  ￥4.00');
  assert.ok(e);
  assert.equal(e.amount, 4);
});

test('缩进的账行也认', () => {
  const e = T.parseLedgerLine('  - 2026-11-02  买菜  ¥4.00');
  assert.ok(e);
  assert.equal(e.indent, '  ');
});

test('不是账行的一律 null', () => {
  assert.equal(T.parseLedgerLine('# 2026-11 账本'), null);
  assert.equal(T.parseLedgerLine('- @7:43-8:05  原神'), null);
  assert.equal(T.parseLedgerLine('- 2026-11-29  没有金额'), null);
  assert.equal(T.parseLedgerLine('2026-11-29  x  ¥1'), null);
  assert.equal(T.parseLedgerLine(''), null);
});

test('整份文件只挑账行', () => {
  const list = T.parseLedgerContent(LEDGER);
  assert.equal(list.length, 6);
  assert.deepEqual(list.map((e) => e.date), [
    '2026-11-01', '2026-11-02', '2026-11-14', '2026-09-01', '2026-09-12', '2026-11-29'
  ]);
  assert.equal(list[5].cat, '餐饮');
});

test('金额格式化：两位小数', () => {
  assert.equal(T.fmtMoney(12.9), '12.90');
  assert.equal(T.fmtMoney(10), '10.00');
  assert.equal(T.fmtMoney('x'), '0.00');
  assert.equal(T.moneyLabel(25, '¥'), '¥25.00');
  assert.equal(T.moneyLabel(25, '￥'), '￥25.00');
});

test('金额求和：坏段跳过', () => {
  assert.equal(T.sumAmounts('¥30.00+¥6.00'), 36);
  assert.equal(T.sumAmounts('10'), 10);
  assert.equal(T.sumAmounts(''), null);
  assert.equal(T.sumAmounts('abc'), null);
});
