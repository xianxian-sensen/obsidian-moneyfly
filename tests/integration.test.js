'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { loadMain } = require('./helpers/load-main.js');

const MoneyFly = loadMain();

let clock = 1000;
function makeVault(seed) {
  const files = new Map();
  const folder = (p) => p.split('/').slice(0, -1).join('/');
  const vault = {
    files,
    getAbstractFileByPath(p) { return files.get(p) || null; },
    getFiles() { return [...files.values()]; },
    async create(p, content) {
      const f = { path: p, name: p.split('/').pop(), _c: content || '', stat: { mtime: ++clock, size: (content || '').length } };
      files.set(p, f);
      return f;
    },
    async createFolder() {},
    async read(f) { return f._c; },
    async modify(f, content) {
      f._c = content;
      f.stat = { mtime: ++clock, size: content.length };
    },
    async process(f, fn) {
      const next = fn(f._c);
      if (typeof next === 'string' && next !== f._c) {
        f._c = next;
        f.stat = { mtime: ++clock, size: next.length };
      }
      return f._c;
    }
  };
  for (const [path, content] of Object.entries(seed || {})) {
    files.set(path, { path, name: path.split('/').pop(), _c: content, stat: { mtime: ++clock, size: content.length } });
  }
  vault.folder = folder;
  return vault;
}

function makePlugin(vault, seed) {
  const p = new MoneyFly();
  p.app = { vault, workspace: { getLeavesOfType: () => [] } };
  p.settings = {
    ledgerFolder: '记录/账本',
    monthFormat: 'YYYY-MM',
    currency: '¥',
    categories: ['餐饮', '购物', '学习', '游戏', '订阅', '通讯', '其他'],
    catPrefix: '#',
    recentCount: 8,
    uiTab: 'record',
    editorDay: null,
    lastCat: '餐饮',
    recentItems: [],
    reportMonth: null,
    reportDay: null
  };
  p._cache = new Map();
  p.undoStack = [];
  p.lastWriteError = null;
  p.saveSettings = async () => {};
  p.refreshPanels = () => {};
  for (const [path, content] of Object.entries(seed || {})) {
    const f = { path, _c: content, stat: { mtime: ++clock, size: content.length } };
    vault.files.set(path, f);
  }
  return p;
}

const PATH = '记录/账本/2026-11.md';

test('记一笔：新建文件、写标准行', async () => {
  const vault = makeVault();
  const p = makePlugin(vault);
  const line = await p.addEntry({ day: '2026-11-29', amount: 12.9, item: '一点点', cat: '餐饮' });
  assert.equal(line, '- 2026-11-29  一点点  ¥12.90  #餐饮');
  assert.equal(vault.files.get(PATH)._c, '- 2026-11-29  一点点  ¥12.90  #餐饮\n');
  assert.equal(p.settings.recentItems[0], '一点点');
  assert.equal(p.settings.lastCat, '餐饮');
});

test('记第二笔：同一个文件，接在后面', async () => {
  const vault = makeVault({ [PATH]: '- 2026-11-29  一点点  ¥12.90  #餐饮\n' });
  const p = makePlugin(vault);
  await p.addEntry({ day: '2026-11-29', amount: 4, item: '买菜', cat: '餐饮' });
  assert.deepEqual(vault.files.get(PATH)._c.split('\n').filter(Boolean), [
    '- 2026-11-29  一点点  ¥12.90  #餐饮',
    '- 2026-11-29  买菜  ¥4.00  #餐饮'
  ]);
});

test('补记更早的日子会插到前面', async () => {
  const vault = makeVault({ [PATH]: '- 2026-11-14  谷子  ¥25.00  #游戏\n' });
  const p = makePlugin(vault);
  await p.addEntry({ day: '2026-11-03', amount: 9, item: '拉面', cat: '餐饮' });
  assert.deepEqual(vault.files.get(PATH)._c.split('\n').filter(Boolean), [
    '- 2026-11-03  拉面  ¥9.00  #餐饮',
    '- 2026-11-14  谷子  ¥25.00  #游戏'
  ]);
});

test('跨月：落到对应月份的文件', async () => {
  const vault = makeVault();
  const p = makePlugin(vault);
  await p.addEntry({ day: '2026-10-31', amount: 18.81, item: '拉面', cat: '餐饮' });
  assert.ok(vault.files.get('记录/账本/2026-10.md'));
  assert.equal(vault.files.get('记录/账本/2026-10.md')._c, '- 2026-10-31  拉面  ¥18.81  #餐饮\n');
});

test('撤销一笔', async () => {
  const vault = makeVault();
  const p = makePlugin(vault);
  await p.addEntry({ day: '2026-11-29', amount: 12.9, item: '一点点', cat: '餐饮' });
  assert.equal(p.undoStack.length, 1);
  await p.undo();
  assert.equal(vault.files.get(PATH)._c, '');
});

test('撤销能退多步', async () => {
  const vault = makeVault();
  const p = makePlugin(vault);
  await p.addEntry({ day: '2026-11-29', amount: 1, item: 'a', cat: '餐饮' });
  await p.addEntry({ day: '2026-11-29', amount: 2, item: 'b', cat: '餐饮' });
  await p.undo();
  const lines = vault.files.get(PATH)._c.split('\n').filter(Boolean);
  assert.equal(lines.length, 1);
  assert.ok(lines[0].includes('a'));
});

