'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { load } = require('./helpers/load-main.js');

const T = load();

const status = (entries) => ({ entries });

test('数据没变，指纹就不变', () => {
  const a = T.statusKey(status([{ raw: '- a' }]), { tab: 'record', day: '2026-11-29' });
  const b = T.statusKey(status([{ raw: '- a' }]), { tab: 'record', day: '2026-11-29' });
  assert.equal(a, b);
});

test('加了一笔，指纹就变', () => {
  const a = T.statusKey(status([{ raw: '- a' }]), { tab: 'record', day: '2026-11-29' });
  const b = T.statusKey(status([{ raw: '- a' }, { raw: '- b' }]), { tab: 'record', day: '2026-11-29' });
  assert.notEqual(a, b);
});

test('换页、换日期、换分类都会变', () => {
  const base = T.statusKey(status([]), { tab: 'record', day: '2026-11-29', cat: '餐饮' });
  assert.notEqual(base, T.statusKey(status([]), { tab: 'report', day: '2026-11-29', cat: '餐饮' }));
  assert.notEqual(base, T.statusKey(status([]), { tab: 'record', day: '2026-11-28', cat: '餐饮' }));
  assert.notEqual(base, T.statusKey(status([]), { tab: 'record', day: '2026-11-29', cat: '购物' }));
});

test('写入失败会换指纹，红条才出得来', () => {
  const a = T.statusKey(status([]), { err: 0 });
  const b = T.statusKey(status([]), { err: 1 });
  assert.notEqual(a, b);
});