test('改金额：行重写成标准形', async () => {
  const vault = makeVault({ [PATH]: '- 2026-11-29  一点点  ¥12.90  #餐饮\n' });
  const p = makePlugin(vault);
  const before = (await p.readDay('2026-11-29')).entries[0];
  const done = await p.updateEntry(before.raw, { amount: 13.5 });
  assert.equal(done, true);
  assert.ok(vault.files.get(PATH)._c.includes('¥13.50'));
});

test('只改分类：原来的 ¥10 保持原样', async () => {
  const vault = makeVault({ [PATH]: '- 2026-11-02  DeepSeek充值  ¥10\n' });
  const p = makePlugin(vault);
  const e = (await p.readDay('2026-11-02')).entries[0];
  await p.updateEntry(e.raw, { cat: '订阅' });
  assert.equal(vault.files.get(PATH)._c, '- 2026-11-02  DeepSeek充值  ¥10  #订阅\n');
});

test('改日期跨月：旧文件删掉、新文件插进去', async () => {
  const vault = makeVault({ [PATH]: '- 2026-11-29  一点点  ¥12.90  #餐饮\n' });
  const p = makePlugin(vault);
  const e = (await p.readDay('2026-11-29')).entries[0];
  const done = await p.updateEntry(e.raw, { date: '2026-10-02' });
  assert.equal(done, true);
  assert.equal(vault.files.get(PATH)._c, '');
  assert.ok(vault.files.get('记录/账本/2026-10.md')._c.includes('- 2026-10-02  一点点  ¥12.90  #餐饮'));
});

test('跨月改日期后撤销，两边都回去', async () => {
  const vault = makeVault({ [PATH]: '- 2026-11-29  一点点  ¥12.90  #餐饮\n' });
  const p = makePlugin(vault);
  const e = (await p.readDay('2026-11-29')).entries[0];
  await p.updateEntry(e.raw, { date: '2026-10-02' });
  await p.undo();
  assert.equal(vault.files.get(PATH)._c, '- 2026-11-29  一点点  ¥12.90  #餐饮\n');
  assert.equal(vault.files.get('记录/账本/2026-10.md')._c, '');
});

test('删一笔，再撤销回来', async () => {
  const vault = makeVault({ [PATH]: '- 2026-11-29  一点点  ¥12.90  #餐饮\n' });
  const p = makePlugin(vault);
  const e = (await p.readDay('2026-11-29')).entries[0];
  await p.deleteEntry(e.raw);
  assert.equal(vault.files.get(PATH)._c, '');
  await p.undo();
  assert.equal(vault.files.get(PATH)._c, '- 2026-11-29  一点点  ¥12.90  #餐饮\n');
});

test('读缓存：文件变了要重读', async () => {
  const vault = makeVault({ [PATH]: '- 2026-11-29  一点点  ¥12.90  #餐饮\n' });
  const p = makePlugin(vault);
  const first = await p.readDay('2026-11-29');
  assert.equal(first.entries.length, 1);
  const f = vault.files.get(PATH);
  await vault.modify(f, '- 2026-11-29  一点点  ¥12.90  #餐饮\n- 2026-11-29  买菜  ¥4.00  #餐饮\n');
  const second = await p.readDay('2026-11-29');
  assert.equal(second.entries.length, 2);
});

test('当天合计与账本页合计对得上', async () => {
  const vault = makeVault({
    [PATH]: '- 2026-11-01  a  ¥29.94  #通讯\n- 2026-11-02  b  ¥13.43  #餐饮\n'
  });
  const p = makePlugin(vault);
  p.settings.editorDay = '2026-11-01';
  const status = await p.buildStatus();
  assert.equal(status.total.count, 1);
  assert.equal(Number(status.total.total.toFixed(2)), 29.94);
  const month = await p.buildReport();
  assert.equal(month.stats.count, 2);
  assert.equal(Number(month.stats.total.toFixed(2)), 43.37);
});

test('测试写入：写完自己删掉，不留痕', async () => {
  const vault = makeVault();
  const p = makePlugin(vault);
  await p.testWrite();
  assert.equal(vault.files.get(PATH)._c, '');
  assert.equal(p.undoStack.length, 0);
});

test('跨月搜索：项目和分类都能搜，金额合计对', async () => {
  const vault = makeVault({
    '记录/账本/2026-11.md': '- 2026-11-14  谷子  ¥25.00  #游戏\n',
    '记录/账本/2026-10.md': '- 2026-10-18  谷子  ¥18.00  #游戏\n- 2026-10-01  话费  ¥29.94  #通讯\n'
  });
  const p = makePlugin(vault);
  const r = await p.searchEntries('谷子');
  assert.equal(r.count, 2);
  assert.equal(r.total, 43);
  assert.equal(r.matches[0].date, '2026-11-14');
  assert.equal((await p.searchEntries('通讯')).count, 1);
  assert.equal((await p.searchEntries('  ')).count, 0);
});

test('搜索不认大小写，也不认空查询', async () => {
  const vault = makeVault({ '记录/账本/2026-11.md': '- 2026-11-29  DeepSeek充值  ¥10.00\n' });
  const p = makePlugin(vault);
  assert.equal((await p.searchEntries('deepseek')).count, 1);
  assert.equal((await p.searchEntries('')).count, 0);
});
